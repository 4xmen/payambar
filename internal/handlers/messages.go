package handlers

import (
	"context"
	"database/sql"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/4xmen/payambar/internal/imgutil"
	"github.com/4xmen/payambar/internal/models"
	"github.com/gin-gonic/gin"
)

func parseSQLiteTimestamp(value string) (time.Time, bool) {
	if strings.TrimSpace(value) == "" {
		return time.Time{}, false
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02 15:04:05",
		"2006-01-02 15:04:05.999999999",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, value); err == nil {
			return t, true
		}
	}
	return time.Time{}, false
}

// OnlineChecker interface for checking user online status
type OnlineChecker interface {
	IsUserOnline(userID int) bool
}

// MessageBroadcaster interface for broadcasting messages via WebSocket
type MessageBroadcaster interface {
	BroadcastMessage(messageID, senderID, receiverID, replyToID int, content, status, fileName, fileURL, fileType string)
}

// StatusBroadcaster broadcasts message status changes via WebSocket
type StatusBroadcaster interface {
	BroadcastStatusUpdate(messageID, senderID, receiverID int, status string)
}

type BatchStatusBroadcaster interface {
	BroadcastBatchStatusUpdate(messageIDs []int, senderID, receiverID int, status string)
}

// ReactionBroadcaster broadcasts message reaction changes via WebSocket
type ReactionBroadcaster interface {
	BroadcastReactionUpdate(messageID, senderID, receiverID int, reactions []models.MessageReaction)
}

// PushNotifier sends push notifications to offline users
type PushNotifier interface {
	SendNewMessageNotification(receiverID int, senderUsername string)
	VAPIDPublicKey() string
}

type MessageHandler struct {
	db             *sql.DB
	onlineChecker  OnlineChecker
	broadcaster    MessageBroadcaster
	statusBC       StatusBroadcaster
	reactionBC     ReactionBroadcaster
	pushNotifier   PushNotifier
	uploadDir      string
	maxUploadSize  int64
	stunServers    string
	turnServer     string
	turnUsername   string
	turnPassword   string
	vapidPublicKey string
}

func isLocalUploadPath(uploadDir, filePath string) bool {
	if filePath == "" {
		return false
	}
	absUploadDir, err := filepath.Abs(uploadDir)
	if err != nil {
		return false
	}
	absFilePath, err := filepath.Abs(filePath)
	if err != nil {
		return false
	}
	absUploadDir = filepath.Clean(absUploadDir)
	absFilePath = filepath.Clean(absFilePath)
	if absFilePath == absUploadDir {
		return true
	}
	return strings.HasPrefix(absFilePath, absUploadDir+string(os.PathSeparator))
}

func localPathFromAvatarURL(avatarURL, uploadDir string) (string, bool) {
	if !strings.HasPrefix(avatarURL, "/api/files/") {
		return "", false
	}
	fileName := filepath.Base(strings.TrimPrefix(avatarURL, "/api/files/"))
	if fileName == "." || fileName == "/" || fileName == "" {
		return "", false
	}
	return filepath.Join(uploadDir, fileName), true
}

func NewMessageHandler(db *sql.DB, onlineChecker OnlineChecker, uploadDir string, maxUploadSize int64, stunServers, turnServer, turnUsername, turnPassword string, pushNotifier PushNotifier) *MessageHandler {
	var broadcaster MessageBroadcaster
	if b, ok := onlineChecker.(MessageBroadcaster); ok {
		broadcaster = b
	}
	var statusBC StatusBroadcaster
	if b, ok := onlineChecker.(StatusBroadcaster); ok {
		statusBC = b
	}
	var reactionBC ReactionBroadcaster
	if b, ok := onlineChecker.(ReactionBroadcaster); ok {
		reactionBC = b
	}
	var vapidKey string
	if pushNotifier != nil {
		vapidKey = pushNotifier.VAPIDPublicKey()
	}
	return &MessageHandler{
		db:             db,
		onlineChecker:  onlineChecker,
		broadcaster:    broadcaster,
		statusBC:       statusBC,
		reactionBC:     reactionBC,
		pushNotifier:   pushNotifier,
		uploadDir:      uploadDir,
		maxUploadSize:  maxUploadSize,
		stunServers:    stunServers,
		turnServer:     turnServer,
		turnUsername:   turnUsername,
		turnPassword:   turnPassword,
		vapidPublicKey: vapidKey,
	}
}

// ConversationPreview represents a conversation in the list view

type DeviceKeyPayload struct {
	DeviceID        string  `json:"device_id"`
	Algorithm       string  `json:"algorithm"`
	PublicKey       string  `json:"public_key"`
	KeyID           string  `json:"key_id"`
	EncPrivateKey   *string `json:"enc_private_key,omitempty"`
	EncPrivateKeyIV *string `json:"enc_private_key_iv,omitempty"`
	KDFSalt         *string `json:"kdf_salt,omitempty"`
	KDFIterations   *int    `json:"kdf_iterations,omitempty"`
	KDFAlg          *string `json:"kdf_alg,omitempty"`
	KeyWrapVersion  *int    `json:"key_wrap_version,omitempty"`
}

type DeviceKeyResponse = DeviceKeyPayload
type ConversationPreview struct {
	ID                 int             `json:"id"`
	UserID             int             `json:"user_id"`
	Username           string          `json:"username"`
	DisplayName        *string         `json:"display_name,omitempty"`
	AvatarURL          *string         `json:"avatar_url,omitempty"`
	IsOnline           bool            `json:"is_online"`
	LastMessageAt      time.Time       `json:"last_message_at"`
	LastMessagePreview string          `json:"last_message_preview,omitempty"`
	UnreadCount        int             `json:"unread_count"`
	Participants       []int           `json:"participants"`
	LastMessage        *models.Message `json:"last_message,omitempty"`
}

// GetConversation retrieves message history between two users
func (h *MessageHandler) GetConversation(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	otherUserIDStr := c.Query("user_id")
	if otherUserIDStr == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("user_id query parameter required")})
		return
	}

	otherUserID, err := strconv.Atoi(otherUserIDStr)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid user_id")})
		return
	}

	limit := 50
	if parsed, err := strconv.Atoi(c.DefaultQuery("limit", "50")); err == nil && parsed > 0 {
		limit = parsed
	}
	if limit > 100 {
		limit = 100
	}

	offset := 0
	if parsed, err := strconv.Atoi(c.DefaultQuery("offset", "0")); err == nil && parsed >= 0 {
		offset = parsed
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	// Ensure conversation exists to prevent stale UI states
	var convExists bool
	if err := h.db.QueryRowContext(
		ctx,
		`
		SELECT EXISTS(
			SELECT 1
			FROM conversations c
			INNER JOIN conversation_participants cp1
				ON cp1.conversation_id = c.id AND cp1.user_id = ?
			INNER JOIN conversation_participants cp2
				ON cp2.conversation_id = c.id AND cp2.user_id = ?
			WHERE (
				SELECT COUNT(*)
				FROM conversation_participants cp
				WHERE cp.conversation_id = c.id
			) = 2
		)
		`,
		currentUserID, otherUserID,
	).Scan(&convExists); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to check conversation")})
		return
	}
	if !convExists {
		c.JSON(http.StatusNotFound, gin.H{"error": __("conversation not found")})
		return
	}

	// Get messages between the two users with file attachments in single query (fixes N+1)
	rows, err := h.db.QueryContext(ctx, `
		SELECT m.id, m.sender_id, m.receiver_id, m.content, m.encrypted, m.e2ee_v, m.alg, m.sender_device_id, m.key_id, m.iv, m.ciphertext, m.aad,
		       m.status, m.created_at, m.delivered_at, m.read_at, m.reply_to_id, f.file_name, f.file_path, f.content_type
		FROM messages m
		LEFT JOIN files f ON f.message_id = m.id
		WHERE (m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)
		ORDER BY m.created_at DESC, m.id DESC
		LIMIT ? OFFSET ?
	`, currentUserID, otherUserID, otherUserID, currentUserID, limit, offset)

	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch messages")})
		return
	}
	defer rows.Close()

	messages := make([]*models.Message, 0, limit)
	messageIDs := make([]int, 0, limit)
	for rows.Next() {
		msg := &models.Message{}
		var (
			fileName, filePath, fileType                          sql.NullString
			e2eeVersion                                           sql.NullInt64
			encrypted                                             sql.NullInt64
			replyToID                                             sql.NullInt64
			algorithm, senderDeviceID, keyID, iv, ciphertext, aad sql.NullString
		)
		if err := rows.Scan(&msg.ID, &msg.SenderID, &msg.ReceiverID, &msg.Content, &encrypted, &e2eeVersion, &algorithm, &senderDeviceID, &keyID, &iv, &ciphertext, &aad, &msg.Status, &msg.CreatedAt, &msg.DeliveredAt, &msg.ReadAt, &replyToID, &fileName, &filePath, &fileType); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to scan message")})
			return
		}
		msg.Encrypted = encrypted.Valid && encrypted.Int64 != 0
		if e2eeVersion.Valid {
			v := int(e2eeVersion.Int64)
			msg.E2EEVersion = &v
		}
		if algorithm.Valid {
			msg.Algorithm = &algorithm.String
		}
		if senderDeviceID.Valid {
			msg.SenderDeviceID = &senderDeviceID.String
		}
		if keyID.Valid {
			msg.KeyID = &keyID.String
		}
		if iv.Valid {
			msg.IV = &iv.String
		}
		if ciphertext.Valid {
			msg.Ciphertext = &ciphertext.String
		}
		if aad.Valid {
			msg.AAD = &aad.String
		}
		if replyToID.Valid && replyToID.Int64 > 0 {
			v := int(replyToID.Int64)
			msg.ReplyToID = &v
		}
		// Set file attachment if present
		if fileName.Valid {
			msg.FileName = &fileName.String
			fileURL := "/api/files/" + filepath.Base(filePath.String)
			msg.FileURL = &fileURL
			if fileType.Valid {
				msg.FileType = &fileType.String
			}
		}
		messages = append(messages, msg)
		messageIDs = append(messageIDs, msg.ID)
	}
	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to read messages")})
		return
	}

	if len(messageIDs) > 0 {
		reactionsByMessage, err := h.loadReactionsForMessages(ctx, messageIDs, currentUserID)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch messages")})
			return
		}
		for _, msg := range messages {
			if reactions, ok := reactionsByMessage[msg.ID]; ok {
				msg.Reactions = reactions
			}
		}
	}

	// Reverse to get oldest first
	for i := len(messages)/2 - 1; i >= 0; i-- {
		opp := len(messages) - 1 - i
		messages[i], messages[opp] = messages[opp], messages[i]
	}

	c.JSON(http.StatusOK, gin.H{"messages": messages})
}

// GetConversations retrieves all conversations for the current user
func (h *MessageHandler) GetConversations(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	var conversations []*ConversationPreview

	// Optimized approach: Fetch conversations for this user, then batch-load related data
	// Step 1: Get user's direct conversations in one query
	rows, err := h.db.QueryContext(ctx, `
		SELECT c.id, other.user_id
		FROM conversations c
		INNER JOIN conversation_participants me
			ON me.conversation_id = c.id AND me.user_id = ?
		INNER JOIN conversation_participants other
			ON other.conversation_id = c.id AND other.user_id != ?
		WHERE (
			SELECT COUNT(*)
			FROM conversation_participants cp
			WHERE cp.conversation_id = c.id
		) = 2
	`, currentUserID, currentUserID)

	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversations")})
		return
	}
	defer rows.Close()

	type convData struct {
		id           int
		participants []int
		otherUserID  int
	}
	userConvs := make([]convData, 0)
	otherUserIDs := make([]int, 0)
	seenOtherUsers := make(map[int]struct{})

	for rows.Next() {
		var cd convData
		if err := rows.Scan(&cd.id, &cd.otherUserID); err != nil {
			continue
		}
		if cd.otherUserID > 0 {
			cd.participants = []int{currentUserID, cd.otherUserID}
			userConvs = append(userConvs, cd)
			if _, seen := seenOtherUsers[cd.otherUserID]; !seen {
				seenOtherUsers[cd.otherUserID] = struct{}{}
				otherUserIDs = append(otherUserIDs, cd.otherUserID)
			}
		}
	}
	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversations")})
		return
	}

	if len(userConvs) == 0 {
		c.JSON(http.StatusOK, gin.H{"conversations": []*ConversationPreview{}})
		return
	}

	// Step 2: Batch fetch user info for all other users
	userInfoMap := make(map[int]struct {
		username    string
		displayName sql.NullString
		avatarURL   sql.NullString
	})

	// Build placeholders for IN clause
	placeholders := strings.Repeat("?,", len(otherUserIDs))
	placeholders = placeholders[:len(placeholders)-1]

	args := make([]interface{}, len(otherUserIDs))
	for i, id := range otherUserIDs {
		args[i] = id
	}

	userRows, err := h.db.QueryContext(
		ctx,
		`SELECT id, username, display_name, avatar_url FROM users WHERE id IN (`+placeholders+`)`,
		args...,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversations")})
		return
	}
	defer userRows.Close()
	for userRows.Next() {
		var id int
		var info struct {
			username    string
			displayName sql.NullString
			avatarURL   sql.NullString
		}
		if err := userRows.Scan(&id, &info.username, &info.displayName, &info.avatarURL); err == nil {
			userInfoMap[id] = info
		}
	}
	if err := userRows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversations")})
		return
	}

	// Step 3: Batch load unread counts for all conversations
	unreadCountMap := make(map[int]int, len(otherUserIDs))
	unreadArgs := append([]interface{}{currentUserID}, args...)
	unreadRows, err := h.db.QueryContext(
		ctx,
		`SELECT sender_id, COUNT(*) FROM messages WHERE receiver_id = ? AND read_at IS NULL AND sender_id IN (`+placeholders+`) GROUP BY sender_id`,
		unreadArgs...,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversations")})
		return
	}
	defer unreadRows.Close()
	for unreadRows.Next() {
		var sID, cnt int
		if err := unreadRows.Scan(&sID, &cnt); err == nil {
			unreadCountMap[sID] = cnt
		}
	}
	if err := unreadRows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversations")})
		return
	}

	// Step 4: Batch load latest message per conversation using SQLite window function
	lastMsgMap := make(map[int]*models.Message, len(otherUserIDs))
	lastMsgQuery := `
		WITH ranked_messages AS (
			SELECT m.id, m.sender_id, m.receiver_id, m.content, m.encrypted, m.e2ee_v, m.alg, m.sender_device_id, m.key_id, m.iv, m.ciphertext, m.aad,
			       m.status, m.created_at, m.delivered_at, m.read_at, f.file_name, f.file_path, f.content_type,
			       CASE WHEN m.sender_id = ? THEN m.receiver_id ELSE m.sender_id END AS peer_user_id,
			       ROW_NUMBER() OVER (
			           PARTITION BY CASE WHEN m.sender_id = ? THEN m.receiver_id ELSE m.sender_id END
			           ORDER BY m.created_at DESC, m.id DESC
			       ) AS rn
			FROM messages m
			LEFT JOIN files f ON f.message_id = m.id
			WHERE (m.sender_id = ? AND m.receiver_id IN (` + placeholders + `))
			   OR (m.receiver_id = ? AND m.sender_id IN (` + placeholders + `))
		)
		SELECT id, sender_id, receiver_id, content, encrypted, e2ee_v, alg, sender_device_id, key_id, iv, ciphertext, aad,
		       status, created_at, delivered_at, read_at, file_name, file_path, content_type, peer_user_id
		FROM ranked_messages
		WHERE rn = 1
	`
	lastMsgArgs := make([]interface{}, 0, 4+2*len(otherUserIDs))
	lastMsgArgs = append(lastMsgArgs, currentUserID, currentUserID, currentUserID)
	lastMsgArgs = append(lastMsgArgs, args...)
	lastMsgArgs = append(lastMsgArgs, currentUserID)
	lastMsgArgs = append(lastMsgArgs, args...)

	msgRows, err := h.db.QueryContext(ctx, lastMsgQuery, lastMsgArgs...)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversations")})
		return
	}
	defer msgRows.Close()
	for msgRows.Next() {
			var (
				msgID, msgSenderID, msgReceiverID                     sql.NullInt64
				msgContent, msgStatus, msgCreatedAt                   sql.NullString
				msgDeliveredAt, msgReadAt                             sql.NullString
				fileName, filePath, fileType                          sql.NullString
				e2eeVersion, encrypted                                sql.NullInt64
				algorithm, senderDeviceID, keyID, iv, ciphertext, aad sql.NullString
				peerUserID                                            int
			)
			if err := msgRows.Scan(
				&msgID, &msgSenderID, &msgReceiverID, &msgContent, &encrypted, &e2eeVersion, &algorithm, &senderDeviceID, &keyID, &iv, &ciphertext, &aad,
				&msgStatus, &msgCreatedAt, &msgDeliveredAt, &msgReadAt, &fileName, &filePath, &fileType, &peerUserID,
			); err == nil && msgID.Valid {
				lastMsg := &models.Message{
					ID:         int(msgID.Int64),
					SenderID:   int(msgSenderID.Int64),
					ReceiverID: int(msgReceiverID.Int64),
					Content:    msgContent.String,
					Encrypted:  encrypted.Valid && encrypted.Int64 != 0,
					Status:     msgStatus.String,
				}
				if e2eeVersion.Valid {
					v := int(e2eeVersion.Int64)
					lastMsg.E2EEVersion = &v
				}
				if algorithm.Valid {
					lastMsg.Algorithm = &algorithm.String
				}
				if senderDeviceID.Valid {
					lastMsg.SenderDeviceID = &senderDeviceID.String
				}
				if keyID.Valid {
					lastMsg.KeyID = &keyID.String
				}
				if iv.Valid {
					lastMsg.IV = &iv.String
				}
				if ciphertext.Valid {
					lastMsg.Ciphertext = &ciphertext.String
				}
				if aad.Valid {
					lastMsg.AAD = &aad.String
				}
				if msgCreatedAt.Valid {
					if parsed, ok := parseSQLiteTimestamp(msgCreatedAt.String); ok {
						lastMsg.CreatedAt = parsed
					}
				}
				if msgDeliveredAt.Valid {
					if parsed, ok := parseSQLiteTimestamp(msgDeliveredAt.String); ok {
						lastMsg.DeliveredAt = &parsed
					}
				}
				if msgReadAt.Valid {
					if parsed, ok := parseSQLiteTimestamp(msgReadAt.String); ok {
						lastMsg.ReadAt = &parsed
					}
				}
				if fileName.Valid {
					lastMsg.FileName = &fileName.String
					fileURL := "/api/files/" + filepath.Base(filePath.String)
					lastMsg.FileURL = &fileURL
					if fileType.Valid {
						lastMsg.FileType = &fileType.String
					}
				}
				lastMsgMap[peerUserID] = lastMsg
			}
		}
	if err := msgRows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversations")})
		return
	}

	// Step 5: Assemble conversation previews
	conversations = make([]*ConversationPreview, 0, len(userConvs))
	for _, cd := range userConvs {
		userInfo, ok := userInfoMap[cd.otherUserID]
		if !ok {
			continue
		}

		lastMsg := lastMsgMap[cd.otherUserID]
		unreadCount := unreadCountMap[cd.otherUserID]

		conv := &ConversationPreview{
			ID:           cd.id,
			UserID:       cd.otherUserID,
			Username:     userInfo.username,
			IsOnline:     h.onlineChecker != nil && h.onlineChecker.IsUserOnline(cd.otherUserID),
			UnreadCount:  unreadCount,
			Participants: cd.participants,
			LastMessage:  lastMsg,
		}

		if userInfo.displayName.Valid {
			conv.DisplayName = &userInfo.displayName.String
		}
		if userInfo.avatarURL.Valid {
			conv.AvatarURL = &userInfo.avatarURL.String
		}
		if lastMsg != nil {
			conv.LastMessageAt = lastMsg.CreatedAt
			if lastMsg.FileName != nil && strings.TrimSpace(*lastMsg.FileName) != "" {
				conv.LastMessagePreview = *lastMsg.FileName
			} else if lastMsg.Encrypted {
				conv.LastMessagePreview = __("encrypted message")
			} else {
				conv.LastMessagePreview = strings.TrimSpace(lastMsg.Content)
			}
		}

		conversations = append(conversations, conv)
	}

	// Sort by last_message_at descending
	slices.SortFunc(conversations, func(a, b *ConversationPreview) int {
		if b.LastMessageAt.After(a.LastMessageAt) {
			return 1
		}
		if a.LastMessageAt.After(b.LastMessageAt) {
			return -1
		}
		return 0
	})

	c.JSON(http.StatusOK, gin.H{"conversations": conversations})
}

func (h *MessageHandler) messageBelongsToReceiver(ctx context.Context, messageID, receiverID int) (bool, error) {
	var exists bool
	err := h.db.QueryRowContext(ctx,
		"SELECT EXISTS(SELECT 1 FROM messages WHERE id = ? AND receiver_id = ?)",
		messageID, receiverID,
	).Scan(&exists)
	return exists, err
}

var allowedReactionEmojis = map[string]struct{}{
	"👍":  {},
	"❤️": {},
	"❤":  {},
	"😂":  {},
	"😮":  {},
	"😢":  {},
	"🙏":  {},
	"🔥":  {},
}

func isValidReactionEmoji(emoji string) bool {
	_, ok := allowedReactionEmojis[emoji]
	return ok
}

// loadReactionsForMessages returns aggregated reaction counts for the given
// messages, with ReactedByMe resolved for currentUserID.
func (h *MessageHandler) loadReactionsForMessages(
	ctx context.Context,
	messageIDs []int,
	currentUserID int,
) (map[int][]models.MessageReaction, error) {
	result := make(map[int][]models.MessageReaction, len(messageIDs))
	if len(messageIDs) == 0 {
		return result, nil
	}

	placeholders := make([]string, len(messageIDs))
	args := make([]interface{}, 0, len(messageIDs)+1)
	args = append(args, currentUserID)
	for i, id := range messageIDs {
		placeholders[i] = "?"
		args = append(args, id)
	}

	rows, err := h.db.QueryContext(ctx, `
		SELECT message_id, emoji, COUNT(*), MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END)
		FROM message_reactions
		WHERE message_id IN (`+strings.Join(placeholders, ",")+`)
		GROUP BY message_id, emoji
		ORDER BY MIN(created_at) ASC, emoji ASC
	`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var (
			messageID int
			emoji     string
			count     int
			reacted   int
		)
		if err := rows.Scan(&messageID, &emoji, &count, &reacted); err != nil {
			return nil, err
		}
		result[messageID] = append(result[messageID], models.MessageReaction{
			Emoji:       emoji,
			Count:       count,
			ReactedByMe: reacted != 0,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

// validReplyToID returns replyToID when it references a message in the same
// direct conversation, otherwise nil.
func (h *MessageHandler) validReplyToID(ctx context.Context, replyToID, senderID, receiverID int) *int {
	if replyToID <= 0 {
		return nil
	}
	var exists bool
	err := h.db.QueryRowContext(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM messages
			WHERE id = ? AND (
				(sender_id = ? AND receiver_id = ?) OR
				(sender_id = ? AND receiver_id = ?)
			)
		)
	`, replyToID, senderID, receiverID, receiverID, senderID).Scan(&exists)
	if err != nil || !exists {
		return nil
	}
	return &replyToID
}

// ToggleReaction adds or removes the current user's emoji reaction on a message.
func (h *MessageHandler) ToggleReaction(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	messageID, err := strconv.Atoi(c.Param("id"))
	if err != nil || messageID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid message id")})
		return
	}

	var req struct {
		Emoji string `json:"emoji"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid request")})
		return
	}
	emoji := strings.TrimSpace(req.Emoji)
	if !isValidReactionEmoji(emoji) {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid reaction")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	var senderID, receiverID int
	err = h.db.QueryRowContext(ctx, "SELECT sender_id, receiver_id FROM messages WHERE id = ?", messageID).Scan(&senderID, &receiverID)
	if errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusNotFound, gin.H{"error": __("message not found")})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch message")})
		return
	}
	if currentUserID != senderID && currentUserID != receiverID {
		c.JSON(http.StatusForbidden, gin.H{"error": __("forbidden")})
		return
	}

	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update reaction")})
		return
	}
	defer tx.Rollback()

	// Insert first; if it already exists, the toggle removes it.
	result, err := tx.ExecContext(ctx, `
		INSERT OR IGNORE INTO message_reactions (message_id, user_id, emoji, created_at)
		VALUES (?, ?, ?, CURRENT_TIMESTAMP)
	`, messageID, currentUserID, emoji)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update reaction")})
		return
	}
	affected, err := result.RowsAffected()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update reaction")})
		return
	}
	if affected == 0 {
		if _, err := tx.ExecContext(ctx, `
			DELETE FROM message_reactions
			WHERE message_id = ? AND user_id = ? AND emoji = ?
		`, messageID, currentUserID, emoji); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update reaction")})
			return
		}
	}

	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update reaction")})
		return
	}

	reactionsByMessage, err := h.loadReactionsForMessages(ctx, []int{messageID}, currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update reaction")})
		return
	}
	reactions := reactionsByMessage[messageID]
	if reactions == nil {
		reactions = []models.MessageReaction{}
	}

	if h.reactionBC != nil {
		h.reactionBC.BroadcastReactionUpdate(messageID, senderID, receiverID, reactions)
	}

	c.JSON(http.StatusOK, gin.H{
		"message_id": messageID,
		"reactions":  reactions,
	})
}

// MarkAsDelivered marks a message as delivered
func (h *MessageHandler) MarkAsDelivered(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	messageIDStr := c.Param("id")
	messageID, err := strconv.Atoi(messageIDStr)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid message id")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	// Update atomically only when the message belongs to the current user as receiver.
	var senderID int
	err = h.db.QueryRowContext(ctx, `
		UPDATE messages 
		SET status = 'delivered', delivered_at = CURRENT_TIMESTAMP
		WHERE id = ? AND receiver_id = ? AND status = 'sent'
		RETURNING sender_id
	`, messageID, currentUserID).Scan(&senderID)

	if errors.Is(err, sql.ErrNoRows) {
		belongs, checkErr := h.messageBelongsToReceiver(ctx, messageID, currentUserID)
		if checkErr != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update message")})
			return
		}
		if !belongs {
			c.JSON(http.StatusForbidden, gin.H{"error": __("cannot mark this message")})
			return
		}
		// Already delivered (or no longer in 'sent' state); treat as idempotent.
		c.JSON(http.StatusOK, gin.H{"status": "delivered"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update message")})
		return
	}

	if h.statusBC != nil {
		h.statusBC.BroadcastStatusUpdate(messageID, senderID, currentUserID, "delivered")
	}

	c.JSON(http.StatusOK, gin.H{"status": "delivered"})
}

// MarkAsRead marks a message as read
func (h *MessageHandler) MarkAsRead(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	messageIDStr := c.Param("id")
	messageID, err := strconv.Atoi(messageIDStr)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid message id")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	// Update atomically only when the message belongs to the current user as receiver.
	var senderID int
	err = h.db.QueryRowContext(ctx, `
		UPDATE messages 
		SET status = 'read', read_at = CURRENT_TIMESTAMP,
		    delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP)
		WHERE id = ? AND receiver_id = ? AND status != 'read'
		RETURNING sender_id
	`, messageID, currentUserID).Scan(&senderID)

	if errors.Is(err, sql.ErrNoRows) {
		belongs, checkErr := h.messageBelongsToReceiver(ctx, messageID, currentUserID)
		if checkErr != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update message")})
			return
		}
		if !belongs {
			c.JSON(http.StatusForbidden, gin.H{"error": __("cannot mark this message")})
			return
		}
		// Already read; treat as idempotent.
		c.JSON(http.StatusOK, gin.H{"status": "read"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update message")})
		return
	}

	if h.statusBC != nil {
		h.statusBC.BroadcastStatusUpdate(messageID, senderID, currentUserID, "read")
	}

	c.JSON(http.StatusOK, gin.H{"status": "read"})
}

// MarkConversationAsRead marks every unread message from the given user as read
func (h *MessageHandler) MarkConversationAsRead(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	peerID, err := strconv.Atoi(c.Param("id"))
	if err != nil || peerID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid user id")})
		return
	}

	currentUserID := userID.(int)
	rows, err := h.db.QueryContext(c.Request.Context(), `
		UPDATE messages
		SET status = 'read', read_at = CURRENT_TIMESTAMP,
		    delivered_at = COALESCE(delivered_at, CURRENT_TIMESTAMP)
		WHERE sender_id = ? AND receiver_id = ? AND (read_at IS NULL OR status != 'read')
		RETURNING id
	`, peerID, currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update message")})
		return
	}
	defer rows.Close()

	ids := make([]int, 0, 16)
	for rows.Next() {
		var id int
		if err := rows.Scan(&id); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update message")})
			return
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update message")})
		return
	}
	rows.Close()

	if h.statusBC != nil && len(ids) > 0 {
		if batchBC, ok := h.statusBC.(BatchStatusBroadcaster); ok {
			batchBC.BroadcastBatchStatusUpdate(ids, peerID, currentUserID, "read")
		} else {
			for _, id := range ids {
				h.statusBC.BroadcastStatusUpdate(id, peerID, currentUserID, "read")
			}
		}
	}

	c.JSON(http.StatusOK, gin.H{"status": "read", "count": len(ids)})
}

// DeleteMessage deletes a message (only sender can delete)
func (h *MessageHandler) DeleteMessage(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	messageIDStr := c.Param("id")
	messageID, err := strconv.Atoi(messageIDStr)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid message id")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to start transaction")})
		return
	}
	defer tx.Rollback()

	// Verify message belongs to current user as sender
	var senderID int
	err = tx.QueryRowContext(ctx, "SELECT sender_id FROM messages WHERE id = ?", messageID).Scan(&senderID)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, gin.H{"error": __("message not found")})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch message")})
		return
	}

	if senderID != currentUserID {
		c.JSON(http.StatusForbidden, gin.H{"error": __("can only delete own messages")})
		return
	}

	// Remove reactions and detach replies pointing at this message.
	if _, err := tx.ExecContext(ctx, "DELETE FROM message_reactions WHERE message_id = ?", messageID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete message")})
		return
	}
	if _, err := tx.ExecContext(ctx, "UPDATE messages SET reply_to_id = NULL WHERE reply_to_id = ?", messageID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete message")})
		return
	}

	// Delete associated file if exists
	var filePath sql.NullString
	_ = tx.QueryRowContext(ctx, "SELECT file_path FROM files WHERE message_id = ?", messageID).Scan(&filePath)
	if filePath.Valid && filePath.String != "" {
		_, _ = tx.ExecContext(ctx, "DELETE FROM files WHERE message_id = ?", messageID)
	}

	// Delete the message
	_, err = tx.ExecContext(ctx, "DELETE FROM messages WHERE id = ? AND sender_id = ?", messageID, currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete message")})
		return
	}

	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete message")})
		return
	}

	if filePath.Valid && filePath.String != "" && isLocalUploadPath(h.uploadDir, filePath.String) {
		_ = os.Remove(filePath.String)
	}

	c.JSON(http.StatusOK, gin.H{"status": "deleted"})
}

// GetUserProfile retrieves public user profile
func (h *MessageHandler) GetUserProfile(c *gin.Context) {
	username := c.Param("username")
	username = strings.TrimSpace(username)

	if username == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("username required")})
		return
	}

	ctx := c.Request.Context()
	var user models.User
	err := h.db.QueryRowContext(ctx, `
		SELECT id, username, display_name, avatar_url, created_at FROM users WHERE username = ?
	`, username).Scan(&user.ID, &user.Username, &user.DisplayName, &user.AvatarURL, &user.CreatedAt)

	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, gin.H{"error": __("user not found")})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch user")})
		return
	}

	// Return user with online status
	isOnline := h.onlineChecker != nil && h.onlineChecker.IsUserOnline(user.ID)
	c.JSON(http.StatusOK, gin.H{
		"id":           user.ID,
		"username":     user.Username,
		"display_name": user.DisplayName,
		"avatar_url":   user.AvatarURL,
		"is_online":    isOnline,
		"created_at":   user.CreatedAt,
	})
}

// GetUsers retrieves a list of all users except current user, optionally filtered by search query
func (h *MessageHandler) GetUsers(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	searchQuery := strings.TrimSpace(c.Query("q"))
	ctx := c.Request.Context()

	var rows *sql.Rows
	var err error

	if searchQuery != "" {
		escaped := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(searchQuery)
		pattern := "%" + escaped + "%"
		rows, err = h.db.QueryContext(ctx, `
			SELECT id, username, display_name, avatar_url, created_at FROM users 
			WHERE id != ? AND (username LIKE ? ESCAPE '\' OR display_name LIKE ? ESCAPE '\')
			ORDER BY username LIMIT 20
		`, userID, pattern, pattern)
	} else {
		rows, err = h.db.QueryContext(ctx, `
			SELECT id, username, display_name, avatar_url, created_at FROM users WHERE id != ? ORDER BY username LIMIT 20
		`, userID)
	}

	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch users")})
		return
	}
	defer rows.Close()

	type UserWithOnline struct {
		ID          int     `json:"id"`
		Username    string  `json:"username"`
		DisplayName *string `json:"display_name,omitempty"`
		AvatarURL   *string `json:"avatar_url,omitempty"`
		IsOnline    bool    `json:"is_online"`
	}

	users := make([]UserWithOnline, 0, 20)
	for rows.Next() {
		var user models.User
		if err := rows.Scan(&user.ID, &user.Username, &user.DisplayName, &user.AvatarURL, &user.CreatedAt); err != nil {
			continue
		}
		u := UserWithOnline{
			ID:          user.ID,
			Username:    user.Username,
			DisplayName: user.DisplayName,
			AvatarURL:   user.AvatarURL,
			IsOnline:    h.onlineChecker != nil && h.onlineChecker.IsUserOnline(user.ID),
		}
		users = append(users, u)
	}

	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to read users")})
		return
	}

	c.JSON(http.StatusOK, users)
}

// CreateConversation creates a new conversation between two users
func (h *MessageHandler) CreateConversation(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	var req struct {
		ParticipantID int `json:"participant_id" binding:"required"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid request")})
		return
	}

	if req.ParticipantID == userID.(int) {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("cannot create conversation with yourself")})
		return
	}

	ctx := c.Request.Context()

	// Check if participant exists
	var exists2 bool
	err := h.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)", req.ParticipantID).Scan(&exists2)
	if err != nil || !exists2 {
		c.JSON(http.StatusNotFound, gin.H{"error": __("participant not found")})
		return
	}

	// Check if direct conversation already exists between these two users
	currentUID := userID.(int)
	var existingID int
	err = h.db.QueryRowContext(ctx, `
		SELECT cp1.conversation_id
		FROM conversation_participants cp1
		INNER JOIN conversation_participants cp2
			ON cp2.conversation_id = cp1.conversation_id AND cp2.user_id = ?
		WHERE cp1.user_id = ?
			AND (
				SELECT COUNT(*)
				FROM conversation_participants cp
				WHERE cp.conversation_id = cp1.conversation_id
			) = 2
		LIMIT 1
	`, req.ParticipantID, currentUID).Scan(&existingID)

	if err == nil {
		// Conversation already exists - get username
		var username string
		_ = h.db.QueryRowContext(ctx, "SELECT username FROM users WHERE id = ?", req.ParticipantID).Scan(&username)

		c.JSON(http.StatusOK, gin.H{
			"id":              existingID,
			"participants":    []int{currentUID, req.ParticipantID},
			"user_id":         req.ParticipantID,
			"username":        username,
			"last_message_at": time.Now(),
			"unread_count":    0,
		})
		return
	}
	if !errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to check conversation")})
		return
	}

	// Create new conversation
	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to start transaction")})
		return
	}
	defer tx.Rollback()

	result, err := tx.ExecContext(ctx, `
		INSERT INTO conversations DEFAULT VALUES
	`)

	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to create conversation")})
		return
	}

	id, _ := result.LastInsertId()
	participantIDs := []int{currentUID, req.ParticipantID}

	if _, err = tx.ExecContext(ctx, `
		INSERT INTO conversation_participants (conversation_id, user_id)
		VALUES (?, ?), (?, ?)
	`, id, currentUID, id, req.ParticipantID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to create conversation")})
		return
	}

	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to create conversation")})
		return
	}

	// Get username for the response
	var username string
	_ = h.db.QueryRowContext(ctx, "SELECT username FROM users WHERE id = ?", req.ParticipantID).Scan(&username)

	c.JSON(http.StatusCreated, gin.H{
		"id":              id,
		"participants":    participantIDs,
		"user_id":         req.ParticipantID,
		"username":        username,
		"last_message_at": time.Now(),
		"unread_count":    0,
	})
}

// DeleteConversation deletes a conversation and its messages/files (participant-only)
func (h *MessageHandler) DeleteConversation(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	convIDStr := c.Param("id")
	convID, err := strconv.Atoi(convIDStr)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid conversation id")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to start transaction")})
		return
	}
	defer tx.Rollback()

	rows, err := tx.QueryContext(ctx, "SELECT user_id FROM conversation_participants WHERE conversation_id = ?", convID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversation")})
		return
	}
	defer rows.Close()

	participantIDs := make([]int, 0, 4)
	hasCurrent := false
	for rows.Next() {
		var pid int
		if err := rows.Scan(&pid); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversation")})
			return
		}
		if pid <= 0 {
			continue
		}
		participantIDs = append(participantIDs, pid)
		if pid == currentUserID {
			hasCurrent = true
		}
	}
	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversation")})
		return
	}
	rows.Close()

	if len(participantIDs) == 0 {
		var convExists bool
		if err := tx.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM conversations WHERE id = ?)", convID).Scan(&convExists); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch conversation")})
			return
		}
		if !convExists {
			c.JSON(http.StatusNotFound, gin.H{"error": __("conversation not found")})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid participants")})
		return
	}

	if !hasCurrent {
		c.JSON(http.StatusForbidden, gin.H{"error": __("not a participant")})
		return
	}
	if len(participantIDs) != 2 {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid participants")})
		return
	}

	p1 := participantIDs[0]
	p2 := participantIDs[1]

	filePaths := []string{}
	fileRows, err := tx.QueryContext(ctx, `
		SELECT f.file_path FROM files f
		INNER JOIN messages m ON f.message_id = m.id
		WHERE (m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)
	`, p1, p2, p2, p1)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch files")})
		return
	}
	defer fileRows.Close()

	for fileRows.Next() {
		var fp string
		if err := fileRows.Scan(&fp); err == nil && fp != "" {
			filePaths = append(filePaths, fp)
		}
	}
	if err := fileRows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to read files")})
		return
	}

	// Remove reactions and detach replies before deleting this pair's messages.
	if _, err = tx.ExecContext(ctx, `
		UPDATE messages SET reply_to_id = NULL
		WHERE reply_to_id IN (
			SELECT id FROM messages
			WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
		)
	`, p1, p2, p2, p1); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete messages")})
		return
	}

	if _, err = tx.ExecContext(ctx, `
		DELETE FROM message_reactions WHERE message_id IN (
			SELECT id FROM messages
			WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
		)
	`, p1, p2, p2, p1); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete messages")})
		return
	}

	_, err = tx.ExecContext(ctx, `
		DELETE FROM files WHERE message_id IN (
			SELECT id FROM messages
			WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
		)
	`, p1, p2, p2, p1)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete files")})
		return
	}

	_, err = tx.ExecContext(ctx, `
		DELETE FROM messages
		WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
	`, p1, p2, p2, p1)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete messages")})
		return
	}

	_, err = tx.ExecContext(ctx, "DELETE FROM conversation_participants WHERE conversation_id = ?", convID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete conversation")})
		return
	}

	_, err = tx.ExecContext(ctx, "DELETE FROM conversations WHERE id = ?", convID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete conversation")})
		return
	}

	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to commit delete")})
		return
	}

	for _, fp := range filePaths {
		if isLocalUploadPath(h.uploadDir, fp) {
			_ = os.Remove(fp)
		}
	}

	c.JSON(http.StatusOK, gin.H{"status": "deleted"})
}

// UploadFile handles file uploads
func (h *MessageHandler) UploadFile(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	file, header, err := c.Request.FormFile("file")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("file is required")})
		return
	}
	defer file.Close()

	if header.Size > h.maxUploadSize {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("file too large")})
		return
	}

	receiverIDStr := c.PostForm("receiver_id")
	receiverID, err := strconv.Atoi(receiverIDStr)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid receiver_id")})
		return
	}

	ctx := c.Request.Context()
	senderID := userID.(int)

	if receiverID <= 0 || receiverID == senderID {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid receiver_id")})
		return
	}

	var receiverExists bool
	if err := h.db.QueryRowContext(ctx, "SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)", receiverID).Scan(&receiverExists); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch user")})
		return
	}
	if !receiverExists {
		c.JSON(http.StatusNotFound, gin.H{"error": __("participant not found")})
		return
	}

	replyToID, _ := strconv.Atoi(c.PostForm("reply_to_id"))
	replyTo := h.validReplyToID(ctx, replyToID, senderID, receiverID)
	var replyToArg interface{}
	if replyTo != nil {
		replyToArg = *replyTo
	}

	safeFilename := filepath.Base(header.Filename)
	if safeFilename == "" || safeFilename == "." || safeFilename == "/" {
		safeFilename = "file"
	}
	contentType := header.Header.Get("Content-Type")
	fileSize := header.Size

	var compressedData []byte
	if imgutil.IsImage(contentType, safeFilename) && !imgutil.IsAnimatedGIF(contentType, safeFilename) {
		if data, newFilename, newContentType, err := imgutil.CompressChatImage(file, safeFilename, contentType); err == nil {
			// Use compressed version if smaller or if dimensions/format were optimized
			if int64(len(data)) < fileSize || newFilename != safeFilename {
				compressedData = data
				safeFilename = newFilename
				contentType = newContentType
				fileSize = int64(len(data))
			}
		}
	}

	// Generate unique filename with path traversal protection
	filename := strconv.FormatInt(time.Now().UnixNano(), 10) + "_" + safeFilename
	uploadPath := filepath.Join(h.uploadDir, filename)

	if len(compressedData) > 0 {
		if err := os.WriteFile(uploadPath, compressedData, 0644); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to save file")})
			return
		}
	} else {
		// Reset file read pointer before saving original
		_, _ = file.Seek(0, io.SeekStart)
		if err := c.SaveUploadedFile(header, uploadPath); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to save file")})
			return
		}
	}

	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		_ = os.Remove(uploadPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to start transaction")})
		return
	}
	defer tx.Rollback()

	// Create the message and file record atomically so a failed save never
	// leaves an orphaned message or file row behind.
	result, err := tx.ExecContext(ctx, `
		INSERT INTO messages (sender_id, receiver_id, content, status, created_at, reply_to_id)
		VALUES (?, ?, ?, 'sent', CURRENT_TIMESTAMP, ?)
	`, senderID, receiverID, "📎 "+safeFilename, replyToArg)
	if err != nil {
		_ = os.Remove(uploadPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to create message")})
		return
	}

	messageID, _ := result.LastInsertId()

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO files (message_id, file_name, file_path, file_size, content_type, created_at)
		VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
	`, messageID, safeFilename, uploadPath, fileSize, contentType); err != nil {
		_ = os.Remove(uploadPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to save file record")})
		return
	}

	if err := tx.Commit(); err != nil {
		_ = os.Remove(uploadPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to save file record")})
		return
	}

	fileURL := "/api/files/" + filename

	// Broadcast file message to receiver via WebSocket
	replyID := 0
	if replyTo != nil {
		replyID = *replyTo
	}
	if h.broadcaster != nil {
		h.broadcaster.BroadcastMessage(
			int(messageID),
			senderID,
			receiverID,
			replyID,
			"📎 "+safeFilename,
			"sent",
			safeFilename,
			fileURL,
			contentType,
		)
	}

	response := gin.H{
		"message_id":        messageID,
		"file_name":         safeFilename,
		"file_size":         fileSize,
		"file_url":          fileURL,
		"file_content_type": contentType,
	}
	if replyTo != nil {
		response["reply_to_id"] = *replyTo
	}
	c.JSON(http.StatusOK, response)
}

// UpdateProfile updates the current user's profile
func (h *MessageHandler) UpdateProfile(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	var req struct {
		DisplayName string `json:"display_name"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid request")})
		return
	}

	ctx := c.Request.Context()
	_, err := h.db.ExecContext(ctx, `
		UPDATE users SET display_name = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
	`, req.DisplayName, userID.(int))

	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update profile")})
		return
	}

	c.JSON(http.StatusOK, gin.H{"status": "updated", "display_name": req.DisplayName})
}

// UploadAvatar handles avatar image uploads
func (h *MessageHandler) UploadAvatar(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	file, header, err := c.Request.FormFile("avatar")
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("avatar file is required")})
		return
	}
	defer file.Close()

	// Validate content type or filename
	contentType := header.Header.Get("Content-Type")
	if !imgutil.IsImage(contentType, header.Filename) {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("file must be an image")})
		return
	}

	// Limit file size before compression
	if header.Size > h.maxUploadSize {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("file too large")})
		return
	}

	compressedAvatar, err := imgutil.CompressAvatar(file)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("file must be an image")})
		return
	}

	// Always save compressed avatar as .jpg
	ctx := c.Request.Context()
	var oldAvatar sql.NullString
	if err := h.db.QueryRowContext(ctx, `SELECT avatar_url FROM users WHERE id = ?`, userID.(int)).Scan(&oldAvatar); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, gin.H{"error": __("user not found")})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch user")})
		return
	}

	filename := "avatar_" + strconv.Itoa(userID.(int)) + "_" + strconv.FormatInt(time.Now().UnixNano(), 10) + ".jpg"
	uploadPath := filepath.Join(h.uploadDir, filename)

	// Save compressed avatar
	if err := os.WriteFile(uploadPath, compressedAvatar, 0644); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to save avatar")})
		return
	}

	// Update user's avatar_url before deleting the previous file so a failed
	// update never leaves the account pointing at a removed avatar.
	avatarURL := "/api/files/" + filename
	if _, err := h.db.ExecContext(ctx, `
		UPDATE users SET avatar_url = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?
	`, avatarURL, userID.(int)); err != nil {
		_ = os.Remove(uploadPath)
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to update avatar")})
		return
	}

	if oldAvatar.Valid && oldAvatar.String != "" && oldAvatar.String != avatarURL {
		if oldAvatarFilePath, exists := localPathFromAvatarURL(oldAvatar.String, h.uploadDir); exists && isLocalUploadPath(h.uploadDir, oldAvatarFilePath) {
			_ = os.Remove(oldAvatarFilePath)
		}
	}

	c.JSON(http.StatusOK, gin.H{
		"avatar_url": avatarURL,
	})
}

// DeleteAccount deletes the current user's account and all related data/files
func (h *MessageHandler) DeleteAccount(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	tx, err := h.db.BeginTx(ctx, nil)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to start transaction")})
		return
	}
	defer tx.Rollback()

	var avatarURL sql.NullString
	if err := tx.QueryRowContext(ctx, "SELECT avatar_url FROM users WHERE id = ?", currentUserID).Scan(&avatarURL); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, gin.H{"error": __("user not found")})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch user")})
		return
	}

	filePaths := []string{}
	fileRows, err := tx.QueryContext(ctx, `
		SELECT f.file_path FROM files f
		INNER JOIN messages m ON f.message_id = m.id
		WHERE m.sender_id = ? OR m.receiver_id = ?
	`, currentUserID, currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch files")})
		return
	}
	defer fileRows.Close()

	for fileRows.Next() {
		var fp string
		if err := fileRows.Scan(&fp); err == nil && fp != "" {
			filePaths = append(filePaths, fp)
		}
	}
	if err := fileRows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to read files")})
		return
	}

	_, err = tx.ExecContext(ctx, `
		DELETE FROM message_reactions
		WHERE user_id = ? OR message_id IN (
			SELECT id FROM messages WHERE sender_id = ? OR receiver_id = ?
		)
	`, currentUserID, currentUserID, currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete user data")})
		return
	}

	_, err = tx.ExecContext(ctx, `
		UPDATE messages SET reply_to_id = NULL
		WHERE reply_to_id IN (
			SELECT id FROM messages WHERE sender_id = ? OR receiver_id = ?
		)
	`, currentUserID, currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete user data")})
		return
	}

	_, err = tx.ExecContext(ctx, `
		DELETE FROM files WHERE message_id IN (
			SELECT id FROM messages WHERE sender_id = ? OR receiver_id = ?
		)
	`, currentUserID, currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete files")})
		return
	}

	_, err = tx.ExecContext(ctx, "DELETE FROM messages WHERE sender_id = ? OR receiver_id = ?", currentUserID, currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete messages")})
		return
	}

	_, err = tx.ExecContext(ctx, "DELETE FROM conversation_participants WHERE user_id = ?", currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete conversations")})
		return
	}

	_, err = tx.ExecContext(ctx, `
		DELETE FROM conversations
		WHERE NOT EXISTS (
			SELECT 1
			FROM conversation_participants cp
			WHERE cp.conversation_id = conversations.id
		)
	`)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete conversations")})
		return
	}

	if _, err = tx.ExecContext(ctx, "DELETE FROM user_device_keys WHERE user_id = ?", currentUserID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete user data")})
		return
	}

	if _, err = tx.ExecContext(ctx, "DELETE FROM push_subscriptions WHERE user_id = ?", currentUserID); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete user data")})
		return
	}

	_, err = tx.ExecContext(ctx, "DELETE FROM users WHERE id = ?", currentUserID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to delete user")})
		return
	}

	if err := tx.Commit(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to commit delete")})
		return
	}

	for _, fp := range filePaths {
		if isLocalUploadPath(h.uploadDir, fp) {
			_ = os.Remove(fp)
		}
	}

	if avatarURL.Valid {
		if avatarPath, ok := localPathFromAvatarURL(avatarURL.String, h.uploadDir); ok {
			if isLocalUploadPath(h.uploadDir, avatarPath) {
				_ = os.Remove(avatarPath)
			}
		}
	}

	c.JSON(http.StatusOK, gin.H{"status": "deleted"})
}

// UpsertDeviceKey stores or rotates the current user's device public key.
func (h *MessageHandler) UpsertDeviceKey(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	var payload DeviceKeyPayload
	if err := c.ShouldBindJSON(&payload); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid request")})
		return
	}

	payload.DeviceID = strings.TrimSpace(payload.DeviceID)
	payload.Algorithm = strings.TrimSpace(payload.Algorithm)
	payload.PublicKey = strings.TrimSpace(payload.PublicKey)
	payload.KeyID = strings.TrimSpace(payload.KeyID)
	if payload.DeviceID == "" || payload.Algorithm == "" || payload.PublicKey == "" || payload.KeyID == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("device_id, algorithm, public_key and key_id are required")})
		return
	}

	valOrNil := func(ptr *string) interface{} {
		if ptr == nil {
			return nil
		}
		return *ptr
	}
	intOrNil := func(ptr *int) interface{} {
		if ptr == nil {
			return nil
		}
		return *ptr
	}

	ctx := c.Request.Context()
	_, err := h.db.ExecContext(ctx, `
		INSERT INTO user_device_keys (
			user_id, device_id, algorithm, public_key, key_id,
			enc_private_key, enc_private_key_iv, kdf_salt, kdf_iterations, kdf_alg, key_wrap_version, updated_at
		)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
		ON CONFLICT(user_id, device_id, key_id)
		DO UPDATE SET
			algorithm = excluded.algorithm,
			public_key = excluded.public_key,
			enc_private_key = COALESCE(excluded.enc_private_key, user_device_keys.enc_private_key),
			enc_private_key_iv = COALESCE(excluded.enc_private_key_iv, user_device_keys.enc_private_key_iv),
			kdf_salt = COALESCE(excluded.kdf_salt, user_device_keys.kdf_salt),
			kdf_iterations = COALESCE(excluded.kdf_iterations, user_device_keys.kdf_iterations),
			kdf_alg = COALESCE(excluded.kdf_alg, user_device_keys.kdf_alg),
			key_wrap_version = COALESCE(excluded.key_wrap_version, user_device_keys.key_wrap_version),
			updated_at = CURRENT_TIMESTAMP,
			revoked_at = NULL
	`, userID.(int), payload.DeviceID, payload.Algorithm, payload.PublicKey, payload.KeyID,
		valOrNil(payload.EncPrivateKey), valOrNil(payload.EncPrivateKeyIV), valOrNil(payload.KDFSalt), intOrNil(payload.KDFIterations), valOrNil(payload.KDFAlg), intOrNil(payload.KeyWrapVersion))
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to store device key")})
		return
	}

	c.JSON(http.StatusOK, gin.H{"ok": true, "device_id": payload.DeviceID, "key_id": payload.KeyID})
}

// GetUserDeviceKeys returns active device public keys for a target user.
func (h *MessageHandler) GetUserDeviceKeys(c *gin.Context) {
	userIDStr := c.Param("id")
	userID, err := strconv.Atoi(userIDStr)
	if err != nil || userID <= 0 {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid user id")})
		return
	}

	ctx := c.Request.Context()
	rows, err := h.db.QueryContext(ctx, `
		SELECT device_id, algorithm, public_key, key_id
		FROM user_device_keys
		WHERE user_id = ? AND revoked_at IS NULL
		ORDER BY COALESCE(updated_at, created_at) DESC
	`, userID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch device keys")})
		return
	}
	defer rows.Close()

	devices := make([]DeviceKeyResponse, 0)
	for rows.Next() {
		var device DeviceKeyResponse
		if err := rows.Scan(&device.DeviceID, &device.Algorithm, &device.PublicKey, &device.KeyID); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to scan device key")})
			return
		}
		devices = append(devices, device)
	}

	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to read device keys")})
		return
	}

	c.JSON(http.StatusOK, gin.H{"devices": devices})
}

// GetMyDeviceKeys returns the caller's device keys including encrypted private key metadata.
func (h *MessageHandler) GetMyDeviceKeys(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	ctx := c.Request.Context()
	rows, err := h.db.QueryContext(ctx, `
		SELECT device_id, algorithm, public_key, key_id,
		       enc_private_key, enc_private_key_iv, kdf_salt, kdf_iterations, kdf_alg, key_wrap_version, updated_at
		FROM user_device_keys
		WHERE user_id = ? AND revoked_at IS NULL
		ORDER BY COALESCE(updated_at, created_at) DESC
	`, userID)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch device keys")})
		return
	}
	defer rows.Close()

	devices := make([]DeviceKeyResponse, 0)
	for rows.Next() {
		var device DeviceKeyResponse
		if err := rows.Scan(
			&device.DeviceID,
			&device.Algorithm,
			&device.PublicKey,
			&device.KeyID,
			&device.EncPrivateKey,
			&device.EncPrivateKeyIV,
			&device.KDFSalt,
			&device.KDFIterations,
			&device.KDFAlg,
			&device.KeyWrapVersion,
			new(interface{}), // updated_at ignored in response
		); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to scan device key")})
			return
		}
		devices = append(devices, device)
	}

	if err := rows.Err(); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to read device keys")})
		return
	}

	c.JSON(http.StatusOK, gin.H{"devices": devices})
}

// GetMyProfile returns the current user's profile
func (h *MessageHandler) GetMyProfile(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	ctx := c.Request.Context()
	var user models.User
	err := h.db.QueryRowContext(ctx, `
		SELECT id, username, display_name, avatar_url, created_at FROM users WHERE id = ?
	`, userID.(int)).Scan(&user.ID, &user.Username, &user.DisplayName, &user.AvatarURL, &user.CreatedAt)

	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			c.JSON(http.StatusNotFound, gin.H{"error": __("user not found")})
			return
		}
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to fetch profile")})
		return
	}

	c.JSON(http.StatusOK, user)
}

// GetWebRTCConfig returns STUN/TURN server configuration
func (h *MessageHandler) GetWebRTCConfig(c *gin.Context) {
	iceServers := []gin.H{}

	// Add STUN servers
	stunServers := strings.Split(h.stunServers, ",")
	for _, s := range stunServers {
		s = strings.TrimSpace(s)
		if s != "" {
			iceServers = append(iceServers, gin.H{"urls": s})
		}
	}

	// Add TURN server if configured (provide both UDP and TCP for mobile compatibility)
	if h.turnServer != "" {
		// Parse the TURN server URL to generate both UDP and TCP variants
		// e.g., turn:turn.example.com:3478 becomes [turn:...:3478, turn:...:3478?transport=tcp]
		turnUrls := []string{h.turnServer}
		// Add TCP transport variant for mobile networks that block UDP
		if !strings.Contains(h.turnServer, "transport=") {
			turnUrls = append(turnUrls, h.turnServer+"?transport=tcp")
		}

		turnConfig := gin.H{
			"urls": turnUrls,
		}
		if h.turnUsername != "" {
			turnConfig["username"] = h.turnUsername
		}
		if h.turnPassword != "" {
			turnConfig["credential"] = h.turnPassword
		}
		iceServers = append(iceServers, turnConfig)
	}

	c.JSON(http.StatusOK, gin.H{"iceServers": iceServers})
}

// GetVAPIDKey returns the public VAPID key for push subscription
func (h *MessageHandler) GetVAPIDKey(c *gin.Context) {
	if h.vapidPublicKey == "" {
		c.JSON(http.StatusNotFound, gin.H{"error": __("push notifications not configured")})
		return
	}
	c.JSON(http.StatusOK, gin.H{"vapid_public_key": h.vapidPublicKey})
}

// SubscribePush saves or updates a push subscription for the current user
func (h *MessageHandler) SubscribePush(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	var req struct {
		Endpoint string `json:"endpoint" binding:"required"`
		Keys     struct {
			P256dh string `json:"p256dh" binding:"required"`
			Auth   string `json:"auth" binding:"required"`
		} `json:"keys" binding:"required"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid request")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	// Upsert — if endpoint already exists (maybe from a different user or re-subscribe), replace it
	_, err := h.db.ExecContext(ctx, `
		INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
		VALUES (?, ?, ?, ?)
		ON CONFLICT(endpoint) DO UPDATE SET user_id = ?, p256dh = ?, auth = ?, revoked_at = NULL
	`, currentUserID, req.Endpoint, req.Keys.P256dh, req.Keys.Auth,
		currentUserID, req.Keys.P256dh, req.Keys.Auth)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to save subscription")})
		return
	}

	c.JSON(http.StatusOK, gin.H{"status": "subscribed"})
}

// UnsubscribePush removes a push subscription for the current user
func (h *MessageHandler) UnsubscribePush(c *gin.Context) {
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": __("unauthorized")})
		return
	}

	var req struct {
		Endpoint string `json:"endpoint" binding:"required"`
	}

	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid request")})
		return
	}

	currentUserID := userID.(int)
	ctx := c.Request.Context()

	_, err := h.db.ExecContext(
		ctx,
		"UPDATE push_subscriptions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND endpoint = ?",
		currentUserID, req.Endpoint,
	)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to remove subscription")})
		return
	}

	c.JSON(http.StatusOK, gin.H{"status": "unsubscribed"})
}
