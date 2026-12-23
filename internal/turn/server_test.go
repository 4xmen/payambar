package turnserver

import (
	"net"
	"strconv"
	"testing"
	"time"

	"github.com/pion/turn/v4"
)

func TestNewConfigValidation(t *testing.T) {
	base := Config{
		ListenAddress: "127.0.0.1",
		ListenPort:    3478,
		RelayMinPort:  49152,
		RelayMaxPort:  49252,
		Realm:         "payambar.local",
	}

	if _, err := New(base); err == nil {
		t.Fatal("expected error when both secret and password are empty")
	}

	withSecret := base
	withSecret.Secret = "turn-rest-secret"
	srv, err := New(withSecret)
	if err != nil {
		t.Fatalf("expected valid config with Secret only, got error: %v", err)
	}
	if srv.effectiveSecret() != "turn-rest-secret" {
		t.Fatalf("unexpected effective secret: %s", srv.effectiveSecret())
	}

	withPasswordFallback := base
	withPasswordFallback.Password = "legacy-pass"
	srv, err = New(withPasswordFallback)
	if err != nil {
		t.Fatalf("expected valid config with Password fallback, got error: %v", err)
	}
	if srv.effectiveSecret() != "legacy-pass" {
		t.Fatalf("unexpected effective secret fallback: %s", srv.effectiveSecret())
	}
}

func TestTURNRESTAuthHandler(t *testing.T) {
	secret := "my-turn-rest-secret"
	realm := "payambar.local"
	handler := turn.LongTermTURNRESTAuthHandler(secret, nil)
	src := &net.UDPAddr{IP: net.ParseIP("203.0.113.5"), Port: 50000}

	username, password, err := turn.GenerateLongTermTURNRESTCredentials(secret, "42", time.Hour)
	if err != nil {
		t.Fatalf("GenerateLongTermTURNRESTCredentials failed: %v", err)
	}

	key, ok := handler(username, realm, src)
	if !ok {
		t.Fatal("expected valid TURN REST credentials to authenticate")
	}
	wantKey := turn.GenerateAuthKey(username, realm, password)
	if string(key) != string(wantKey) {
		t.Fatal("auth key mismatch for valid TURN REST credentials")
	}

	expiredUser := strconv.FormatInt(time.Now().Add(-time.Minute).Unix(), 10) + ":42"
	if _, ok := handler(expiredUser, realm, src); ok {
		t.Fatal("expected expired TURN REST username to be rejected")
	}

	if _, ok := handler("static-user", realm, src); ok {
		t.Fatal("expected non-timestamp static username to be rejected")
	}
}

func TestAllowSafePeerPermission(t *testing.T) {
	cases := []struct {
		ip   string
		want bool
	}{
		{"203.0.113.10", true},
		{"192.168.1.50", true},
		{"10.0.0.5", true},
		{"127.0.0.1", false},
		{"::1", false},
		{"169.254.169.254", false},
		{"fe80::1", false},
		{"224.0.0.1", false},
		{"0.0.0.0", false},
		{"::", false},
	}

	for _, tc := range cases {
		got := allowSafePeerPermission(nil, net.ParseIP(tc.ip))
		if got != tc.want {
			t.Errorf("allowSafePeerPermission(%s) = %v, want %v", tc.ip, got, tc.want)
		}
	}

	if allowSafePeerPermission(nil, nil) {
		t.Error("allowSafePeerPermission(nil) = true, want false")
	}
}
