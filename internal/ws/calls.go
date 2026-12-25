package ws

import (
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"log"
	"time"
)

const (
	pendingCallTTL        = 45 * time.Second
	declineTokenTTL       = 60 * time.Second
	maxQueuedCandidates   = 64
	defaultPushDelay      = 2500 * time.Millisecond
)

type PendingCall struct {
	Event      *MessageEvent
	Candidates []*MessageEvent
	CreatedAt  time.Time
	Acked      bool
	PushSent   bool
}

type declineTarget struct {
	CallerID   int
	ReceiverID int
	CallID     string
	CreatedAt  time.Time
}

func callTypeFromPayload(payload map[string]interface{}) string {
	if rawType, ok := payload["call_type"].(string); ok && rawType == "video" {
		return "video"
	}
	return "audio"
}

func callIDFromPayload(payload map[string]interface{}) string {
	if rawID, ok := payload["call_id"].(string); ok {
		return rawID
	}
	return ""
}

func (h *Hub) takePendingCallLocked(userID int) (*MessageEvent, []*MessageEvent) {
	pending, ok := h.pendingCalls[userID]
	if !ok {
		return nil, nil
	}
	delete(h.pendingCalls, userID)
	if pending.Acked || time.Since(pending.CreatedAt) >= pendingCallTTL {
		return nil, nil
	}
	return pending.Event, pending.Candidates
}

func deliverPendingCall(client *Client, offer *MessageEvent, candidates []*MessageEvent) {
	if offer == nil {
		return
	}
	select {
	case client.send <- offer:
		log.Printf("Delivered pending call offer to user %d from user %d", client.userID, offer.SenderID)
	default:
	}
	for _, cand := range candidates {
		select {
		case client.send <- cand:
		default:
		}
	}
}

func (h *Hub) lookupCallerInfo(userID int) (string, string, string) {
	username := h.lookupUsername(userID)
	if username == "someone" {
		username = ""
	}
	if h.db == nil {
		return username, "", ""
	}
	var displayName, avatarURL sql.NullString
	err := h.db.QueryRow("SELECT display_name, avatar_url FROM users WHERE id = ?", userID).Scan(&displayName, &avatarURL)
	if err != nil {
		return username, "", ""
	}
	return username, displayName.String, avatarURL.String
}

func (h *Hub) createDeclineToken(callerID, receiverID int, callID string) string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return ""
	}
	token := hex.EncodeToString(b)
	now := time.Now()
	h.mu.Lock()
	if h.declineTokens == nil {
		h.declineTokens = make(map[string]declineTarget)
	}
	for k, v := range h.declineTokens {
		if now.Sub(v.CreatedAt) >= declineTokenTTL {
			delete(h.declineTokens, k)
		}
	}
	h.declineTokens[token] = declineTarget{
		CallerID:   callerID,
		ReceiverID: receiverID,
		CallID:     callID,
		CreatedAt:  now,
	}
	h.mu.Unlock()
	return token
}

func (h *Hub) DeclineCallByToken(token string) bool {
	if token == "" {
		return false
	}
	h.mu.Lock()
	entry, ok := h.declineTokens[token]
	if ok {
		delete(h.declineTokens, token)
		h.clearPendingLocked(entry.ReceiverID, entry.CallerID, entry.CallID)
	}
	h.mu.Unlock()
	if !ok || time.Since(entry.CreatedAt) >= declineTokenTTL {
		return false
	}
	payload := map[string]interface{}{}
	if entry.CallID != "" {
		payload["call_id"] = entry.CallID
	}
	return h.enqueueBroadcast(&MessageEvent{
		Type:       "call_reject",
		SenderID:   entry.ReceiverID,
		ReceiverID: entry.CallerID,
		Payload:    payload,
	})
}

func (h *Hub) triggerIncomingCallPush(pn PushNotifier, receiverID, senderID int, callType, callID string) {
	if pn == nil {
		return
	}
	senderUsername := h.lookupUsername(senderID)
	if tpn, ok := pn.(CallPushNotifierWithToken); ok {
		token := h.createDeclineToken(senderID, receiverID, callID)
		tpn.SendIncomingCallNotificationWithDecline(receiverID, senderUsername, senderID, callType, token)
		return
	}
	pn.SendIncomingCallNotification(receiverID, senderUsername, senderID, callType)
}

// clearPendingLocked removes the pending call for calleeID only when it was
// placed by callerID. An empty call ID on either side matches any call.
func (h *Hub) clearPendingLocked(calleeID, callerID int, callID string) {
	pending, ok := h.pendingCalls[calleeID]
	if !ok || pending.Event == nil || pending.Event.SenderID != callerID {
		return
	}
	pendingID := callIDFromPayload(pending.Event.Payload)
	if callID != "" && pendingID != "" && callID != pendingID {
		return
	}
	pending.Acked = true
	delete(h.pendingCalls, calleeID)
}

// rejectIfBusyLocked keeps the first unanswered call to a receiver: a different
// caller gets "busy" instead of replacing it.
func (h *Hub) rejectIfBusyLocked(offer *MessageEvent, now time.Time) bool {
	pending, ok := h.pendingCalls[offer.ReceiverID]
	if !ok || pending.Event == nil || pending.Event.SenderID == offer.SenderID ||
		now.Sub(pending.CreatedAt) >= pendingCallTTL {
		return false
	}
	payload := map[string]interface{}{"reason": "busy"}
	if callID := callIDFromPayload(offer.Payload); callID != "" {
		payload["call_id"] = callID
	}
	if caller, online := h.clients[offer.SenderID]; online {
		select {
		case caller.send <- &MessageEvent{
			Type:       "call_reject",
			SenderID:   offer.ReceiverID,
			ReceiverID: offer.SenderID,
			Payload:    payload,
		}:
		default:
		}
	}
	return true
}

func (h *Hub) scheduleUnackedCallPush(pn PushNotifier, pending *PendingCall, receiverID, senderID int, callType, callID string) {
	delay := h.callPushFallbackDelay
	if delay <= 0 {
		delay = defaultPushDelay
	}
	time.AfterFunc(delay, func() {
		select {
		case <-h.stop:
			return
		default:
		}
		h.mu.Lock()
		current, ok := h.pendingCalls[receiverID]
		shouldPush := ok && current == pending && !current.Acked && !current.PushSent
		if shouldPush {
			current.PushSent = true
		}
		h.mu.Unlock()
		if shouldPush {
			h.triggerIncomingCallPush(pn, receiverID, senderID, callType, callID)
		}
	})
}

func (h *Hub) broadcastSignalingEvent(msg *MessageEvent) {
	now := time.Now()
	var pendingForFallback *PendingCall
	h.mu.Lock()
	if msg.Type == "call_offer" && h.rejectIfBusyLocked(msg, now) {
		h.mu.Unlock()
		return
	}
	client, receiverOnline := h.clients[msg.ReceiverID]
	if receiverOnline {
		select {
		case client.send <- msg:
		default:
		}
	}

	switch msg.Type {
	case "call_offer":
		for uid, p := range h.pendingCalls {
			if now.Sub(p.CreatedAt) >= pendingCallTTL {
				delete(h.pendingCalls, uid)
			}
		}
		pending := &PendingCall{
			Event:     msg,
			CreatedAt: now,
			Acked:     false,
			PushSent:  !receiverOnline,
		}
		h.pendingCalls[msg.ReceiverID] = pending
		if receiverOnline {
			pendingForFallback = pending
		}
	case "ice_candidate":
		// Queue until the callee sends call_ringing: an "online" socket may be dead.
		if pending, ok := h.pendingCalls[msg.ReceiverID]; ok &&
			now.Sub(pending.CreatedAt) < pendingCallTTL &&
			pending.Event != nil &&
			pending.Event.SenderID == msg.SenderID &&
			len(pending.Candidates) < maxQueuedCandidates {
			offerCallID := callIDFromPayload(pending.Event.Payload)
			candCallID := callIDFromPayload(msg.Payload)
			if offerCallID == "" || candCallID == "" || offerCallID == candCallID {
				pending.Candidates = append(pending.Candidates, msg)
			}
		}
	case "call_ringing", "call_answer":
		h.clearPendingLocked(msg.SenderID, msg.ReceiverID, callIDFromPayload(msg.Payload))
	case "call_hangup", "call_reject":
		callID := callIDFromPayload(msg.Payload)
		h.clearPendingLocked(msg.ReceiverID, msg.SenderID, callID) // caller cancels
		h.clearPendingLocked(msg.SenderID, msg.ReceiverID, callID) // callee rejects
	}
	h.mu.Unlock()

	if pn := h.getPushNotifier(); msg.Type == "call_offer" && pn != nil {
		callType := callTypeFromPayload(msg.Payload)
		callID := callIDFromPayload(msg.Payload)
		if !receiverOnline {
			go h.triggerIncomingCallPush(pn, msg.ReceiverID, msg.SenderID, callType, callID)
		} else if pendingForFallback != nil {
			h.scheduleUnackedCallPush(pn, pendingForFallback, msg.ReceiverID, msg.SenderID, callType, callID)
		}
	}
}

func (c *Client) handleSignalingEvent(event *InboundEvent) {
	if event == nil || event.ReceiverID <= 0 || event.ReceiverID == c.userID {
		return
	}

	payload := event.Payload
	if event.Type == "call_offer" && c.hub != nil {
		enriched := make(map[string]interface{}, len(payload)+3)
		for k, v := range payload {
			enriched[k] = v
		}
		username, displayName, avatarURL := c.hub.lookupCallerInfo(c.userID)
		// Identity comes only from the server; drop anything the client sent.
		set := func(key, value string) {
			delete(enriched, key)
			if value != "" {
				enriched[key] = value
			}
		}
		set("sender_username", username)
		set("sender_display_name", displayName)
		set("sender_avatar_url", avatarURL)
		payload = enriched
	}

	c.hub.enqueueBroadcast(&MessageEvent{
		Type:       event.Type,
		SenderID:   c.userID,
		ReceiverID: event.ReceiverID,
		Payload:    payload,
	})
}
