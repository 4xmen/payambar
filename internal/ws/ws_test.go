package ws

import (
	"database/sql"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/4xmen/payambar/internal/models"
	"github.com/gin-gonic/gin"
	"github.com/gorilla/websocket"
	_ "github.com/mattn/go-sqlite3"
)

func setupTestDB(t *testing.T) *sql.DB {
	db, err := sql.Open("sqlite3", ":memory:")
	if err != nil {
		t.Fatalf("Failed to open test db: %v", err)
	}

	_, err = db.Exec(`
		CREATE TABLE IF NOT EXISTS users (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			username TEXT UNIQUE NOT NULL,
			password_hash TEXT NOT NULL,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);

		CREATE TABLE IF NOT EXISTS messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			sender_id INTEGER NOT NULL,
			receiver_id INTEGER NOT NULL,
			content TEXT NOT NULL,
			encrypted INTEGER NOT NULL DEFAULT 0,
			e2ee_v INTEGER,
			alg TEXT,
			sender_device_id TEXT,
			key_id TEXT,
			iv TEXT,
			ciphertext TEXT,
			aad TEXT,
			status TEXT DEFAULT 'sent',
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			delivered_at TIMESTAMP,
			read_at TIMESTAMP,
			reply_to_id INTEGER
		);

		CREATE TABLE IF NOT EXISTS message_reactions (
			message_id INTEGER NOT NULL,
			user_id INTEGER NOT NULL,
			emoji TEXT NOT NULL,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (message_id, user_id, emoji)
		);
	`)
	if err != nil {
		t.Fatalf("Failed to create tables: %v", err)
	}

	// Create test users
	db.Exec("INSERT INTO users (id, username, password_hash) VALUES (1, 'user1', 'hash1')")
	db.Exec("INSERT INTO users (id, username, password_hash) VALUES (2, 'user2', 'hash2')")

	return db
}

func TestHubCreation(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	if hub == nil {
		t.Fatal("NewHub returned nil")
	}

	if hub.clients == nil {
		t.Error("Hub clients map is nil")
	}
	if hub.broadcast == nil {
		t.Error("Hub broadcast channel is nil")
	}
	if hub.register == nil {
		t.Error("Hub register channel is nil")
	}
	if hub.unregister == nil {
		t.Error("Hub unregister channel is nil")
	}
}

func TestHubRun(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	// Allow hub goroutine to start
	time.Sleep(10 * time.Millisecond)

	// Test registering a client
	client := &Client{
		userID: 1,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	hub.register <- client

	// Wait for registration
	time.Sleep(10 * time.Millisecond)

	hub.mu.RLock()
	if _, ok := hub.clients[1]; !ok {
		t.Error("Client was not registered")
	}
	hub.mu.RUnlock()

	// Test unregistering
	hub.unregister <- client

	time.Sleep(10 * time.Millisecond)

	hub.mu.RLock()
	if _, ok := hub.clients[1]; ok {
		t.Error("Client was not unregistered")
	}
	hub.mu.RUnlock()
}

func TestMessageEvent(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	time.Sleep(10 * time.Millisecond)

	// Register two clients
	client1 := &Client{
		userID: 1,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}
	client2 := &Client{
		userID: 2,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	hub.register <- client1
	hub.register <- client2

	time.Sleep(10 * time.Millisecond)

	// Send a message from user 1 to user 2
	msg := &MessageEvent{
		Type:       "message",
		MessageID:  1,
		SenderID:   1,
		ReceiverID: 2,
		Content:    "Hello!",
		Status:     "sent",
		CreatedAt:  time.Now(),
	}

	hub.broadcast <- msg

	// Wait for message delivery
	time.Sleep(50 * time.Millisecond)

	// Check if client2 received the message
	select {
	case received := <-client2.send:
		receivedMsg, ok := received.(*MessageEvent)
		if !ok {
			t.Error("Received wrong type")
		}
		if receivedMsg.Content != "Hello!" {
			t.Errorf("Expected 'Hello!', got '%s'", receivedMsg.Content)
		}
	default:
		t.Error("Client2 did not receive the message")
	}

	// Check if client1 also received a copy (for confirmation)
	select {
	case received := <-client1.send:
		receivedMsg, ok := received.(*MessageEvent)
		if !ok {
			t.Error("Received wrong type")
		}
		if receivedMsg.Type != "message" && receivedMsg.Type != "status_update" {
			t.Errorf("Expected message or status_update, got '%s'", receivedMsg.Type)
		}
	default:
		// It's okay if sender doesn't receive immediate copy
	}
}

func TestStatusUpdateBroadcast(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	time.Sleep(10 * time.Millisecond)

	client1 := &Client{
		userID: 1,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}
	client2 := &Client{
		userID: 2,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	hub.register <- client1
	hub.register <- client2

	time.Sleep(10 * time.Millisecond)

	// Send status update
	statusUpdate := &MessageEvent{
		Type:       "status_update",
		MessageID:  1,
		Status:     "read",
		SenderID:   1,
		ReceiverID: 2,
	}

	hub.broadcast <- statusUpdate

	time.Sleep(50 * time.Millisecond)

	// Both clients should receive the status update
	receivedCount := 0

	select {
	case <-client1.send:
		receivedCount++
	default:
	}

	select {
	case <-client2.send:
		receivedCount++
	default:
	}

	if receivedCount == 0 {
		t.Error("No clients received the status update")
	}
}

func TestWebSocketIntegration(t *testing.T) {
	gin.SetMode(gin.TestMode)

	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	// Create a test server
	router := gin.New()

	// Simple middleware that sets user_id from query param for testing
	router.GET("/ws", func(c *gin.Context) {
		c.Set("user_id", 1)
		hub.HandleWebSocket(c)
	})

	server := httptest.NewServer(router)
	defer server.Close()

	// Convert http:// to ws://
	wsURL := "ws" + strings.TrimPrefix(server.URL, "http") + "/ws"

	// Connect to WebSocket
	ws, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("Failed to connect to WebSocket: %v", err)
	}
	defer ws.Close()

	// Wait for connection to be registered
	time.Sleep(50 * time.Millisecond)

	// Check if client is registered
	hub.mu.RLock()
	_, connected := hub.clients[1]
	hub.mu.RUnlock()

	if !connected {
		t.Error("WebSocket client was not registered in hub")
	}
}

func TestMessageSaveToDatabase(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	time.Sleep(10 * time.Millisecond)

	// Create a test client
	client := &Client{
		userID: 1,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	// Simulate handling a message event
	event := map[string]interface{}{
		"type":        "message",
		"receiver_id": float64(2),
		"content":     "Test message",
	}

	client.handleMessageEvent(event)

	// Check if message was saved to database
	var count int
	err := db.QueryRow("SELECT COUNT(*) FROM messages WHERE sender_id = 1 AND receiver_id = 2").Scan(&count)
	if err != nil {
		t.Fatalf("Failed to query messages: %v", err)
	}

	if count != 1 {
		t.Errorf("Expected 1 message in database, got %d", count)
	}

	// Verify message content
	var content string
	err = db.QueryRow("SELECT content FROM messages WHERE sender_id = 1 AND receiver_id = 2").Scan(&content)
	if err != nil {
		t.Fatalf("Failed to query message content: %v", err)
	}

	if content != "Test message" {
		t.Errorf("Expected 'Test message', got '%s'", content)
	}
}

func TestHandleEncryptedMessageEvent(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()
	time.Sleep(10 * time.Millisecond)

	client := &Client{userID: 1, hub: hub, send: make(chan interface{}, 256)}
	event := map[string]interface{}{
		"type":             "message",
		"receiver_id":      float64(2),
		"encrypted":        true,
		"e2ee_v":           float64(1),
		"alg":              "AES-256-GCM",
		"sender_device_id": "web-device-1",
		"key_id":           "k-1",
		"iv":               "iv-b64",
		"ciphertext":       "cipher-b64",
		"aad":              "aad-b64",
	}

	client.handleMessageEvent(event)

	var encrypted int
	var ciphertext, iv, alg string
	err := db.QueryRow("SELECT encrypted, ciphertext, iv, alg FROM messages WHERE sender_id = 1 AND receiver_id = 2").Scan(&encrypted, &ciphertext, &iv, &alg)
	if err != nil {
		t.Fatalf("Failed to query encrypted message: %v", err)
	}
	if encrypted != 1 {
		t.Fatalf("expected encrypted=1, got %d", encrypted)
	}
	if ciphertext != "cipher-b64" || iv != "iv-b64" || alg != "AES-256-GCM" {
		t.Fatalf("unexpected envelope values: ciphertext=%s iv=%s alg=%s", ciphertext, iv, alg)
	}
}

func TestMarkDelivered(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	// Insert a test message
	result, err := db.Exec(`
		INSERT INTO messages (sender_id, receiver_id, content, status) 
		VALUES (1, 2, 'Test', 'sent')
	`)
	if err != nil {
		t.Fatalf("Failed to insert message: %v", err)
	}
	msgID, _ := result.LastInsertId()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	time.Sleep(10 * time.Millisecond)

	// Create client as receiver
	client := &Client{
		userID: 2,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	event := map[string]interface{}{
		"type":       "mark_delivered",
		"message_id": float64(msgID),
	}

	client.handleMarkDelivered(event)

	// Check status in database
	var status string
	err = db.QueryRow("SELECT status FROM messages WHERE id = ?", msgID).Scan(&status)
	if err != nil {
		t.Fatalf("Failed to query status: %v", err)
	}

	if status != "delivered" {
		t.Errorf("Expected status 'delivered', got '%s'", status)
	}
}

func TestMarkRead(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	// Insert a test message
	result, err := db.Exec(`
		INSERT INTO messages (sender_id, receiver_id, content, status) 
		VALUES (1, 2, 'Test', 'delivered')
	`)
	if err != nil {
		t.Fatalf("Failed to insert message: %v", err)
	}
	msgID, _ := result.LastInsertId()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	time.Sleep(10 * time.Millisecond)

	// Create client as receiver
	client := &Client{
		userID: 2,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	event := map[string]interface{}{
		"type":       "mark_read",
		"message_id": float64(msgID),
	}

	client.handleMarkRead(event)

	// Check status in database
	var status string
	err = db.QueryRow("SELECT status FROM messages WHERE id = ?", msgID).Scan(&status)
	if err != nil {
		t.Fatalf("Failed to query status: %v", err)
	}

	if status != "read" {
		t.Errorf("Expected status 'read', got '%s'", status)
	}
}

func TestInvalidMessageEvent(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	client := &Client{
		userID: 1,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	tests := []struct {
		name  string
		event map[string]interface{}
	}{
		{
			name:  "missing receiver_id",
			event: map[string]interface{}{"type": "message", "content": "test"},
		},
		{
			name:  "missing content",
			event: map[string]interface{}{"type": "message", "receiver_id": float64(2)},
		},
		{
			name:  "empty content",
			event: map[string]interface{}{"type": "message", "receiver_id": float64(2), "content": ""},
		},
		{
			name:  "self message",
			event: map[string]interface{}{"type": "message", "receiver_id": float64(1), "content": "test"},
		},
		{
			name:  "unknown receiver",
			event: map[string]interface{}{"type": "message", "receiver_id": float64(999), "content": "test"},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			initialCount := countMessages(db)
			client.handleMessageEvent(tt.event)
			afterCount := countMessages(db)

			if afterCount != initialCount {
				t.Errorf("Message was saved despite invalid data")
			}
		})
	}
}

func countMessages(db *sql.DB) int {
	var count int
	db.QueryRow("SELECT COUNT(*) FROM messages").Scan(&count)
	return count
}

func TestMessageEventJSON(t *testing.T) {
	msg := &MessageEvent{
		Type:       "message",
		MessageID:  123,
		SenderID:   1,
		ReceiverID: 2,
		Content:    "Hello",
		Status:     "sent",
		CreatedAt:  time.Date(2026, 1, 25, 12, 0, 0, 0, time.UTC),
	}

	data, err := json.Marshal(msg)
	if err != nil {
		t.Fatalf("Failed to marshal: %v", err)
	}

	var decoded MessageEvent
	err = json.Unmarshal(data, &decoded)
	if err != nil {
		t.Fatalf("Failed to unmarshal: %v", err)
	}

	if decoded.MessageID != 123 {
		t.Errorf("Expected message_id 123, got %d", decoded.MessageID)
	}
	if decoded.Content != "Hello" {
		t.Errorf("Expected content 'Hello', got '%s'", decoded.Content)
	}
}

func TestSignalingForwarding(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	time.Sleep(10 * time.Millisecond)

	// Register two clients
	client1 := &Client{
		userID: 1,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}
	client2 := &Client{
		userID: 2,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	hub.register <- client1
	hub.register <- client2

	time.Sleep(10 * time.Millisecond)

	// Simulate a call_offer from user 1 to user 2
	offerEvent := map[string]interface{}{
		"type":        "call_offer",
		"receiver_id": float64(2),
		"payload": map[string]interface{}{
			"offer": "test-sdp-offer",
		},
	}

	client1.handleSignalingEvent(offerEvent)

	// Wait for delivery
	time.Sleep(50 * time.Millisecond)

	// Check if client2 received the offer
	select {
	case received := <-client2.send:
		receivedMsg, ok := received.(*MessageEvent)
		if !ok {
			t.Fatal("Received wrong type")
		}
		if receivedMsg.Type != "call_offer" {
			t.Errorf("Expected type 'call_offer', got '%s'", receivedMsg.Type)
		}
		if receivedMsg.Payload["offer"] != "test-sdp-offer" {
			t.Errorf("Expected offer 'test-sdp-offer', got '%v'", receivedMsg.Payload["offer"])
		}
	default:
		t.Error("Client2 did not receive the call_offer")
	}

	// Check that client1 did NOT receive the offer (signaling should be one-way)
	select {
	case <-client1.send:
		t.Error("Sender received their own signaling message")
	default:
		// Correct
	}
}

func TestCallRingingSignaling(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	client1 := &Client{
		userID: 1,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}
	client2 := &Client{
		userID: 2,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}

	hub.register <- client1
	hub.register <- client2

	time.Sleep(10 * time.Millisecond)

	// Simulate call_ringing from user 2 to user 1
	ringingEvent := map[string]interface{}{
		"type":        "call_ringing",
		"receiver_id": float64(1),
	}

	client2.handleSignalingEvent(ringingEvent)

	time.Sleep(50 * time.Millisecond)

	select {
	case received := <-client1.send:
		receivedMsg, ok := received.(*MessageEvent)
		if !ok {
			t.Fatal("Received wrong type")
		}
		if receivedMsg.Type != "call_ringing" {
			t.Errorf("Expected type 'call_ringing', got '%s'", receivedMsg.Type)
		}
		if receivedMsg.SenderID != 2 || receivedMsg.ReceiverID != 1 {
			t.Errorf("Expected SenderID 2, ReceiverID 1, got %d, %d", receivedMsg.SenderID, receivedMsg.ReceiverID)
		}
	default:
		t.Error("Client1 did not receive the call_ringing event")
	}
}

func TestHubStop(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	done := make(chan struct{})
	go func() {
		hub.Run()
		close(done)
	}()

	client := &Client{
		userID: 1,
		hub:    hub,
		send:   make(chan interface{}, 256),
	}
	hub.register <- client

	time.Sleep(10 * time.Millisecond)

	hub.Stop()

	select {
	case <-done:
		// Success, Run() exited cleanly
	case <-time.After(1 * time.Second):
		t.Fatal("hub.Run() did not exit after Stop()")
	}

	// Verify client send channel was closed
	select {
	case _, ok := <-client.send:
		if ok {
			t.Error("expected client.send channel to be closed")
		}
	default:
		t.Error("expected client.send channel to be closed and readable")
	}

	// Double Stop should not panic
	hub.Stop()
}

func TestPendingMessagesDeliveredOnConnect(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	// Sent by user1 while user2 was offline.
	res, err := db.Exec("INSERT INTO messages (sender_id, receiver_id, content, status) VALUES (1, 2, 'hi', 'sent')")
	if err != nil {
		t.Fatal(err)
	}
	msgID, _ := res.LastInsertId()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()

	sender := &Client{userID: 1, hub: hub, send: make(chan interface{}, 16)}
	hub.register <- sender
	time.Sleep(20 * time.Millisecond)

	// user2 connects -> pending message becomes delivered, sender is notified.
	hub.register <- &Client{userID: 2, hub: hub, send: make(chan interface{}, 16)}

	select {
	case ev := <-sender.send:
		m, ok := ev.(*MessageEvent)
		if !ok || m.Type != "status_update" || m.Status != "delivered" || m.MessageID != int(msgID) {
			t.Fatalf("unexpected event: %#v", ev)
		}
	case <-time.After(time.Second):
		t.Fatal("sender was not notified of delivery")
	}

	var status string
	var deliveredAt sql.NullString
	db.QueryRow("SELECT status, delivered_at FROM messages WHERE id = ?", msgID).Scan(&status, &deliveredAt)
	if status != "delivered" || !deliveredAt.Valid {
		t.Errorf("status=%q delivered_at=%v, want delivered with timestamp", status, deliveredAt)
	}
}

func TestMessageReplyValidation(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()
	time.Sleep(10 * time.Millisecond)

	client := &Client{userID: 1, hub: hub, send: make(chan interface{}, 256)}

	result, err := db.Exec(`INSERT INTO messages (sender_id, receiver_id, content, status) VALUES (2, 1, 'from peer', 'sent')`)
	if err != nil {
		t.Fatalf("insert original: %v", err)
	}
	originalID, _ := result.LastInsertId()

	client.handleMessageEvent(map[string]interface{}{
		"type":        "message",
		"receiver_id": float64(2),
		"content":     "reply text",
		"reply_to_id": float64(originalID),
	})

	var storedReply sql.NullInt64
	if err := db.QueryRow("SELECT reply_to_id FROM messages WHERE content = 'reply text'").Scan(&storedReply); err != nil {
		t.Fatalf("query reply: %v", err)
	}
	if !storedReply.Valid || storedReply.Int64 != originalID {
		t.Fatalf("reply_to_id = %v, want %d", storedReply, originalID)
	}

	// A message from an unrelated conversation must not be accepted as a reply target.
	db.Exec("INSERT INTO users (id, username, password_hash) VALUES (3, 'user3', 'hash3')")
	otherResult, _ := db.Exec(`INSERT INTO messages (sender_id, receiver_id, content, status) VALUES (3, 1, 'other chat', 'sent')`)
	otherID, _ := otherResult.LastInsertId()

	client.handleMessageEvent(map[string]interface{}{
		"type":        "message",
		"receiver_id": float64(2),
		"content":     "invalid reply",
		"reply_to_id": float64(otherID),
	})

	if err := db.QueryRow("SELECT reply_to_id FROM messages WHERE content = 'invalid reply'").Scan(&storedReply); err != nil {
		t.Fatalf("query invalid reply: %v", err)
	}
	if storedReply.Valid {
		t.Fatalf("cross-conversation reply_to_id = %d, want NULL", storedReply.Int64)
	}
}

func TestReactionUpdateBroadcast(t *testing.T) {
	db := setupTestDB(t)
	defer db.Close()

	hub := NewHub(db)
	defer hub.Stop()
	go hub.Run()
	time.Sleep(10 * time.Millisecond)

	client1 := &Client{userID: 1, hub: hub, send: make(chan interface{}, 256)}
	client2 := &Client{userID: 2, hub: hub, send: make(chan interface{}, 256)}
	hub.register <- client1
	hub.register <- client2
	time.Sleep(10 * time.Millisecond)

	hub.BroadcastReactionUpdate(7, 1, 2, []models.MessageReaction{{Emoji: "👍", Count: 1, ReactedByMe: true}})
	time.Sleep(30 * time.Millisecond)

	for _, client := range []*Client{client1, client2} {
		select {
		case raw := <-client.send:
			event, ok := raw.(*MessageEvent)
			if !ok {
				t.Fatalf("unexpected event type %T", raw)
			}
			if event.Type != "reaction_update" || event.MessageID != 7 || len(event.Reactions) != 1 || event.Reactions[0].Emoji != "👍" {
				t.Fatalf("unexpected reaction event: %+v", event)
			}
		default:
			t.Fatalf("user %d did not receive reaction update", client.userID)
		}
	}
}
