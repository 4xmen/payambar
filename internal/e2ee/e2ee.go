package e2ee

import (
	"database/sql"
	"encoding/base64"
	"encoding/json"

	"github.com/4xmen/payambar/internal/models"
)

func DecodeBase64URLRange(value string, minBytes, maxBytes int) bool {
	if value == "" {
		return false
	}
	raw, err := base64.RawURLEncoding.DecodeString(value)
	if err != nil {
		return false
	}
	return len(raw) >= minBytes && len(raw) <= maxBytes
}

func ParseECDHPublicKeyCoords(encoded string) (string, string, bool) {
	if len(encoded) == 0 || len(encoded) > 2048 {
		return "", "", false
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return "", "", false
	}
	var jwk struct {
		Kty string `json:"kty"`
		Crv string `json:"crv"`
		X   string `json:"x"`
		Y   string `json:"y"`
		D   string `json:"d"`
	}
	if err := json.Unmarshal(raw, &jwk); err != nil {
		return "", "", false
	}
	if jwk.Kty != "EC" || jwk.Crv != "P-256" || jwk.D != "" {
		return "", "", false
	}
	if !DecodeBase64URLRange(jwk.X, 32, 32) || !DecodeBase64URLRange(jwk.Y, 32, 32) {
		return "", "", false
	}
	return jwk.X, jwk.Y, true
}

func IsValidECDHPublicKey(encoded string) bool {
	_, _, ok := ParseECDHPublicKeyCoords(encoded)
	return ok
}

func ValidateDeviceBackup(encPrivateKey, encPrivateKeyIV, kdfSalt *string, kdfIterations *int, kdfAlg *string, keyWrapVersion *int) bool {
	hasAny := encPrivateKey != nil || encPrivateKeyIV != nil || kdfSalt != nil || kdfIterations != nil || kdfAlg != nil || keyWrapVersion != nil
	if !hasAny {
		return true
	}
	if encPrivateKey == nil || encPrivateKeyIV == nil || kdfSalt == nil || kdfIterations == nil || kdfAlg == nil || keyWrapVersion == nil {
		return false
	}
	if len(*encPrivateKey) > 8192 || !DecodeBase64URLRange(*encPrivateKey, 16, 8192) {
		return false
	}
	if !DecodeBase64URLRange(*encPrivateKeyIV, 12, 12) {
		return false
	}
	if !DecodeBase64URLRange(*kdfSalt, 16, 256) {
		return false
	}
	if *kdfIterations < 100000 || *kdfIterations > 2000000 {
		return false
	}
	return *kdfAlg == "PBKDF2-SHA256" && *keyWrapVersion == 1
}

type MessageEnvelopeInput struct {
	SenderID           int
	ReceiverID         int
	ClientMsgID        string
	E2EEVersion        int
	Algorithm          string
	SenderDeviceID     string
	KeyID              string
	IV                 string
	Ciphertext         string
	AAD                string
	EphemeralPublicKey string
	Envelopes          []models.E2EEEnvelope
}

func ValidateEncryptedMessage(db *sql.DB, in MessageEnvelopeInput) (string, bool) {
	if in.E2EEVersion != 1 && in.E2EEVersion != 2 {
		return "", false
	}
	if in.Algorithm != "AES-256-GCM" {
		return "", false
	}
	if in.SenderDeviceID == "" || len(in.SenderDeviceID) > 128 || in.KeyID == "" || len(in.KeyID) > 128 {
		return "", false
	}
	if !DecodeBase64URLRange(in.IV, 12, 12) || !DecodeBase64URLRange(in.Ciphertext, 16, 262144) {
		return "", false
	}
	var deviceExists bool
	if err := db.QueryRow(
		`SELECT EXISTS(SELECT 1 FROM user_device_keys WHERE user_id = ? AND device_id = ? AND key_id = ? AND revoked_at IS NULL)`,
		in.SenderID, in.SenderDeviceID, in.KeyID,
	).Scan(&deviceExists); err != nil || !deviceExists {
		return "", false
	}
	if in.E2EEVersion == 1 {
		if in.AAD != "" && !DecodeBase64URLRange(in.AAD, 1, 4096) {
			return "", false
		}
		return "", true
	}
	if in.ClientMsgID == "" || len(in.ClientMsgID) > 128 {
		return "", false
	}
	if !DecodeBase64URLRange(in.AAD, 1, 4096) || !IsValidECDHPublicKey(in.EphemeralPublicKey) {
		return "", false
	}
	if len(in.Envelopes) == 0 || len(in.Envelopes) > 20 {
		return "", false
	}
	for _, env := range in.Envelopes {
		if env.UserID != in.SenderID && env.UserID != in.ReceiverID {
			return "", false
		}
		if env.DeviceID == "" || len(env.DeviceID) > 128 || env.KeyID == "" || len(env.KeyID) > 128 {
			return "", false
		}
		if !DecodeBase64URLRange(env.IV, 12, 12) || !DecodeBase64URLRange(env.WrappedKey, 48, 256) {
			return "", false
		}
	}
	encodedEnvs, err := json.Marshal(in.Envelopes)
	if err != nil {
		return "", false
	}
	return string(encodedEnvs), true
}
