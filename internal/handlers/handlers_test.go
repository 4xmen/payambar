package handlers

import (
	"bytes"
	"database/sql"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/color"
	"image/jpeg"
	"mime/multipart"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/4xmen/payambar/internal/auth"
	"github.com/4xmen/payambar/internal/models"
	"github.com/disintegration/imaging"
	"github.com/gin-gonic/gin"
	_ "github.com/mattn/go-sqlite3"
	"github.com/pion/turn/v4"
)

var (
	testDB        *sql.DB
	testAuthSvc   *auth.Service
	testRouter    *gin.Engine
	testUploadDir string
)

func TestMain(m *testing.M) {
	gin.SetMode(gin.TestMode)

	// Create in-memory SQLite database with shared cache mode
	// This ensures all connections in the pool share the same database
	var err error
	testDB, err = sql.Open("sqlite3", "file::memory:?cache=shared")
	if err != nil {
		panic(err)
	}

	// Run migrations
	_, err = testDB.Exec(`
		CREATE TABLE IF NOT EXISTS users (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			username TEXT UNIQUE NOT NULL,
			password_hash TEXT NOT NULL,
			display_name TEXT,
			avatar_url TEXT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);

		CREATE TABLE IF NOT EXISTS conversations (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
		);

		CREATE TABLE IF NOT EXISTS conversation_participants (
			conversation_id INTEGER NOT NULL,
			user_id INTEGER NOT NULL,
			joined_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (conversation_id, user_id)
		);

		CREATE TABLE IF NOT EXISTS messages (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			client_message_id TEXT,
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
			eph_pub TEXT,
			e2ee_envelopes TEXT,
			status TEXT DEFAULT 'sent',
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			delivered_at TIMESTAMP,
			read_at TIMESTAMP,
			reply_to_id INTEGER,
			FOREIGN KEY (sender_id) REFERENCES users(id),
			FOREIGN KEY (receiver_id) REFERENCES users(id)
		);

		CREATE TABLE IF NOT EXISTS message_reactions (
			message_id INTEGER NOT NULL,
			user_id INTEGER NOT NULL,
			emoji TEXT NOT NULL,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			PRIMARY KEY (message_id, user_id, emoji),
			FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
			FOREIGN KEY (user_id) REFERENCES users(id)
		);

		CREATE TABLE IF NOT EXISTS files (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			message_id INTEGER NOT NULL,
			file_name TEXT NOT NULL,
			file_path TEXT NOT NULL,
			file_size INTEGER NOT NULL,
			content_type TEXT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			FOREIGN KEY (message_id) REFERENCES messages(id)
		);

		CREATE TABLE IF NOT EXISTS user_device_keys (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL,
			device_id TEXT NOT NULL,
			algorithm TEXT NOT NULL,
			public_key TEXT NOT NULL,
			key_id TEXT NOT NULL,
			enc_private_key TEXT,
			enc_private_key_iv TEXT,
			kdf_salt TEXT,
			kdf_iterations INTEGER,
			kdf_alg TEXT,
			key_wrap_version INTEGER,
			updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			revoked_at TIMESTAMP,
			UNIQUE (user_id, device_id, key_id)
		);

		CREATE TABLE IF NOT EXISTS push_subscriptions (
			id INTEGER PRIMARY KEY AUTOINCREMENT,
			user_id INTEGER NOT NULL,
			endpoint TEXT NOT NULL,
			p256dh TEXT NOT NULL,
			auth TEXT NOT NULL,
			user_agent TEXT,
			device_label TEXT,
			created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
			revoked_at TIMESTAMP,
			FOREIGN KEY (user_id) REFERENCES users(id)
		);
	`)
	if err != nil {
		panic(err)
	}

	// Create unique index required for ON CONFLICT(endpoint)
	testDB.Exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_push_subscriptions_endpoint_unique ON push_subscriptions(endpoint)")

	testUploadDir, err = os.MkdirTemp("", "payambar-test-uploads")
	if err != nil {
		panic(err)
	}

	testAuthSvc = auth.New(testDB, "test-jwt-secret")
	testRouter = setupTestRouter()

	code := m.Run()

	os.RemoveAll(testUploadDir)
	testDB.Close()
	os.Exit(code)
}

func setupTestRouter() *gin.Engine {
	router := gin.New()

	authHandler := NewAuthHandler(testAuthSvc)
	msgHandler := NewMessageHandler(testDB, nil, testUploadDir, 10_485_760, "", "", "", "", nil)

	api := router.Group("/api")
	{
		api.POST("/auth/register", authHandler.Register)
		api.POST("/auth/login", authHandler.Login)
	}

	protected := api.Group("")
	protected.Use(authHandler.AuthMiddleware())
	{
		protected.GET("/messages", msgHandler.GetConversation)
		protected.GET("/conversations", msgHandler.GetConversations)
		protected.POST("/keys/devices", msgHandler.UpsertDeviceKey)
		protected.GET("/keys/devices/self", msgHandler.GetMyDeviceKeys)
		protected.GET("/keys/users/:id/devices", msgHandler.GetUserDeviceKeys)
		protected.GET("/users", msgHandler.GetUsers)
		protected.POST("/conversations", msgHandler.CreateConversation)
		protected.DELETE("/conversations/:id", msgHandler.DeleteConversation)
		protected.PUT("/messages/:id/delivered", msgHandler.MarkAsDelivered)
		protected.PUT("/messages/:id/read", msgHandler.MarkAsRead)
		protected.PUT("/users/:id/read", msgHandler.MarkConversationAsRead)
		protected.DELETE("/messages/:id", msgHandler.DeleteMessage)
		protected.POST("/messages/:id/reactions", msgHandler.ToggleReaction)
		protected.POST("/upload", msgHandler.UploadFile)
		protected.POST("/profile/avatar", msgHandler.UploadAvatar)
		protected.DELETE("/profile", msgHandler.DeleteAccount)
		protected.GET("/webrtc/config", msgHandler.GetWebRTCConfig)
		protected.POST("/push/subscribe", msgHandler.SubscribePush)
		protected.DELETE("/push/subscribe", msgHandler.UnsubscribePush)
	}

	api.GET("/push/vapid-key", msgHandler.GetVAPIDKey)

	return router
}

func clearTestData() {
	testDB.Exec("DELETE FROM push_subscriptions")
	testDB.Exec("DELETE FROM message_reactions")
	testDB.Exec("DELETE FROM files")
	testDB.Exec("DELETE FROM messages")
	testDB.Exec("DELETE FROM conversation_participants")
	testDB.Exec("DELETE FROM conversations")
	testDB.Exec("DELETE FROM users")
}

func insertDirectConversation(t *testing.T, user1ID, user2ID int) int64 {
	t.Helper()

	result, err := testDB.Exec("INSERT INTO conversations DEFAULT VALUES")
	if err != nil {
		t.Fatalf("Failed to create conversation: %v", err)
	}
	convID, err := result.LastInsertId()
	if err != nil {
		t.Fatalf("Failed to get conversation id: %v", err)
	}
	_, err = testDB.Exec(
		`INSERT INTO conversation_participants (conversation_id, user_id) VALUES (?, ?), (?, ?)`,
		convID, user1ID, convID, user2ID,
	)
	if err != nil {
		t.Fatalf("Failed to attach conversation participants: %v", err)
	}
	return convID
}

func TestRegister(t *testing.T) {
	clearTestData()

	tests := []struct {
		name       string
		setup      func()
		body       map[string]string
		wantStatus int
		wantError  bool
	}{
		{
			name:       "valid registration",
			setup:      clearTestData,
			body:       map[string]string{"username": "testuser", "password": "password123"},
			wantStatus: http.StatusCreated,
			wantError:  false,
		},
		{
			name: "duplicate username",
			setup: func() {
				clearTestData()
				_, _ = testAuthSvc.Register("testuser", "password123")
			},
			body:       map[string]string{"username": "testuser", "password": "password123"},
			wantStatus: http.StatusBadRequest,
			wantError:  true,
		},
		{
			name:       "short username",
			setup:      clearTestData,
			body:       map[string]string{"username": "ab", "password": "password123"},
			wantStatus: http.StatusBadRequest,
			wantError:  true,
		},
		{
			name:       "short password",
			setup:      clearTestData,
			body:       map[string]string{"username": "newuser", "password": "12345"},
			wantStatus: http.StatusBadRequest,
			wantError:  true,
		},
		{
			name:       "invalid username characters",
			setup:      clearTestData,
			body:       map[string]string{"username": "test@user", "password": "password123"},
			wantStatus: http.StatusBadRequest,
			wantError:  true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if tt.setup != nil {
				tt.setup()
			}
			body, _ := json.Marshal(tt.body)
			req := httptest.NewRequest("POST", "/api/auth/register", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()

			testRouter.ServeHTTP(w, req)

			if w.Code != tt.wantStatus {
				t.Errorf("Register() status = %d, want %d", w.Code, tt.wantStatus)
			}

			var resp map[string]interface{}
			json.Unmarshal(w.Body.Bytes(), &resp)

			if tt.wantError {
				if _, ok := resp["error"]; !ok {
					t.Error("Expected error response")
				}
			} else {
				if _, ok := resp["token"]; !ok {
					t.Error("Expected token in response")
				}
				if _, ok := resp["user_id"]; !ok {
					t.Error("Expected user_id in response")
				}
			}
		})
	}
}

func TestLogin(t *testing.T) {
	clearTestData()

	// Create a test user first
	_, err := testAuthSvc.Register("loginuser", "password123")
	if err != nil {
		t.Fatalf("Failed to create test user: %v", err)
	}

	tests := []struct {
		name       string
		body       map[string]string
		wantStatus int
		wantError  bool
	}{
		{
			name:       "valid login",
			body:       map[string]string{"username": "loginuser", "password": "password123"},
			wantStatus: http.StatusOK,
			wantError:  false,
		},
		{
			name:       "wrong password",
			body:       map[string]string{"username": "loginuser", "password": "wrongpassword"},
			wantStatus: http.StatusUnauthorized,
			wantError:  true,
		},
		{
			name:       "non-existent user",
			body:       map[string]string{"username": "nonexistent", "password": "password123"},
			wantStatus: http.StatusUnauthorized,
			wantError:  true,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			body, _ := json.Marshal(tt.body)
			req := httptest.NewRequest("POST", "/api/auth/login", bytes.NewReader(body))
			req.Header.Set("Content-Type", "application/json")
			w := httptest.NewRecorder()

			testRouter.ServeHTTP(w, req)

			if w.Code != tt.wantStatus {
				t.Errorf("Login() status = %d, want %d", w.Code, tt.wantStatus)
			}
		})
	}
}

func TestConversations(t *testing.T) {
	clearTestData()

	// Create two test users
	user1ID, _ := testAuthSvc.Register("user1", "password123")
	user2ID, _ := testAuthSvc.Register("user2", "password123")

	token1, _ := testAuthSvc.GenerateToken(user1ID, "user1")
	token2, _ := testAuthSvc.GenerateToken(user2ID, "user2")

	t.Run("create conversation", func(t *testing.T) {
		body, _ := json.Marshal(map[string]int{"participant_id": user2ID})
		req := httptest.NewRequest("POST", "/api/conversations", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusCreated && w.Code != http.StatusOK {
			t.Errorf("CreateConversation() status = %d, want 201 or 200", w.Code)
		}

		var resp map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &resp)

		if _, ok := resp["id"]; !ok {
			t.Error("Expected id in response")
		}
		if _, ok := resp["username"]; !ok {
			t.Error("Expected username in response")
		}
	})

	t.Run("duplicate conversation returns existing", func(t *testing.T) {
		insertDirectConversation(t, user1ID, user2ID)
		body, _ := json.Marshal(map[string]int{"participant_id": user2ID})
		req := httptest.NewRequest("POST", "/api/conversations", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Errorf("CreateConversation duplicate status = %d, want 200", w.Code)
		}
	})

	t.Run("get conversations", func(t *testing.T) {
		// Ensure conversation exists (in case subtests run in isolation)
		insertDirectConversation(t, user1ID, user2ID)

		req := httptest.NewRequest("GET", "/api/conversations", nil)
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Errorf("GetConversations() status = %d, want 200", w.Code)
		}

		var resp map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &resp)

		conversations, ok := resp["conversations"].([]interface{})
		if !ok {
			t.Errorf("Expected conversations array in response, got: %v", resp)
		}
		if len(conversations) == 0 {
			t.Error("Expected at least one conversation")
		}
	})

	t.Run("conversation only visible to participants", func(t *testing.T) {
		// Create a third user who is NOT in any conversation
		user3ID, _ := testAuthSvc.Register("user3", "password123")
		token3, _ := testAuthSvc.GenerateToken(user3ID, "user3")

		req := httptest.NewRequest("GET", "/api/conversations", nil)
		req.Header.Set("Authorization", "Bearer "+token3)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Errorf("GetConversations() status = %d, want 200", w.Code)
		}

		var resp map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &resp)

		conversations, ok := resp["conversations"].([]interface{})
		if !ok {
			t.Error("Expected conversations array in response")
		}
		if len(conversations) != 0 {
			t.Errorf("User3 should see 0 conversations, got %d", len(conversations))
		}
	})

	t.Run("cannot create conversation with self", func(t *testing.T) {
		body, _ := json.Marshal(map[string]int{"participant_id": user1ID})
		req := httptest.NewRequest("POST", "/api/conversations", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusBadRequest {
			t.Errorf("CreateConversation with self status = %d, want 400", w.Code)
		}
	})

	_ = token2 // silence unused variable warning
}

func TestMessages(t *testing.T) {
	clearTestData()

	// Create two test users
	user1ID, _ := testAuthSvc.Register("msguser1", "password123")
	user2ID, _ := testAuthSvc.Register("msguser2", "password123")

	token1, _ := testAuthSvc.GenerateToken(user1ID, "msguser1")
	token2, _ := testAuthSvc.GenerateToken(user2ID, "msguser2")

	// Create a conversation
	insertDirectConversation(t, user1ID, user2ID)

	// Insert a test message
	result, err := testDB.Exec(`
		INSERT INTO messages (sender_id, receiver_id, content, status) 
		VALUES (?, ?, ?, 'sent')
	`, user1ID, user2ID, "Hello!")
	if err != nil {
		t.Fatalf("Failed to insert message: %v", err)
	}
	msgID, _ := result.LastInsertId()

	t.Run("get messages", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/api/messages?user_id="+strconv.Itoa(user2ID), nil)
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Errorf("GetMessages() status = %d, want 200", w.Code)
		}

		var resp map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &resp)

		messages, ok := resp["messages"].([]interface{})
		if !ok {
			t.Error("Expected messages array in response")
		}
		if len(messages) == 0 {
			t.Error("Expected at least one message")
		}
	})

	t.Run("mark as delivered", func(t *testing.T) {
		if _, err := testDB.Exec("UPDATE messages SET status = 'sent', delivered_at = NULL, read_at = NULL WHERE id = ?", msgID); err != nil {
			t.Fatalf("reset: %v", err)
		}
		req := httptest.NewRequest("PUT", "/api/messages/"+strconv.FormatInt(msgID, 10)+"/delivered", nil)
		req.Header.Set("Authorization", "Bearer "+token2)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Errorf("MarkAsDelivered() status = %d, want 200", w.Code)
		}
		var status string
		var deliveredAt sql.NullString
		testDB.QueryRow("SELECT status, delivered_at FROM messages WHERE id = ?", msgID).Scan(&status, &deliveredAt)
		if status != "delivered" || !deliveredAt.Valid {
			t.Errorf("message not marked delivered: status=%q delivered_at=%v", status, deliveredAt)
		}
	})

	t.Run("mark conversation as read", func(t *testing.T) {
		if _, err := testDB.Exec("UPDATE messages SET status = 'sent', delivered_at = NULL, read_at = NULL WHERE id = ?", msgID); err != nil {
			t.Fatalf("reset: %v", err)
		}
		req := httptest.NewRequest("PUT", "/api/users/"+strconv.Itoa(user1ID)+"/read", nil)
		req.Header.Set("Authorization", "Bearer "+token2)
		w := httptest.NewRecorder()
		testRouter.ServeHTTP(w, req)
		if w.Code != http.StatusOK {
			t.Fatalf("MarkConversationAsRead() status = %d, want 200", w.Code)
		}
		var status string
		var readAt sql.NullString
		testDB.QueryRow("SELECT status, read_at FROM messages WHERE id = ?", msgID).Scan(&status, &readAt)
		if status != "read" || !readAt.Valid {
			t.Errorf("message not marked read: status=%q read_at=%v", status, readAt)
		}
	})

	t.Run("mark as read", func(t *testing.T) {
		if _, err := testDB.Exec("UPDATE messages SET status = 'sent', delivered_at = NULL, read_at = NULL WHERE id = ?", msgID); err != nil {
			t.Fatalf("reset: %v", err)
		}
		req := httptest.NewRequest("PUT", "/api/messages/"+strconv.FormatInt(msgID, 10)+"/read", nil)
		req.Header.Set("Authorization", "Bearer "+token2)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Errorf("MarkAsRead() status = %d, want 200", w.Code)
		}
		var status string
		var readAt sql.NullString
		testDB.QueryRow("SELECT status, read_at FROM messages WHERE id = ?", msgID).Scan(&status, &readAt)
		if status != "read" || !readAt.Valid {
			t.Errorf("message not marked read: status=%q read_at=%v", status, readAt)
		}
	})

	t.Run("cannot mark other's message as delivered", func(t *testing.T) {
		// Insert another message from user2 to user1
		result2, _ := testDB.Exec(`
			INSERT INTO messages (sender_id, receiver_id, content, status) 
			VALUES (?, ?, ?, 'sent')
		`, user2ID, user1ID, "Reply!")
		msgID2, _ := result2.LastInsertId()

		// Try to mark it as delivered by user2 (who is the sender, not receiver)
		req := httptest.NewRequest("PUT", "/api/messages/"+strconv.FormatInt(msgID2, 10)+"/delivered", nil)
		req.Header.Set("Authorization", "Bearer "+token2)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusForbidden {
			t.Errorf("Mark other's message status = %d, want 403", w.Code)
		}

		// Try to mark it as read by user2 (sender, not receiver)
		req = httptest.NewRequest("PUT", "/api/messages/"+strconv.FormatInt(msgID2, 10)+"/read", nil)
		req.Header.Set("Authorization", "Bearer "+token2)
		w = httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusForbidden {
			t.Errorf("Mark other's message as read status = %d, want 403", w.Code)
		}
	})

	_ = token1 // silence unused variable warning
}

func TestGetUsers(t *testing.T) {
	clearTestData()

	// Create test users
	user1ID, _ := testAuthSvc.Register("listuser1", "password123")
	testAuthSvc.Register("listuser2", "password123")
	testAuthSvc.Register("listuser3", "password123")

	token1, _ := testAuthSvc.GenerateToken(user1ID, "listuser1")

	t.Run("get users excludes current user", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/api/users", nil)
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Errorf("GetUsers() status = %d, want 200", w.Code)
		}

		var users []map[string]interface{}
		json.Unmarshal(w.Body.Bytes(), &users)

		if len(users) != 2 {
			t.Errorf("Expected 2 users (excluding self), got %d", len(users))
		}

		for _, user := range users {
			if user["username"] == "listuser1" {
				t.Error("Current user should not be in the list")
			}
		}
	})
}

func TestAuthMiddleware(t *testing.T) {
	clearTestData()

	t.Run("no token", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/api/conversations", nil)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusUnauthorized {
			t.Errorf("No token status = %d, want 401", w.Code)
		}
	})

	t.Run("invalid token", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/api/conversations", nil)
		req.Header.Set("Authorization", "Bearer invalid-token")
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusUnauthorized {
			t.Errorf("Invalid token status = %d, want 401", w.Code)
		}
	})
}

func TestGetWebRTCConfig(t *testing.T) {
	clearTestData()

	userID, _ := testAuthSvc.Register("webrtcuser", "password123")
	token, _ := testAuthSvc.GenerateToken(userID, "webrtcuser")

	t.Run("returns stun only when turn is empty", func(t *testing.T) {
		h := NewMessageHandler(testDB, nil, testUploadDir, 10_485_760, "stun:stun1.example.com:3478,stun:stun2.example.com:19302", "", "", "", nil)
		r := gin.New()
		a := NewAuthHandler(testAuthSvc)
		g := r.Group("/api")
		g.Use(a.AuthMiddleware())
		g.GET("/webrtc/config", h.GetWebRTCConfig)

		req := httptest.NewRequest("GET", "/api/webrtc/config", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("GetWebRTCConfig() status = %d, want 200", w.Code)
		}

		var resp struct {
			IceServers []map[string]interface{} `json:"iceServers"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to unmarshal response: %v", err)
		}

		if len(resp.IceServers) != 2 {
			t.Fatalf("expected 2 STUN servers, got %d", len(resp.IceServers))
		}
	})

	t.Run("adds udp and tcp turn urls", func(t *testing.T) {
		h := NewMessageHandler(testDB, nil, testUploadDir, 10_485_760, "stun:stun.example.com:19302", "turn:turn.example.com:3478", "turnuser", "turnpass", nil)
		r := gin.New()
		a := NewAuthHandler(testAuthSvc)
		g := r.Group("/api")
		g.Use(a.AuthMiddleware())
		g.GET("/webrtc/config", h.GetWebRTCConfig)

		req := httptest.NewRequest("GET", "/api/webrtc/config", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("GetWebRTCConfig() status = %d, want 200", w.Code)
		}

		var resp struct {
			IceServers []map[string]interface{} `json:"iceServers"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to unmarshal response: %v", err)
		}

		if len(resp.IceServers) != 2 {
			t.Fatalf("expected STUN + TURN entries, got %d", len(resp.IceServers))
		}

		urls, ok := resp.IceServers[1]["urls"].([]interface{})
		if !ok {
			t.Fatalf("expected turn urls array")
		}
		if len(urls) != 2 {
			t.Fatalf("expected UDP and TCP TURN URLs, got %d", len(urls))
		}
		if urls[0] != "turn:turn.example.com:3478" {
			t.Fatalf("unexpected first TURN URL: %v", urls[0])
		}
		if urls[1] != "turn:turn.example.com:3478?transport=tcp" {
			t.Fatalf("unexpected second TURN URL: %v", urls[1])
		}
		if resp.IceServers[1]["username"] != "turnuser" {
			t.Fatalf("unexpected TURN username: %v", resp.IceServers[1]["username"])
		}
		if resp.IceServers[1]["credential"] != "turnpass" {
			t.Fatalf("unexpected TURN credential: %v", resp.IceServers[1]["credential"])
		}
	})

	t.Run("supports comma-separated turn and turns urls", func(t *testing.T) {
		h := NewMessageHandler(testDB, nil, testUploadDir, 10_485_760, "stun:stun.example.com:19302", "turn:turn.example.com:3478,turns:turn.example.com:443?transport=tcp", "u", "p", nil)
		r := gin.New()
		a := NewAuthHandler(testAuthSvc)
		g := r.Group("/api")
		g.Use(a.AuthMiddleware())
		g.GET("/webrtc/config", h.GetWebRTCConfig)

		req := httptest.NewRequest("GET", "/api/webrtc/config", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("GetWebRTCConfig() status = %d, want 200", w.Code)
		}

		var resp struct {
			IceServers []map[string]interface{} `json:"iceServers"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to unmarshal response: %v", err)
		}

		urls, _ := resp.IceServers[1]["urls"].([]interface{})
		if len(urls) != 3 {
			t.Fatalf("expected 3 TURN URLs, got %v", urls)
		}
		if urls[2] != "turns:turn.example.com:443?transport=tcp" {
			t.Fatalf("unexpected turns url: %v", urls[2])
		}
	})

	t.Run("issues ephemeral TURN REST credentials when secret is configured", func(t *testing.T) {
		secret := "turn-shared-secret"
		h := NewMessageHandler(testDB, nil, testUploadDir, 10_485_760, "stun:stun.example.com:19302", "turn:turn.example.com:3478", "staticuser", "staticpass", nil)
		h.ConfigureTurnREST(secret, 2*time.Hour)

		r := gin.New()
		a := NewAuthHandler(testAuthSvc)
		g := r.Group("/api")
		g.Use(a.AuthMiddleware())
		g.GET("/webrtc/config", h.GetWebRTCConfig)

		req := httptest.NewRequest("GET", "/api/webrtc/config", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("GetWebRTCConfig() status = %d, want 200", w.Code)
		}
		if cc := w.Header().Get("Cache-Control"); cc != "no-store" {
			t.Fatalf("Cache-Control = %q, want no-store", cc)
		}

		var resp struct {
			IceServers []map[string]interface{} `json:"iceServers"`
			TTL        int64                    `json:"ttl"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to unmarshal response: %v", err)
		}

		if resp.TTL != 7200 {
			t.Fatalf("ttl = %d, want 7200", resp.TTL)
		}
		if len(resp.IceServers) != 2 {
			t.Fatalf("expected STUN + TURN entries, got %d", len(resp.IceServers))
		}

		username, _ := resp.IceServers[1]["username"].(string)
		credential, _ := resp.IceServers[1]["credential"].(string)
		if username == "staticuser" || credential == "staticpass" || credential == secret {
			t.Fatalf("leaked static TURN secret/credentials in response: username=%q", username)
		}
		parts := strings.SplitN(username, ":", 2)
		if len(parts) != 2 || parts[1] != strconv.Itoa(userID) {
			t.Fatalf("unexpected TURN REST username format: %q", username)
		}

		expiry, err := strconv.ParseInt(parts[0], 10, 64)
		if err != nil || expiry <= time.Now().Unix() {
			t.Fatalf("expected future expiry timestamp in username %q", username)
		}

		authHandler := turn.LongTermTURNRESTAuthHandler(secret, nil)
		key, ok := authHandler(username, "payambar.local", &net.UDPAddr{IP: net.ParseIP("198.51.100.2"), Port: 12345})
		if !ok {
			t.Fatalf("generated TURN REST username %q failed auth handler", username)
		}
		wantKey := turn.GenerateAuthKey(username, "payambar.local", credential)
		if string(key) != string(wantKey) {
			t.Fatalf("generated TURN REST credential did not match auth handler key")
		}
	})

	t.Run("rejects request without user_id context", func(t *testing.T) {
		h := NewMessageHandler(testDB, nil, testUploadDir, 10_485_760, "stun:stun.example.com:19302", "", "", "", nil)
		r := gin.New()
		r.GET("/api/webrtc/config", h.GetWebRTCConfig)

		req := httptest.NewRequest("GET", "/api/webrtc/config", nil)
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusUnauthorized {
			t.Fatalf("GetWebRTCConfig() without user_id status = %d, want 401", w.Code)
		}
	})
}

// TestConversationIDMatching specifically tests that user IDs don't get confused
// (e.g., user 1 should not match conversations for user 11, 12, etc.)
func TestConversationIDMatching(t *testing.T) {
	clearTestData()

	// Create users with IDs that could cause LIKE pattern issues
	user1ID, _ := testAuthSvc.Register("user_one", "password123")
	user11ID, _ := testAuthSvc.Register("user_eleven", "password123")
	user12ID, _ := testAuthSvc.Register("user_twelve", "password123")

	// Create a conversation between user11 and user12 (not involving user1)
	insertDirectConversation(t, user11ID, user12ID)

	// User1 should see ZERO conversations
	token1, _ := testAuthSvc.GenerateToken(user1ID, "user_one")

	req := httptest.NewRequest("GET", "/api/conversations", nil)
	req.Header.Set("Authorization", "Bearer "+token1)
	w := httptest.NewRecorder()

	testRouter.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Errorf("GetConversations() status = %d, want 200", w.Code)
	}

	var resp map[string]interface{}
	json.Unmarshal(w.Body.Bytes(), &resp)

	conversations, _ := resp["conversations"].([]interface{})
	if len(conversations) != 0 {
		t.Errorf("User1 (ID=%d) should see 0 conversations, but got %d (likely matched user %d or %d by mistake)",
			user1ID, len(conversations), user11ID, user12ID)
	}
}

func TestDeleteConversationCleansUpData(t *testing.T) {
	clearTestData()

	user1ID, _ := testAuthSvc.Register("delconv_user1", "password123")
	user2ID, _ := testAuthSvc.Register("delconv_user2", "password123")
	token1, _ := testAuthSvc.GenerateToken(user1ID, "delconv_user1")

	convID := insertDirectConversation(t, user1ID, user2ID)

	messageResult, err := testDB.Exec(`
		INSERT INTO messages (sender_id, receiver_id, content, status)
		VALUES (?, ?, ?, 'sent')
	`, user1ID, user2ID, "conversation delete test")
	if err != nil {
		t.Fatalf("Failed to insert message: %v", err)
	}
	messageID, _ := messageResult.LastInsertId()

	filePath := filepath.Join(testUploadDir, "delete-conversation.txt")
	if err := os.WriteFile(filePath, []byte("test"), 0o644); err != nil {
		t.Fatalf("Failed to create file fixture: %v", err)
	}
	_, err = testDB.Exec(`
		INSERT INTO files (message_id, file_name, file_path, file_size, content_type)
		VALUES (?, ?, ?, ?, ?)
	`, messageID, "delete-conversation.txt", filePath, 4, "text/plain")
	if err != nil {
		t.Fatalf("Failed to insert file record: %v", err)
	}

	req := httptest.NewRequest("DELETE", "/api/conversations/"+strconv.FormatInt(convID, 10), nil)
	req.Header.Set("Authorization", "Bearer "+token1)
	w := httptest.NewRecorder()

	testRouter.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("DeleteConversation() status = %d, want 200", w.Code)
	}

	var count int
	if err := testDB.QueryRow("SELECT COUNT(*) FROM conversations WHERE id = ?", convID).Scan(&count); err != nil {
		t.Fatalf("Failed to check conversations: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected conversation to be deleted, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM conversation_participants WHERE conversation_id = ?", convID).Scan(&count); err != nil {
		t.Fatalf("Failed to check conversation_participants: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected conversation participants to be deleted, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM messages WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)", user1ID, user2ID, user2ID, user1ID).Scan(&count); err != nil {
		t.Fatalf("Failed to check messages: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected related messages to be deleted, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM files").Scan(&count); err != nil {
		t.Fatalf("Failed to check files: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected related files to be deleted, got count=%d", count)
	}

	if _, err := os.Stat(filePath); !os.IsNotExist(err) {
		t.Fatalf("Expected uploaded file to be removed, err=%v", err)
	}
}

func TestDeleteAccountConversationMembershipCleanup(t *testing.T) {
	clearTestData()

	user1ID, _ := testAuthSvc.Register("delacct_user1", "password123")
	user2ID, _ := testAuthSvc.Register("delacct_user2", "password123")
	token1, _ := testAuthSvc.GenerateToken(user1ID, "delacct_user1")

	convID := insertDirectConversation(t, user1ID, user2ID)

	orphanResult, err := testDB.Exec("INSERT INTO conversations DEFAULT VALUES")
	if err != nil {
		t.Fatalf("Failed to create orphan candidate conversation: %v", err)
	}
	orphanConvID, _ := orphanResult.LastInsertId()
	if _, err := testDB.Exec(
		"INSERT INTO conversation_participants (conversation_id, user_id) VALUES (?, ?)",
		orphanConvID, user1ID,
	); err != nil {
		t.Fatalf("Failed to attach orphan candidate participant: %v", err)
	}

	avatarFile := filepath.Join(testUploadDir, "delacct-avatar.png")
	if err := os.WriteFile(avatarFile, []byte("avatar"), 0o644); err != nil {
		t.Fatalf("Failed to create avatar fixture: %v", err)
	}
	if _, err := testDB.Exec("UPDATE users SET avatar_url = ? WHERE id = ?", "/api/files/delacct-avatar.png", user1ID); err != nil {
		t.Fatalf("Failed to set avatar url: %v", err)
	}

	messageResult, err := testDB.Exec(`
		INSERT INTO messages (sender_id, receiver_id, content, status)
		VALUES (?, ?, ?, 'sent')
	`, user1ID, user2ID, "delete account test")
	if err != nil {
		t.Fatalf("Failed to insert message: %v", err)
	}
	messageID, _ := messageResult.LastInsertId()

	filePath := filepath.Join(testUploadDir, "delete-account.txt")
	if err := os.WriteFile(filePath, []byte("test"), 0o644); err != nil {
		t.Fatalf("Failed to create upload fixture: %v", err)
	}
	if _, err := testDB.Exec(`
		INSERT INTO files (message_id, file_name, file_path, file_size, content_type)
		VALUES (?, ?, ?, ?, ?)
	`, messageID, "delete-account.txt", filePath, 4, "text/plain"); err != nil {
		t.Fatalf("Failed to insert file record: %v", err)
	}

	req := httptest.NewRequest("DELETE", "/api/profile", nil)
	req.Header.Set("Authorization", "Bearer "+token1)
	w := httptest.NewRecorder()

	testRouter.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("DeleteAccount() status = %d, want 200", w.Code)
	}

	var count int
	if err := testDB.QueryRow("SELECT COUNT(*) FROM users WHERE id = ?", user1ID).Scan(&count); err != nil {
		t.Fatalf("Failed to check user delete: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected user to be deleted, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM conversation_participants WHERE user_id = ?", user1ID).Scan(&count); err != nil {
		t.Fatalf("Failed to check membership cleanup: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected user memberships to be deleted, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM conversations WHERE id = ?", orphanConvID).Scan(&count); err != nil {
		t.Fatalf("Failed to check orphan conversation cleanup: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected orphan conversation to be deleted, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM conversations WHERE id = ?", convID).Scan(&count); err != nil {
		t.Fatalf("Failed to check retained conversation: %v", err)
	}
	if count != 1 {
		t.Fatalf("Expected non-orphan conversation to remain, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM conversation_participants WHERE conversation_id = ? AND user_id = ?", convID, user2ID).Scan(&count); err != nil {
		t.Fatalf("Failed to check remaining participant: %v", err)
	}
	if count != 1 {
		t.Fatalf("Expected participant user2 to remain, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM messages WHERE sender_id = ? OR receiver_id = ?", user1ID, user1ID).Scan(&count); err != nil {
		t.Fatalf("Failed to check messages cleanup: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected user messages to be deleted, got count=%d", count)
	}

	if err := testDB.QueryRow("SELECT COUNT(*) FROM files").Scan(&count); err != nil {
		t.Fatalf("Failed to check files cleanup: %v", err)
	}
	if count != 0 {
		t.Fatalf("Expected user files to be deleted, got count=%d", count)
	}

	if _, err := os.Stat(filePath); !os.IsNotExist(err) {
		t.Fatalf("Expected uploaded file to be removed, err=%v", err)
	}
	if _, err := os.Stat(avatarFile); !os.IsNotExist(err) {
		t.Fatalf("Expected avatar file to be removed, err=%v", err)
	}
}

func makeTestECDHPublicKey(seed byte) string {
	x := bytes.Repeat([]byte{seed}, 32)
	y := bytes.Repeat([]byte{seed + 1}, 32)
	jwk, _ := json.Marshal(map[string]string{
		"kty": "EC",
		"crv": "P-256",
		"x":   base64.RawURLEncoding.EncodeToString(x),
		"y":   base64.RawURLEncoding.EncodeToString(y),
	})
	return base64.RawURLEncoding.EncodeToString(jwk)
}

func TestDeviceKeysAPI(t *testing.T) {
	clearTestData()

	result, err := testDB.Exec(`INSERT INTO users (username, password_hash) VALUES (?, ?), (?, ?)`, "keysuser1", "hash", "keysuser2", "hash")
	if err != nil {
		t.Fatalf("failed to insert users: %v", err)
	}
	lastID, _ := result.LastInsertId()
	user2ID := int(lastID)
	user1ID := user2ID - 1
	token1, _ := testAuthSvc.GenerateToken(user1ID, "keysuser1")

	pub1 := makeTestECDHPublicKey(1)
	pub2 := makeTestECDHPublicKey(9)
	encPK := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32))
	encIV := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{3}, 12))
	kdfSalt := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{4}, 16))

	body := map[string]interface{}{
		"device_id":          "web-device-1",
		"algorithm":          "ECDH-P256",
		"public_key":         pub1,
		"key_id":             "k-2026-01",
		"enc_private_key":    encPK,
		"enc_private_key_iv": encIV,
		"kdf_salt":           kdfSalt,
		"kdf_iterations":     150000,
		"kdf_alg":            "PBKDF2-SHA256",
		"key_wrap_version":   1,
	}
	jsonBody, _ := json.Marshal(body)
	req := httptest.NewRequest("POST", "/api/keys/devices", bytes.NewBuffer(jsonBody))
	req.Header.Set("Authorization", "Bearer "+token1)
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	testRouter.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("upsert device key status = %d, want 200 (%s)", w.Code, w.Body.String())
	}

	var count int
	if err := testDB.QueryRow("SELECT COUNT(*) FROM user_device_keys WHERE user_id = ?", user1ID).Scan(&count); err != nil {
		t.Fatalf("query device key count failed: %v", err)
	}
	if count != 1 {
		t.Fatalf("expected 1 device key row, got %d", count)
	}

	req = httptest.NewRequest("GET", "/api/keys/users/"+strconv.Itoa(user1ID)+"/devices", nil)
	req.Header.Set("Authorization", "Bearer "+token1)
	w = httptest.NewRecorder()
	testRouter.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("get user device keys status = %d, want 200", w.Code)
	}

	var resp map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to parse response: %v", err)
	}
	devices, ok := resp["devices"].([]interface{})
	if !ok {
		t.Fatalf("expected devices array in response")
	}
	if len(devices) != 1 {
		t.Fatalf("expected 1 device key returned, got %d", len(devices))
	}
	deviceMap, _ := devices[0].(map[string]interface{})
	if _, exists := deviceMap["enc_private_key"]; exists {
		t.Fatalf("public device listing should not include enc_private_key")
	}

	req = httptest.NewRequest("GET", "/api/keys/users/"+strconv.Itoa(user2ID)+"/devices", nil)
	req.Header.Set("Authorization", "Bearer "+token1)
	w = httptest.NewRecorder()
	testRouter.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("get empty user keys status = %d, want 200", w.Code)
	}

	req = httptest.NewRequest("GET", "/api/keys/devices/self", nil)
	req.Header.Set("Authorization", "Bearer "+token1)
	w = httptest.NewRecorder()
	testRouter.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("get my device keys status = %d, want 200", w.Code)
	}
	var selfResp map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &selfResp); err != nil {
		t.Fatalf("failed to parse self response: %v", err)
	}
	selfDevices, ok := selfResp["devices"].([]interface{})
	if !ok || len(selfDevices) != 1 {
		t.Fatalf("expected 1 device key in self response")
	}
	selfDevice, _ := selfDevices[0].(map[string]interface{})
	if selfDevice["enc_private_key"] != encPK || selfDevice["kdf_alg"] != "PBKDF2-SHA256" {
		t.Fatalf("expected encrypted fields in self response")
	}

	reformattedJwk, _ := json.Marshal(map[string]interface{}{
		"crv":     "P-256",
		"ext":     true,
		"key_ops": []string{},
		"kty":     "EC",
		"x":       base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32)),
		"y":       base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32)),
	})
	reformattedBody, _ := json.Marshal(map[string]interface{}{
		"device_id":  "web-device-1",
		"algorithm":  "ECDH-P256",
		"public_key": base64.RawURLEncoding.EncodeToString(reformattedJwk),
		"key_id":     "k-2026-01",
	})
	req = httptest.NewRequest("POST", "/api/keys/devices", bytes.NewBuffer(reformattedBody))
	req.Header.Set("Authorization", "Bearer "+token1)
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	testRouter.ServeHTTP(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("same coordinates with ext/key_ops status = %d, want 200 (%s)", w.Code, w.Body.String())
	}

	mismatchBody, _ := json.Marshal(map[string]interface{}{
		"device_id":  "web-device-1",
		"algorithm":  "ECDH-P256",
		"public_key": pub2,
		"key_id":     "k-2026-01",
	})
	req = httptest.NewRequest("POST", "/api/keys/devices", bytes.NewBuffer(mismatchBody))
	req.Header.Set("Authorization", "Bearer "+token1)
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	testRouter.ServeHTTP(w, req)
	if w.Code != http.StatusConflict {
		t.Fatalf("mismatched public_key overwrite status = %d, want 409", w.Code)
	}

	badJwk, _ := json.Marshal(map[string]string{
		"kty": "EC",
		"crv": "P-256",
		"x":   base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{1}, 32)),
		"y":   base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{2}, 32)),
		"d":   base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{3}, 32)),
	})
	privateLeakBody, _ := json.Marshal(map[string]interface{}{
		"device_id":  "web-device-2",
		"algorithm":  "ECDH-P256",
		"public_key": base64.RawURLEncoding.EncodeToString(badJwk),
		"key_id":     "k-2026-02",
	})
	req = httptest.NewRequest("POST", "/api/keys/devices", bytes.NewBuffer(privateLeakBody))
	req.Header.Set("Authorization", "Bearer "+token1)
	req.Header.Set("Content-Type", "application/json")
	w = httptest.NewRecorder()
	testRouter.ServeHTTP(w, req)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("private key in public_key status = %d, want 400", w.Code)
	}
}

func TestPushSubscribe(t *testing.T) {
	clearTestData()

	user1ID, _ := testAuthSvc.Register("pushuser1", "password123")
	token1, _ := testAuthSvc.GenerateToken(user1ID, "pushuser1")

	t.Run("subscribe push", func(t *testing.T) {
		body, _ := json.Marshal(map[string]interface{}{
			"endpoint": "https://push.example.com/sub/abc123",
			"keys": map[string]string{
				"p256dh": "test-p256dh-key",
				"auth":   "test-auth-key",
			},
		})
		req := httptest.NewRequest("POST", "/api/push/subscribe", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("SubscribePush() status = %d, want 200, body=%s", w.Code, w.Body.String())
		}

		// Verify DB has the subscription
		var count int
		testDB.QueryRow("SELECT COUNT(*) FROM push_subscriptions WHERE user_id = ?", user1ID).Scan(&count)
		if count != 1 {
			t.Fatalf("Expected 1 push subscription, got %d", count)
		}
	})

	t.Run("subscribe push replaces existing endpoint", func(t *testing.T) {
		body, _ := json.Marshal(map[string]interface{}{
			"endpoint": "https://push.example.com/sub/abc123",
			"keys": map[string]string{
				"p256dh": "updated-p256dh-key",
				"auth":   "updated-auth-key",
			},
		})
		req := httptest.NewRequest("POST", "/api/push/subscribe", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("Re-subscribe status = %d, want 200", w.Code)
		}

		// Should still be 1 subscription (upsert)
		var count int
		testDB.QueryRow("SELECT COUNT(*) FROM push_subscriptions WHERE user_id = ?", user1ID).Scan(&count)
		if count != 1 {
			t.Fatalf("Expected 1 push subscription after re-subscribe, got %d", count)
		}

		// Verify keys were updated
		var p256dh string
		testDB.QueryRow("SELECT p256dh FROM push_subscriptions WHERE user_id = ?", user1ID).Scan(&p256dh)
		if p256dh != "updated-p256dh-key" {
			t.Fatalf("Expected updated p256dh key, got %s", p256dh)
		}
	})

	t.Run("subscribe push unauthenticated", func(t *testing.T) {
		body, _ := json.Marshal(map[string]interface{}{
			"endpoint": "https://push.example.com/sub/xyz",
			"keys": map[string]string{
				"p256dh": "key1",
				"auth":   "key2",
			},
		})
		req := httptest.NewRequest("POST", "/api/push/subscribe", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusUnauthorized {
			t.Fatalf("Unauthenticated subscribe status = %d, want 401", w.Code)
		}
	})

	t.Run("unsubscribe push", func(t *testing.T) {
		body, _ := json.Marshal(map[string]interface{}{
			"endpoint": "https://push.example.com/sub/abc123",
		})
		req := httptest.NewRequest("DELETE", "/api/push/subscribe", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("UnsubscribePush() status = %d, want 200", w.Code)
		}

		// Verify subscription was removed
		var count int
		testDB.QueryRow("SELECT COUNT(*) FROM push_subscriptions WHERE user_id = ? AND revoked_at IS NULL", user1ID).Scan(&count)
		if count != 0 {
			t.Fatalf("Expected 0 active push subscriptions after unsubscribe, got %d", count)
		}
	})
}

func TestGetVAPIDKey(t *testing.T) {
	t.Run("no vapid key configured", func(t *testing.T) {
		req := httptest.NewRequest("GET", "/api/push/vapid-key", nil)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		// Handler has no vapid key (nil pushNotifier), should return 404
		if w.Code != http.StatusNotFound {
			t.Fatalf("GetVAPIDKey() without key status = %d, want 404", w.Code)
		}
	})
}

func createTestJPEGBytes(width, height int) []byte {
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			img.Set(x, y, color.RGBA{R: 50, G: 100, B: 150, A: 255})
		}
	}
	var buf bytes.Buffer
	_ = jpeg.Encode(&buf, img, &jpeg.Options{Quality: 90})
	return buf.Bytes()
}

func TestUploadFile(t *testing.T) {
	clearTestData()

	user1ID, _ := testAuthSvc.Register("uploaduser1", "password123")
	user2ID, _ := testAuthSvc.Register("uploaduser2", "password123")
	token1, _ := testAuthSvc.GenerateToken(user1ID, "uploaduser1")

	t.Run("upload large image compresses and resizes", func(t *testing.T) {
		jpegData := createTestJPEGBytes(2400, 1600)

		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		_ = writer.WriteField("receiver_id", strconv.Itoa(user2ID))
		part, _ := writer.CreateFormFile("file", "photo.jpg")
		_, _ = part.Write(jpegData)
		_ = writer.Close()

		req := httptest.NewRequest("POST", "/api/upload", &body)
		req.Header.Set("Content-Type", writer.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("UploadFile status = %d, want 200, body=%s", w.Code, w.Body.String())
		}

		var resp map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to decode response: %v", err)
		}

		fileURL, ok := resp["file_url"].(string)
		if !ok || fileURL == "" {
			t.Fatalf("expected file_url in response")
		}

		// Find saved file in testUploadDir
		baseName := filepath.Base(fileURL)
		savedPath := filepath.Join(testUploadDir, baseName)
		savedImg, err := imaging.Open(savedPath)
		if err != nil {
			t.Fatalf("failed to open saved compressed image: %v", err)
		}

		bounds := savedImg.Bounds()
		if bounds.Dx() > 1920 || bounds.Dy() > 1920 {
			t.Errorf("expected resized image max dimension <= 1920, got %dx%d", bounds.Dx(), bounds.Dy())
		}
	})

	t.Run("upload non-image file preserved", func(t *testing.T) {
		textContent := []byte("Hello World plain text file")

		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		_ = writer.WriteField("receiver_id", strconv.Itoa(user2ID))
		part, _ := writer.CreateFormFile("file", "notes.txt")
		_, _ = part.Write(textContent)
		_ = writer.Close()

		req := httptest.NewRequest("POST", "/api/upload", &body)
		req.Header.Set("Content-Type", writer.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+token1)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("UploadFile status = %d, want 200, body=%s", w.Code, w.Body.String())
		}

		var resp map[string]interface{}
		_ = json.Unmarshal(w.Body.Bytes(), &resp)
		fileURL := resp["file_url"].(string)
		baseName := filepath.Base(fileURL)
		savedPath := filepath.Join(testUploadDir, baseName)

		savedBytes, err := os.ReadFile(savedPath)
		if err != nil {
			t.Fatalf("failed to read saved text file: %v", err)
		}
		if !bytes.Equal(savedBytes, textContent) {
			t.Errorf("saved text file content mismatch: got %q, want %q", string(savedBytes), string(textContent))
		}
	})
}

func TestUploadAvatar(t *testing.T) {
	clearTestData()

	userID, _ := testAuthSvc.Register("avataruser", "password123")
	token, _ := testAuthSvc.GenerateToken(userID, "avataruser")

	t.Run("upload avatar resizes to 256x256 jpeg", func(t *testing.T) {
		rawImage := createTestJPEGBytes(800, 500)

		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		part, _ := writer.CreateFormFile("avatar", "profile.jpg")
		_, _ = part.Write(rawImage)
		_ = writer.Close()

		req := httptest.NewRequest("POST", "/api/profile/avatar", &body)
		req.Header.Set("Content-Type", writer.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("UploadAvatar status = %d, want 200, body=%s", w.Code, w.Body.String())
		}

		var resp map[string]interface{}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("failed to decode response: %v", err)
		}

		avatarURL, ok := resp["avatar_url"].(string)
		if !ok || avatarURL == "" {
			t.Fatalf("expected avatar_url in response")
		}

		baseName := filepath.Base(avatarURL)
		savedPath := filepath.Join(testUploadDir, baseName)
		savedImg, err := imaging.Open(savedPath)
		if err != nil {
			t.Fatalf("failed to open saved avatar: %v", err)
		}

		bounds := savedImg.Bounds()
		if bounds.Dx() != 256 || bounds.Dy() != 256 {
			t.Errorf("expected avatar dimensions 256x256, got %dx%d", bounds.Dx(), bounds.Dy())
		}

		// Verify database user record has the avatar_url
		var dbAvatar string
		testDB.QueryRow("SELECT avatar_url FROM users WHERE id = ?", userID).Scan(&dbAvatar)
		if dbAvatar != avatarURL {
			t.Errorf("database avatar_url = %s, want %s", dbAvatar, avatarURL)
		}
	})

	t.Run("upload avatar non-image rejected", func(t *testing.T) {
		var body bytes.Buffer
		writer := multipart.NewWriter(&body)
		part, _ := writer.CreateFormFile("avatar", "notes.txt")
		_, _ = part.Write([]byte("not an image"))
		_ = writer.Close()

		req := httptest.NewRequest("POST", "/api/profile/avatar", &body)
		req.Header.Set("Content-Type", writer.FormDataContentType())
		req.Header.Set("Authorization", "Bearer "+token)
		w := httptest.NewRecorder()

		testRouter.ServeHTTP(w, req)

		if w.Code != http.StatusBadRequest {
			t.Fatalf("UploadAvatar non-image status = %d, want 400", w.Code)
		}
	})
}

func TestMessageRepliesAndReactions(t *testing.T) {
	clearTestData()

	user1ID, _ := testAuthSvc.Register("reactuser1", "password123")
	user2ID, _ := testAuthSvc.Register("reactuser2", "password123")
	user3ID, _ := testAuthSvc.Register("reactuser3", "password123")
	token1, _ := testAuthSvc.GenerateToken(user1ID, "reactuser1")
	token2, _ := testAuthSvc.GenerateToken(user2ID, "reactuser2")
	token3, _ := testAuthSvc.GenerateToken(user3ID, "reactuser3")
	insertDirectConversation(t, user1ID, user2ID)

	firstResult, err := testDB.Exec(`
		INSERT INTO messages (sender_id, receiver_id, content, status)
		VALUES (?, ?, 'original', 'sent')
	`, user1ID, user2ID)
	if err != nil {
		t.Fatalf("insert first message: %v", err)
	}
	firstID, _ := firstResult.LastInsertId()

	replyResult, err := testDB.Exec(`
		INSERT INTO messages (sender_id, receiver_id, content, status, reply_to_id)
		VALUES (?, ?, 'reply', 'sent', ?)
	`, user2ID, user1ID, firstID)
	if err != nil {
		t.Fatalf("insert reply message: %v", err)
	}
	replyID, _ := replyResult.LastInsertId()

	doJSON := func(method, path, token string, body interface{}) *httptest.ResponseRecorder {
		var reader *bytes.Reader
		if body != nil {
			b, _ := json.Marshal(body)
			reader = bytes.NewReader(b)
		} else {
			reader = bytes.NewReader(nil)
		}
		req := httptest.NewRequest(method, path, reader)
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		testRouter.ServeHTTP(w, req)
		return w
	}

	t.Run("get messages includes reply_to_id", func(t *testing.T) {
		w := doJSON("GET", "/api/messages?user_id="+strconv.Itoa(user2ID), token1, nil)
		if w.Code != http.StatusOK {
			t.Fatalf("GetConversation status = %d, want 200", w.Code)
		}
		var resp struct {
			Messages []struct {
				ID        int  `json:"id"`
				ReplyToID *int `json:"reply_to_id"`
			} `json:"messages"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		found := false
		for _, m := range resp.Messages {
			if int64(m.ID) == replyID {
				found = true
				if m.ReplyToID == nil || int64(*m.ReplyToID) != firstID {
					t.Fatalf("reply_to_id = %v, want %d", m.ReplyToID, firstID)
				}
			}
		}
		if !found {
			t.Fatal("reply message missing from response")
		}
	})

	t.Run("toggle reaction adds and removes", func(t *testing.T) {
		path := "/api/messages/" + strconv.FormatInt(firstID, 10) + "/reactions"
		w := doJSON("POST", path, token2, map[string]string{"emoji": "👍"})
		if w.Code != http.StatusOK {
			t.Fatalf("add reaction status = %d, body=%s", w.Code, w.Body.String())
		}
		var resp struct {
			Reactions []models.MessageReaction `json:"reactions"`
		}
		json.Unmarshal(w.Body.Bytes(), &resp)
		if len(resp.Reactions) != 1 || resp.Reactions[0].Emoji != "👍" || resp.Reactions[0].Count != 1 || !resp.Reactions[0].ReactedByMe {
			t.Fatalf("unexpected reactions after add: %+v", resp.Reactions)
		}

		// Another user adds the same emoji -> count becomes 2.
		w = doJSON("POST", path, token1, map[string]string{"emoji": "👍"})
		if w.Code != http.StatusOK {
			t.Fatalf("second add status = %d", w.Code)
		}
		json.Unmarshal(w.Body.Bytes(), &resp)
		if len(resp.Reactions) != 1 || resp.Reactions[0].Count != 2 || !resp.Reactions[0].ReactedByMe {
			t.Fatalf("unexpected reactions after second add: %+v", resp.Reactions)
		}

		// Toggling again removes the reaction for this user.
		w = doJSON("POST", path, token2, map[string]string{"emoji": "👍"})
		if w.Code != http.StatusOK {
			t.Fatalf("toggle off status = %d", w.Code)
		}
		json.Unmarshal(w.Body.Bytes(), &resp)
		if len(resp.Reactions) != 1 || resp.Reactions[0].Count != 1 || resp.Reactions[0].ReactedByMe {
			t.Fatalf("unexpected reactions after toggle off: %+v", resp.Reactions)
		}
	})

	t.Run("reaction endpoint validates input and membership", func(t *testing.T) {
		path := "/api/messages/" + strconv.FormatInt(firstID, 10) + "/reactions"
		if w := doJSON("POST", path, token1, map[string]string{"emoji": "not-an-emoji"}); w.Code != http.StatusBadRequest {
			t.Errorf("invalid emoji status = %d, want 400", w.Code)
		}
		if w := doJSON("POST", path, token3, map[string]string{"emoji": "👍"}); w.Code != http.StatusForbidden {
			t.Errorf("non-participant status = %d, want 403", w.Code)
		}
		if w := doJSON("POST", "/api/messages/999999/reactions", token1, map[string]string{"emoji": "👍"}); w.Code != http.StatusNotFound {
			t.Errorf("missing message status = %d, want 404", w.Code)
		}
	})

	t.Run("deleting message clears replies and reactions", func(t *testing.T) {
		path := "/api/messages/" + strconv.FormatInt(firstID, 10) + "/reactions"
		doJSON("POST", path, token1, map[string]string{"emoji": "❤️"})

		w := doJSON("DELETE", "/api/messages/"+strconv.FormatInt(firstID, 10), token1, nil)
		if w.Code != http.StatusOK {
			t.Fatalf("delete message status = %d, body=%s", w.Code, w.Body.String())
		}

		var replyTo sql.NullInt64
		if err := testDB.QueryRow("SELECT reply_to_id FROM messages WHERE id = ?", replyID).Scan(&replyTo); err != nil {
			t.Fatalf("query reply: %v", err)
		}
		if replyTo.Valid {
			t.Errorf("reply_to_id = %v, want NULL", replyTo.Int64)
		}
		var reactionCount int
		if err := testDB.QueryRow("SELECT COUNT(*) FROM message_reactions WHERE message_id = ?", firstID).Scan(&reactionCount); err != nil {
			t.Fatalf("count reactions: %v", err)
		}
		if reactionCount != 0 {
			t.Errorf("remaining reactions = %d, want 0", reactionCount)
		}
	})
}
