package ws

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/4xmen/payambar/internal/e2ee"
	"github.com/4xmen/payambar/internal/models"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
)

type PendingCall struct {
	Event     *MessageEvent
	CreatedAt time.Time
}

type Hub struct {
	clients       map[int]*Client
	pendingCalls  map[int]*PendingCall
	broadcast     chan interface{}
	register      chan *Client
	unregister    chan *Client
	db            *sql.DB
	mu            sync.RWMutex
	pushNotifier  PushNotifier
	stop          chan struct{}
	usernameCache sync.Map
}

// PushNotifier sends push notifications to offline users.
type PushNotifier interface {
	SendNewMessageNotification(receiverID, senderID int, senderUsername string)
	SendIncomingCallNotification(receiverID int, senderUsername string, callerID int, callType string)
}

type Client struct {
	userID int
	conn   *websocket.Conn
	hub    *Hub
	send   chan interface{}
}

type InboundEvent struct {
	Type               string                 `json:"type"`
	MessageID          int                    `json:"message_id,omitempty"`
	ReplyToID          int                    `json:"reply_to_id,omitempty"`
	ReceiverID         int                    `json:"receiver_id,omitempty"`
	ClientMsgID        string                 `json:"client_message_id,omitempty"`
	Content            string                 `json:"content,omitempty"`
	Encrypted          bool                   `json:"encrypted,omitempty"`
	E2EEVersion        int                    `json:"e2ee_v,omitempty"`
	Algorithm          string                 `json:"alg,omitempty"`
	SenderDeviceID     string                 `json:"sender_device_id,omitempty"`
	KeyID              string                 `json:"key_id,omitempty"`
	IV                 string                 `json:"iv,omitempty"`
	Ciphertext         string                 `json:"ciphertext,omitempty"`
	AAD                string                 `json:"aad,omitempty"`
	EphemeralPublicKey string                 `json:"eph_pub,omitempty"`
	Envelopes          []models.E2EEEnvelope  `json:"envelopes,omitempty"`
	Payload            map[string]interface{} `json:"payload,omitempty"`
}

type MessageEvent struct {
	Type               string                   `json:"type"` // "message", "status_update", "reaction_update"
	MessageID          int                      `json:"message_id,omitempty"`
	MessageIDs         []int                    `json:"message_ids,omitempty"`
	ReplyToID          int                      `json:"reply_to_id,omitempty"`
	ClientMsgID        string                   `json:"client_message_id,omitempty"`
	SenderID           int                      `json:"sender_id,omitempty"`
	ReceiverID         int                      `json:"receiver_id,omitempty"`
	UserID             int                      `json:"user_id,omitempty"`
	IsOnline           *bool                    `json:"is_online,omitempty"`
	Content            string                   `json:"content,omitempty"`
	Encrypted          bool                     `json:"encrypted,omitempty"`
	E2EEVersion        int                      `json:"e2ee_v,omitempty"`
	Algorithm          string                   `json:"alg,omitempty"`
	SenderDeviceID     string                   `json:"sender_device_id,omitempty"`
	KeyID              string                   `json:"key_id,omitempty"`
	IV                 string                   `json:"iv,omitempty"`
	Ciphertext         string                   `json:"ciphertext,omitempty"`
	AAD                string                   `json:"aad,omitempty"`
	EphemeralPublicKey string                   `json:"eph_pub,omitempty"`
	Envelopes          []models.E2EEEnvelope    `json:"envelopes,omitempty"`
	Status             string                   `json:"status,omitempty"`
	CreatedAt          time.Time                `json:"created_at,omitempty"`
	DeliveredAt        *time.Time               `json:"delivered_at,omitempty"`
	ReadAt             *time.Time               `json:"read_at,omitempty"`
	FileName           string                   `json:"file_name,omitempty"`
	FileURL            string                   `json:"file_url,omitempty"`
	FileType           string                   `json:"file_content_type,omitempty"`
	Reactions          []models.MessageReaction `json:"reactions,omitempty"`
	Payload            map[string]interface{}   `json:"payload,omitempty"`
	rawJSON            []byte
}

func (m *MessageEvent) prepareJSON() {
	if m != nil && m.rawJSON == nil {
		if b, err := json.Marshal(m); err == nil {
			m.rawJSON = b
		}
	}
}

var upgrader = websocket.Upgrader{
	ReadBufferSize:  1024,
	WriteBufferSize: 1024,
	CheckOrigin: func(r *http.Request) bool {
		// In production, validate origin
		return true
	},
}

func NewHub(db *sql.DB) *Hub {
	return &Hub{
		clients:      make(map[int]*Client),
		pendingCalls: make(map[int]*PendingCall),
		broadcast:    make(chan interface{}, 256),
		register:     make(chan *Client),
		unregister:   make(chan *Client),
		db:           db,
		stop:         make(chan struct{}),
	}
}

// Stop terminates the hub's run loop.
func (h *Hub) Stop() {
	h.mu.Lock()
	defer h.mu.Unlock()
	select {
	case <-h.stop:
		return
	default:
		close(h.stop)
	}
}

// SetPushNotifier sets the push notifier on the hub.
func (h *Hub) SetPushNotifier(pn PushNotifier) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.pushNotifier = pn
}

func (h *Hub) getPushNotifier() PushNotifier {
	h.mu.RLock()
	defer h.mu.RUnlock()
	return h.pushNotifier
}

// IsUserOnline checks if a user is currently connected
func (h *Hub) IsUserOnline(userID int) bool {
	h.mu.RLock()
	defer h.mu.RUnlock()
	_, ok := h.clients[userID]
	return ok
}

// BroadcastMessage allows handlers to broadcast a message event to connected clients
func (h *Hub) BroadcastMessage(messageID, senderID, receiverID, replyToID int, content, status, fileName, fileURL, fileType, clientMsgID string) {
	msg := &MessageEvent{
		Type:        "message",
		MessageID:   messageID,
		ReplyToID:   replyToID,
		ClientMsgID: clientMsgID,
		SenderID:    senderID,
		ReceiverID:  receiverID,
		Content:     content,
		Status:      status,
		CreatedAt:   time.Now(),
		FileName:    fileName,
		FileURL:     fileURL,
		FileType:    fileType,
	}
	h.enqueueBroadcast(msg)
}

// BroadcastStatusUpdate notifies participants that a message changed status.
func (h *Hub) BroadcastStatusUpdate(messageID, senderID, receiverID int, status string) {
	h.enqueueBroadcast(&MessageEvent{
		Type:       "status_update",
		MessageID:  messageID,
		Status:     status,
		SenderID:   senderID,
		ReceiverID: receiverID,
	})
}

func (h *Hub) BroadcastBatchStatusUpdate(messageIDs []int, senderID, receiverID int, status string) {
	if len(messageIDs) == 0 {
		return
	}
	h.enqueueBroadcast(&MessageEvent{
		Type:       "status_update",
		MessageIDs: messageIDs,
		Status:     status,
		SenderID:   senderID,
		ReceiverID: receiverID,
	})
}

// BroadcastReactionUpdate notifies both participants of a message's updated reactions.
func (h *Hub) BroadcastReactionUpdate(messageID, senderID, receiverID int, reactions []models.MessageReaction) {
	h.enqueueBroadcast(&MessageEvent{
		Type:       "reaction_update",
		MessageID:  messageID,
		SenderID:   senderID,
		ReceiverID: receiverID,
		Reactions:  reactions,
	})
}

func (h *Hub) enqueueBroadcast(msg interface{}) bool {
	select {
	case h.broadcast <- msg:
		return true
	case <-h.stop:
		return false
	}
}

// markPendingDelivered flips 'sent' messages addressed to userID to 'delivered'
// (called when the user connects) and notifies the senders.
func (h *Hub) markPendingDelivered(userID int) {
	if h.db == nil {
		return
	}
	rows, err := h.db.Query(`
		UPDATE messages
		SET status = 'delivered', delivered_at = CURRENT_TIMESTAMP
		WHERE receiver_id = ? AND status = 'sent'
		RETURNING id, sender_id
	`, userID)
	if err != nil {
		log.Printf("markPendingDelivered: %v", err)
		return
	}
	bySender := make(map[int][]int)
	senderOrder := make([]int, 0)
	for rows.Next() {
		var id, sender int
		if err := rows.Scan(&id, &sender); err == nil {
			if _, exists := bySender[sender]; !exists {
				senderOrder = append(senderOrder, sender)
			}
			bySender[sender] = append(bySender[sender], id)
		}
	}
	if err := rows.Err(); err != nil {
		log.Printf("markPendingDelivered rows: %v", err)
	}
	rows.Close()
	for _, sender := range senderOrder {
		ids := bySender[sender]
		if len(ids) == 1 {
			if !h.enqueueBroadcast(&MessageEvent{Type: "status_update", MessageID: ids[0], Status: "delivered", SenderID: sender, ReceiverID: userID}) {
				return
			}
		} else if len(ids) > 1 {
			if !h.enqueueBroadcast(&MessageEvent{Type: "status_update", MessageIDs: ids, Status: "delivered", SenderID: sender, ReceiverID: userID}) {
				return
			}
		}
	}
}

func (h *Hub) Run() {
	for {
		select {
		case <-h.stop:
			h.mu.Lock()
			for id, client := range h.clients {
				delete(h.clients, id)
				close(client.send)
			}
			h.mu.Unlock()
			return
		case client := <-h.register:
			h.mu.Lock()
			_, wasOnline := h.clients[client.userID]
			if existing, ok := h.clients[client.userID]; ok && existing != client {
				// Replace a stale connection for the same user; its writePump
				// will exit and its unregister event is ignored by identity check.
				close(existing.send)
			}
			h.clients[client.userID] = client
			var pendingOffer *MessageEvent
			if pending, ok := h.pendingCalls[client.userID]; ok {
				if time.Since(pending.CreatedAt) < 45*time.Second {
					pendingOffer = pending.Event
				}
				delete(h.pendingCalls, client.userID)
			}
			totalClients := len(h.clients)
			h.mu.Unlock()
			log.Printf("User %d connected (total: %d)", client.userID, totalClients)
			if !wasOnline {
				online := true
				select {
				case h.broadcast <- &MessageEvent{
					Type:     "user_status",
					UserID:   client.userID,
					IsOnline: &online,
				}:
				default:
				}
			}
			// Messages sent while this user was offline are now deliverable.
			go h.markPendingDelivered(client.userID)
			if pendingOffer != nil {
				select {
				case client.send <- pendingOffer:
					log.Printf("Delivered pending call offer to user %d from user %d", client.userID, pendingOffer.SenderID)
				default:
				}
			}

		case client := <-h.unregister:
			h.mu.Lock()
			removed := false
			if current, ok := h.clients[client.userID]; ok && current == client {
				delete(h.clients, client.userID)
				close(client.send)
				removed = true
			}
			totalClients := len(h.clients)
			h.mu.Unlock()
			log.Printf("User %d disconnected (total: %d)", client.userID, totalClients)
			if removed {
				online := false
				select {
				case h.broadcast <- &MessageEvent{
					Type:     "user_status",
					UserID:   client.userID,
					IsOnline: &online,
				}:
				default:
				}
			}

		case message := <-h.broadcast:
			h.broadcast_message(message)
		}
	}
}

func (h *Hub) lookupUsername(userID int) string {
	if v, ok := h.usernameCache.Load(userID); ok {
		return v.(string)
	}
	var username string
	if h.db != nil {
		_ = h.db.QueryRow("SELECT username FROM users WHERE id = ?", userID).Scan(&username)
	}
	if username != "" {
		h.usernameCache.Store(userID, username)
		return username
	}
	return "someone"
}

func (h *Hub) broadcast_message(message interface{}) {
	switch msg := message.(type) {
	case *MessageEvent:
		msg.prepareJSON()
		if msg.Type == "message" {
			// Check if receiver is connected
			h.mu.RLock()
			receiverOnline := false
			if client, ok := h.clients[msg.ReceiverID]; ok {
				receiverOnline = true
				select {
				case client.send <- msg:
				default:
					log.Printf("Message channel full for user %d", msg.ReceiverID)
				}
			}
			// Also send to sender so they get the canonical message id
			if sender, ok := h.clients[msg.SenderID]; ok {
				select {
				case sender.send <- msg:
				default:
				}
			}
			h.mu.RUnlock()

			if pn := h.getPushNotifier(); !receiverOnline && pn != nil {
				receiverID := msg.ReceiverID
				senderID := msg.SenderID
				go func(rID, sID int) {
					pn.SendNewMessageNotification(rID, sID, h.lookupUsername(sID))
				}(receiverID, senderID)
			}
		} else if msg.Type == "status_update" || msg.Type == "reaction_update" {
			// Broadcast status/reaction updates to both sender and receiver when available
			h.mu.RLock()
			if client, ok := h.clients[msg.SenderID]; ok {
				select {
				case client.send <- msg:
				default:
				}
			}
			if client, ok := h.clients[msg.ReceiverID]; ok {
				select {
				case client.send <- msg:
				default:
				}
			}
			h.mu.RUnlock()
		} else if msg.Type == "user_status" {
			h.mu.RLock()
			for id, client := range h.clients {
				if id == msg.UserID {
					continue
				}
				select {
				case client.send <- msg:
				default:
				}
			}
			h.mu.RUnlock()
		} else {
			// WebRTC signaling - forward to receiver if online
			h.mu.Lock()
			client, receiverOnline := h.clients[msg.ReceiverID]
			if receiverOnline {
				select {
				case client.send <- msg:
				default:
				}
			}

			if msg.Type == "call_offer" {
				if !receiverOnline {
					now := time.Now()
					for uid, p := range h.pendingCalls {
						if now.Sub(p.CreatedAt) >= 45*time.Second {
							delete(h.pendingCalls, uid)
						}
					}
					h.pendingCalls[msg.ReceiverID] = &PendingCall{
						Event:     msg,
						CreatedAt: now,
					}
				}
			} else if msg.Type == "call_hangup" || msg.Type == "call_reject" {
				delete(h.pendingCalls, msg.ReceiverID)
				delete(h.pendingCalls, msg.SenderID)
			}
			h.mu.Unlock()

			if pn := h.getPushNotifier(); msg.Type == "call_offer" && !receiverOnline && pn != nil {
				receiverID := msg.ReceiverID
				senderID := msg.SenderID
				callType := callTypeFromPayload(msg.Payload)
				go func(rID, sID int, cType string) {
					pn.SendIncomingCallNotification(rID, h.lookupUsername(sID), sID, cType)
				}(receiverID, senderID, callType)
			}
		}
	}
}

func (h *Hub) HandleWebSocket(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	conn, err := upgrader.Upgrade(c.Writer, c.Request, nil)
	if err != nil {
		log.Printf("Upgrade error: %v", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("websocket upgrade failed")})
		return
	}

	client := &Client{
		userID: userID.(int),
		conn:   conn,
		hub:    h,
		send:   make(chan interface{}, 256),
	}

	select {
	case h.register <- client:
	case <-h.stop:
		conn.Close()
		return
	}

	go client.readPump()
	go client.writePump()
}

func (c *Client) readPump() {
	defer func() {
		select {
		case c.hub.unregister <- c:
		case <-c.hub.stop:
		}
		c.conn.Close()
	}()

	c.conn.SetReadLimit(1 << 20)
	c.conn.SetReadDeadline(time.Now().Add(60 * time.Second))
	c.conn.SetPongHandler(func(string) error {
		c.conn.SetReadDeadline(time.Now().Add(60 * time.Second))
		return nil
	})

	for {
		_, data, err := c.conn.ReadMessage()
		if err != nil {
			if websocket.IsUnexpectedCloseError(err, websocket.CloseGoingAway, websocket.CloseAbnormalClosure) {
				log.Printf("WebSocket error: %v", err)
			}
			break
		}
		c.conn.SetReadDeadline(time.Now().Add(60 * time.Second))

		var event InboundEvent
		if err := json.Unmarshal(data, &event); err != nil {
			continue
		}

		switch event.Type {
		case "ping":
			select {
			case c.send <- &MessageEvent{Type: "pong"}:
			default:
			}
		case "message":
			c.handleMessageEvent(&event)
		case "mark_delivered":
			c.handleMarkDelivered(&event)
		case "mark_read":
			c.handleMarkRead(&event)
		case "call_offer", "call_answer", "call_renegotiate", "ice_candidate", "call_reject", "call_hangup", "call_ringing", "call_media_state", "typing":
			c.handleSignalingEvent(&event)
		}
	}
}

func (c *Client) handleMessageEvent(event *InboundEvent) {
	if event == nil || event.ReceiverID <= 0 || event.ReceiverID == c.userID {
		return
	}
	if c.hub == nil || c.hub.db == nil {
		return
	}

	var receiverExists bool
	if err := c.hub.db.QueryRow("SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)", event.ReceiverID).Scan(&receiverExists); err != nil || !receiverExists {
		return
	}

	clientMsgID := strings.TrimSpace(event.ClientMsgID)
	if len(clientMsgID) > 128 {
		return
	}

	encrypted := event.Encrypted

	var (
		content            string
		e2eeVersion        int
		algorithm          string
		senderDeviceID     string
		keyID              string
		iv                 string
		ciphertext         string
		aad                string
		ephemeralPublicKey string
		envelopesJSON      string
		envelopes          []models.E2EEEnvelope
	)

	if encrypted {
		encodedEnvs, ok := e2ee.ValidateEncryptedMessage(c.hub.db, e2ee.MessageEnvelopeInput{
			SenderID:           c.userID,
			ReceiverID:         event.ReceiverID,
			ClientMsgID:        clientMsgID,
			E2EEVersion:        event.E2EEVersion,
			Algorithm:          event.Algorithm,
			SenderDeviceID:     event.SenderDeviceID,
			KeyID:              event.KeyID,
			IV:                 event.IV,
			Ciphertext:         event.Ciphertext,
			AAD:                event.AAD,
			EphemeralPublicKey: event.EphemeralPublicKey,
			Envelopes:          event.Envelopes,
		})
		if !ok {
			return
		}
		e2eeVersion = event.E2EEVersion
		algorithm = event.Algorithm
		senderDeviceID = event.SenderDeviceID
		keyID = event.KeyID
		iv = event.IV
		ciphertext = event.Ciphertext
		aad = event.AAD
		ephemeralPublicKey = event.EphemeralPublicKey
		envelopesJSON = encodedEnvs
		envelopes = event.Envelopes
		content = ""
	} else {
		content = event.Content
		if content == "" {
			return
		}
	}

	// Replies may only reference a message in the same direct conversation.
	replyToID := 0
	if event.ReplyToID > 0 {
		var replyExists bool
		err := c.hub.db.QueryRow(`
			SELECT EXISTS(
				SELECT 1 FROM messages
				WHERE id = ? AND (
					(sender_id = ? AND receiver_id = ?) OR
					(sender_id = ? AND receiver_id = ?)
				)
			)
		`, event.ReplyToID, c.userID, event.ReceiverID, event.ReceiverID, c.userID).Scan(&replyExists)
		if err == nil && replyExists {
			replyToID = event.ReplyToID
		}
	}

	var replyToArg interface{}
	if replyToID > 0 {
		replyToArg = replyToID
	}
	var clientMsgIDArg interface{}
	if clientMsgID != "" {
		clientMsgIDArg = clientMsgID
	}
	var ephPubArg interface{}
	if ephemeralPublicKey != "" {
		ephPubArg = ephemeralPublicKey
	}
	var envelopesArg interface{}
	if envelopesJSON != "" {
		envelopesArg = envelopesJSON
	}

	result, err := c.hub.db.Exec(`
		INSERT INTO messages (client_message_id, sender_id, receiver_id, content, encrypted, e2ee_v, alg, sender_device_id, key_id, iv, ciphertext, aad, eph_pub, e2ee_envelopes, status, created_at, reply_to_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', CURRENT_TIMESTAMP, ?)
		ON CONFLICT DO NOTHING
	`, clientMsgIDArg, c.userID, event.ReceiverID, content, encrypted, e2eeVersion, algorithm, senderDeviceID, keyID, iv, ciphertext, aad, ephPubArg, envelopesArg, replyToArg)

	if err != nil {
		log.Printf("Failed to save message: %v", err)
		return
	}
	if rows, rErr := result.RowsAffected(); rErr == nil && rows == 0 {
		return
	}

	msgID, _ := result.LastInsertId()

	// Broadcast to hub
	msg := &MessageEvent{
		Type:               "message",
		MessageID:          int(msgID),
		ReplyToID:          replyToID,
		SenderID:           c.userID,
		ReceiverID:         event.ReceiverID,
		ClientMsgID:        clientMsgID,
		Content:            content,
		Encrypted:          encrypted,
		E2EEVersion:        e2eeVersion,
		Algorithm:          algorithm,
		SenderDeviceID:     senderDeviceID,
		KeyID:              keyID,
		IV:                 iv,
		Ciphertext:         ciphertext,
		AAD:                aad,
		EphemeralPublicKey: ephemeralPublicKey,
		Envelopes:          envelopes,
		Status:             "sent",
		CreatedAt:          time.Now(),
	}

	c.hub.enqueueBroadcast(msg)
}

func callTypeFromPayload(payload map[string]interface{}) string {
	if rawType, ok := payload["call_type"].(string); ok && rawType == "video" {
		return "video"
	}
	return "audio"
}

func (c *Client) handleSignalingEvent(event *InboundEvent) {
	if event == nil || event.ReceiverID <= 0 || event.ReceiverID == c.userID {
		return
	}

	msg := &MessageEvent{
		Type:       event.Type,
		SenderID:   c.userID,
		ReceiverID: event.ReceiverID,
		Payload:    event.Payload,
	}

	c.hub.enqueueBroadcast(msg)
}

func (c *Client) handleMarkDelivered(event *InboundEvent) {
	if event == nil || event.MessageID <= 0 {
		return
	}
	if c.hub == nil || c.hub.db == nil {
		return
	}

	// Update database and retrieve sender_id in a single query
	var senderID int
	err := c.hub.db.QueryRow(`
		UPDATE messages 
		SET status = 'delivered', delivered_at = CURRENT_TIMESTAMP
		WHERE id = ? AND receiver_id = ? AND status = 'sent'
		RETURNING sender_id
	`, event.MessageID, c.userID).Scan(&senderID)

	if err != nil {
		return
	}

	// Broadcast status update
	msg := &MessageEvent{
		Type:       "status_update",
		MessageID:  event.MessageID,
		Status:     "delivered",
		SenderID:   senderID,
		ReceiverID: c.userID,
	}

	c.hub.enqueueBroadcast(msg)
}

func (c *Client) handleMarkRead(event *InboundEvent) {
	if event == nil || event.MessageID <= 0 {
		return
	}
	if c.hub == nil || c.hub.db == nil {
		return
	}

	// Update database and retrieve sender_id in a single query
	var senderID int
	err := c.hub.db.QueryRow(`
		UPDATE messages 
		SET status = 'read', read_at = CURRENT_TIMESTAMP,
		    delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP)
		WHERE id = ? AND receiver_id = ? AND status != 'read'
		RETURNING sender_id
	`, event.MessageID, c.userID).Scan(&senderID)

	if err != nil {
		return
	}

	// Broadcast status update
	msg := &MessageEvent{
		Type:       "status_update",
		MessageID:  event.MessageID,
		Status:     "read",
		SenderID:   senderID,
		ReceiverID: c.userID,
	}

	c.hub.enqueueBroadcast(msg)
}

func (c *Client) writePump() {
	ticker := time.NewTicker(54 * time.Second)
	defer func() {
		ticker.Stop()
		c.conn.Close()
	}()

	for {
		select {
		case message, ok := <-c.send:
			c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if !ok {
				c.conn.WriteMessage(websocket.CloseMessage, []byte{})
				return
			}

			w, err := c.conn.NextWriter(websocket.TextMessage)
			if err != nil {
				return
			}

			var data []byte
			if ev, ok := message.(*MessageEvent); ok && len(ev.rawJSON) > 0 {
				data = ev.rawJSON
			} else {
				data, _ = json.Marshal(message)
			}
			w.Write(data)

			if err := w.Close(); err != nil {
				return
			}

		case <-ticker.C:
			c.conn.SetWriteDeadline(time.Now().Add(10 * time.Second))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}
