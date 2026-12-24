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
		delete(h.pendingCalls, entry.ReceiverID)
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

func (h *Hub) ackAndClearPendingLocked(userID, expectedCallerID int) {
	pending, ok := h.pendingCalls[userID]
	if !ok {
		return
	}
	if expectedCallerID > 0 && (pending.Event == nil || pending.Event.SenderID != expectedCallerID) {
		return
	}
	pending.Acked = true
	delete(h.pendingCalls, userID)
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
		if !receiverOnline {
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
		}
	case "call_ringing", "call_answer":
		h.ackAndClearPendingLocked(msg.SenderID, msg.ReceiverID)
	case "call_hangup", "call_reject":
		h.ackAndClearPendingLocked(msg.ReceiverID, 0)
		h.ackAndClearPendingLocked(msg.SenderID, 0)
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
		setIfAbsent := func(key, value string) {
			if value != "" {
				if _, exists := enriched[key]; !exists {
					enriched[key] = value
				}
			}
		}
		setIfAbsent("sender_username", username)
		setIfAbsent("sender_display_name", displayName)
		setIfAbsent("sender_avatar_url", avatarURL)
		payload = enriched
	}

	c.hub.enqueueBroadcast(&MessageEvent{
		Type:       event.Type,
		SenderID:   c.userID,
		ReceiverID: event.ReceiverID,
		Payload:    payload,
	})
}
