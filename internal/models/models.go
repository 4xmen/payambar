package models

import "time"

type User struct {
	ID          int       `json:"id"`
	Username    string    `json:"username"`
	DisplayName *string   `json:"display_name,omitempty"`
	AvatarURL   *string   `json:"avatar_url,omitempty"`
	CreatedAt   time.Time `json:"created_at"`
}

type E2EEEnvelope struct {
	UserID     int    `json:"u"`
	DeviceID   string `json:"d"`
	KeyID      string `json:"k"`
	IV         string `json:"iv"`
	WrappedKey string `json:"wk"`
}

type Message struct {
	ID                 int               `json:"id"`
	ClientMessageID    *string           `json:"client_message_id,omitempty"`
	SenderID           int               `json:"sender_id"`
	ReceiverID         int               `json:"receiver_id"`
	Content            string            `json:"content"`
	Encrypted          bool              `json:"encrypted,omitempty"`
	E2EEVersion        *int              `json:"e2ee_v,omitempty"`
	Algorithm          *string           `json:"alg,omitempty"`
	SenderDeviceID     *string           `json:"sender_device_id,omitempty"`
	KeyID              *string           `json:"key_id,omitempty"`
	IV                 *string           `json:"iv,omitempty"`
	Ciphertext         *string           `json:"ciphertext,omitempty"`
	AAD                *string           `json:"aad,omitempty"`
	EphemeralPublicKey *string           `json:"eph_pub,omitempty"`
	Envelopes          []E2EEEnvelope    `json:"envelopes,omitempty"`
	Status             string            `json:"status"`
	CreatedAt          time.Time         `json:"created_at"`
	DeliveredAt        *time.Time        `json:"delivered_at,omitempty"`
	ReadAt             *time.Time        `json:"read_at,omitempty"`
	ReplyToID          *int              `json:"reply_to_id,omitempty"`
	Reactions          []MessageReaction `json:"reactions,omitempty"`
	FileName           *string           `json:"file_name,omitempty"`
	FileURL            *string           `json:"file_url,omitempty"`
	FileType           *string           `json:"file_content_type,omitempty"`
	FileSize           *int64            `json:"file_size,omitempty"`
}

type MessageReaction struct {
	Emoji       string `json:"emoji"`
	Count       int    `json:"count"`
	ReactedByMe bool   `json:"reacted_by_me"`
}

type File struct {
	ID          int       `json:"id"`
	MessageID   int       `json:"message_id"`
	FileName    string    `json:"file_name"`
	FilePath    string    `json:"-"`
	FileSize    int64     `json:"file_size"`
	ContentType string    `json:"content_type"`
	CreatedAt   time.Time `json:"created_at"`
}

type MessageWithFile struct {
	Message *Message `json:"message"`
	File    *File    `json:"file,omitempty"`
}
