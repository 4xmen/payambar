package handlers

import (
	"database/sql"
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/4xmen/payambar/internal/e2ee"
	"github.com/gin-gonic/gin"
)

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
	newX, newY, ok := e2ee.ParseECDHPublicKeyCoords(payload.PublicKey)
	if len(payload.DeviceID) > 128 || len(payload.KeyID) > 128 || payload.Algorithm != "ECDH-P256" || !ok {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid device key payload")})
		return
	}
	if !e2ee.ValidateDeviceBackup(
		payload.EncPrivateKey,
		payload.EncPrivateKeyIV,
		payload.KDFSalt,
		payload.KDFIterations,
		payload.KDFAlg,
		payload.KeyWrapVersion,
	) {
		c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid device key backup payload")})
		return
	}

	ctx := c.Request.Context()
	var existingPublicKey string
	err := h.db.QueryRowContext(
		ctx,
		`SELECT public_key FROM user_device_keys WHERE user_id = ? AND device_id = ? AND key_id = ?`,
		userID.(int), payload.DeviceID, payload.KeyID,
	).Scan(&existingPublicKey)
	if err == nil {
		existingX, existingY, existingOK := e2ee.ParseECDHPublicKeyCoords(existingPublicKey)
		if !existingOK || existingX != newX || existingY != newY {
			c.JSON(http.StatusConflict, gin.H{"error": __("public key mismatch for existing device key")})
			return
		}
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		c.JSON(http.StatusInternalServerError, gin.H{"error": __("failed to verify device key")})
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

	_, err = h.db.ExecContext(ctx, `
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
			new(interface{}),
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
