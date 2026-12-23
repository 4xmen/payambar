package config

import (
	"os"
	"strconv"
	"strings"
	"time"

	_ "github.com/joho/godotenv/autoload"
)

type Config struct {
	Port               string
	Environment        string
	DatabasePath       string
	JWTSecret          string
	CORSOrigins        string
	TrustedProxies     []string
	MaxUploadSize      int64
	FileStoragePath    string
	StunServers        string
	TurnEnabled        bool
	TurnServer         string
	TurnRealm          string
	TurnExternalIP     string
	TurnAdvertisedHost string
	TurnListenAddress  string
	TurnListenPort     uint16
	TurnRelayAddress   string
	TurnRelayMinPort   uint16
	TurnRelayMaxPort   uint16
	TurnUsername       string
	TurnPassword       string
	TurnSecret         string
	TurnCredentialTTL  time.Duration
	VAPIDPublicKey     string
	VAPIDPrivateKey    string
}

func Load() *Config {

	return &Config{
		Port:               getEnv("PORT", "8080"),
		Environment:        getEnv("ENVIRONMENT", "development"),
		DatabasePath:       getEnv("DATABASE_PATH", "./data/payambar.db"),
		JWTSecret:          getEnv("JWT_SECRET", "your-secret-key-change-in-production"),
		CORSOrigins:        getEnv("CORS_ORIGINS", "*"),
		TrustedProxies:     parseCSV(getEnv("TRUSTED_PROXIES", "")),
		MaxUploadSize:      parseInt64(getEnv("MAX_UPLOAD_SIZE", "10485760"), 10485760), // 10MB default
		FileStoragePath:    getEnv("FILE_STORAGE_PATH", "./data/uploads"),
		StunServers:        getEnv("STUN_SERVERS", "stun:stun.l.google.com:19302"),
		TurnEnabled:        parseBool(getEnv("TURN_ENABLED", "false")),
		TurnServer:         getEnv("TURN_SERVER", ""),
		TurnRealm:          getEnv("TURN_REALM", "payambar.local"),
		TurnExternalIP:     getEnv("TURN_EXTERNAL_IP", ""),
		TurnAdvertisedHost: getEnv("TURN_ADVERTISED_HOST", ""),
		TurnListenAddress:  getEnv("TURN_LISTEN_ADDRESS", "0.0.0.0"),
		TurnListenPort:     parseUint16(getEnv("TURN_LISTEN_PORT", "3478"), 3478),
		TurnRelayAddress:   getEnv("TURN_RELAY_ADDRESS", "0.0.0.0"),
		TurnRelayMinPort:   parseUint16(getEnv("TURN_RELAY_MIN_PORT", "49152"), 49152),
		TurnRelayMaxPort:   parseUint16(getEnv("TURN_RELAY_MAX_PORT", "49252"), 49252),
		TurnUsername:       getEnv("TURN_USERNAME", ""),
		TurnPassword:       getEnv("TURN_PASSWORD", ""),
		TurnSecret:         getEnv("TURN_SECRET", ""),
		TurnCredentialTTL:  parseDuration(getEnv("TURN_CREDENTIAL_TTL", "12h"), 12*time.Hour),
		VAPIDPublicKey:     getEnv("VAPID_PUBLIC_KEY", ""),
		VAPIDPrivateKey:    getEnv("VAPID_PRIVATE_KEY", ""),
	}
}

func getEnv(key, defaultValue string) string {
	if value, exists := os.LookupEnv(key); exists && strings.TrimSpace(value) != "" {
		return value
	}
	return defaultValue
}

func parseCSV(value string) []string {
	parts := strings.Split(value, ",")
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		if trimmed := strings.TrimSpace(part); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func parseInt64(s string, fallback int64) int64 {
	if val, err := strconv.ParseInt(s, 10, 64); err == nil {
		return val
	}
	return fallback
}

func parseBool(s string) bool {
	val, _ := strconv.ParseBool(s)
	return val
}

func parseUint16(s string, fallback uint16) uint16 {
	if val, err := strconv.ParseUint(s, 10, 16); err == nil {
		return uint16(val)
	}
	return fallback
}

func parseDuration(s string, fallback time.Duration) time.Duration {
	trimmed := strings.TrimSpace(s)
	if trimmed == "" {
		return fallback
	}
	if d, err := time.ParseDuration(trimmed); err == nil && d > 0 {
		return d
	}
	if secs, err := strconv.ParseInt(trimmed, 10, 64); err == nil && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	return fallback
}
