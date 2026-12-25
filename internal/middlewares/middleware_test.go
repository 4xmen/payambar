package middlewares

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/ulule/limiter/v3"
	"github.com/ulule/limiter/v3/drivers/store/memory"
)

func TestRateLimitMiddleware(t *testing.T) {
	gin.SetMode(gin.TestMode)

	rate := limiter.Rate{
		Period: 1 * time.Minute,
		Limit:  2,
	}
	instance := limiter.New(memory.NewStore(), rate)

	router := gin.New()
	router.Use(RateLimitMiddleware(instance))
	router.GET("/test", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	})

	// First request: OK (limit 2, remaining 1)
	req1 := httptest.NewRequest(http.MethodGet, "/test", nil)
	w1 := httptest.NewRecorder()
	router.ServeHTTP(w1, req1)
	if w1.Code != http.StatusOK {
		t.Fatalf("first request code = %d, want %d", w1.Code, http.StatusOK)
	}
	if w1.Header().Get("X-RateLimit-Limit") != "2" {
		t.Errorf("expected X-RateLimit-Limit 2, got %s", w1.Header().Get("X-RateLimit-Limit"))
	}
	if w1.Header().Get("X-RateLimit-Remaining") != "1" {
		t.Errorf("expected X-RateLimit-Remaining 1, got %s", w1.Header().Get("X-RateLimit-Remaining"))
	}

	// Second request: OK (limit 2, remaining 0)
	req2 := httptest.NewRequest(http.MethodGet, "/test", nil)
	w2 := httptest.NewRecorder()
	router.ServeHTTP(w2, req2)
	if w2.Code != http.StatusOK {
		t.Fatalf("second request code = %d, want %d", w2.Code, http.StatusOK)
	}
	if w2.Header().Get("X-RateLimit-Remaining") != "0" {
		t.Errorf("expected X-RateLimit-Remaining 0, got %s", w2.Header().Get("X-RateLimit-Remaining"))
	}

	// Third request: 429 Too Many Requests
	req3 := httptest.NewRequest(http.MethodGet, "/test", nil)
	w3 := httptest.NewRecorder()
	router.ServeHTTP(w3, req3)
	if w3.Code != http.StatusTooManyRequests {
		t.Fatalf("third request code = %d, want %d", w3.Code, http.StatusTooManyRequests)
	}
}

func TestPanicRecovery(t *testing.T) {
	gin.SetMode(gin.TestMode)

	router := gin.New()
	router.Use(PanicRecovery())
	router.GET("/panic", func(c *gin.Context) {
		panic("something went catastrophically wrong")
	})

	req := httptest.NewRequest(http.MethodGet, "/panic", nil)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500 on panic, got %d", w.Code)
	}

	var resp map[string]string
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("failed to decode response: %v", err)
	}
	if resp["error"] == "" {
		t.Error("expected error message in JSON response")
	}
}

func TestCors(t *testing.T) {
	gin.SetMode(gin.TestMode)

	router := gin.New()
	router.Use(Cors("https://example.com"))
	router.GET("/ping", func(c *gin.Context) {
		c.String(http.StatusOK, "pong")
	})

	t.Run("options preflight request", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodOptions, "/ping", nil)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		if w.Code != http.StatusNoContent {
			t.Fatalf("expected 204 for OPTIONS, got %d", w.Code)
		}
		if w.Header().Get("Access-Control-Allow-Origin") != "https://example.com" {
			t.Errorf("unexpected origin header: %s", w.Header().Get("Access-Control-Allow-Origin"))
		}
		if w.Header().Get("Access-Control-Allow-Credentials") != "true" {
			t.Errorf("unexpected credentials header: %s", w.Header().Get("Access-Control-Allow-Credentials"))
		}
	})

	t.Run("regular get request", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/ping", nil)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected 200 for GET, got %d", w.Code)
		}
		if w.Header().Get("Access-Control-Allow-Origin") != "https://example.com" {
			t.Errorf("unexpected origin header: %s", w.Header().Get("Access-Control-Allow-Origin"))
		}
	})
	t.Run("disallowed origin receives no cors headers", func(t *testing.T) {
		req := httptest.NewRequest(http.MethodGet, "/ping", nil)
		req.Header.Set("Origin", "https://evil.example")
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)

		if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Errorf("expected no allow-origin for disallowed origin, got %q", got)
		}
	})

	t.Run("wildcard origin echoes concrete origin with credentials", func(t *testing.T) {
		wildcardRouter := gin.New()
		wildcardRouter.Use(Cors("*"))
		wildcardRouter.GET("/ping", func(c *gin.Context) {
			c.String(http.StatusOK, "pong")
		})

		req := httptest.NewRequest(http.MethodGet, "/ping", nil)
		req.Header.Set("Origin", "https://app.example")
		w := httptest.NewRecorder()
		wildcardRouter.ServeHTTP(w, req)

		if got := w.Header().Get("Access-Control-Allow-Origin"); got != "https://app.example" {
			t.Errorf("allow-origin = %q, want echoed origin", got)
		}
		if got := w.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
			t.Errorf("allow-credentials = %q, want true", got)
		}
	})
}

func TestServerErrorLogger(t *testing.T) {
	gin.SetMode(gin.TestMode)

	var logs bytes.Buffer
	origWriter := log.Writer()
	origFlags := log.Flags()
	log.SetOutput(&logs)
	log.SetFlags(0)
	defer func() {
		log.SetOutput(origWriter)
		log.SetFlags(origFlags)
	}()

	router := gin.New()
	router.Use(ServerErrorLogger())
	router.GET("/ok", func(c *gin.Context) {
		c.String(http.StatusOK, "fine")
	})
	router.GET("/server-error", func(c *gin.Context) {
		_ = c.Error(errors.New("boom"))
		c.String(http.StatusInternalServerError, "database connection failed")
	})

	okReq := httptest.NewRequest(http.MethodGet, "/ok", nil)
	okW := httptest.NewRecorder()
	router.ServeHTTP(okW, okReq)
	if okW.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", okW.Code)
	}
	if logs.Len() != 0 {
		t.Fatalf("successful request should not be logged, got %q", logs.String())
	}

	req := httptest.NewRequest(http.MethodGet, "/server-error", nil)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)

	if w.Code != http.StatusInternalServerError {
		t.Fatalf("expected 500, got %d", w.Code)
	}

	logged := logs.String()
	for _, want := range []string{"HTTP 500", "GET", "/server-error", "boom", "database connection failed"} {
		if !strings.Contains(logged, want) {
			t.Errorf("log output %q missing %q", logged, want)
		}
	}
}

func TestGzipMiddleware(t *testing.T) {
	gin.SetMode(gin.TestMode)

	router := gin.New()
	router.Use(Gzip())
	router.GET("/api/messages", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"messages": strings.Repeat("hello ", 40)})
	})
	router.GET("/api/files/photo.png", func(c *gin.Context) {
		c.Data(http.StatusOK, "image/png", []byte("pngdata"))
	})

	req := httptest.NewRequest(http.MethodGet, "/api/messages", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", w.Code)
	}
	if w.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip Content-Encoding, got %q", w.Header().Get("Content-Encoding"))
	}
	gzReader, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatalf("gzip.NewReader: %v", err)
	}
	defer gzReader.Close()
	raw, err := io.ReadAll(gzReader)
	if err != nil {
		t.Fatalf("io.ReadAll: %v", err)
	}
	if !strings.Contains(string(raw), "hello") {
		t.Fatalf("unexpected decoded body: %s", string(raw))
	}

	reqBin := httptest.NewRequest(http.MethodGet, "/api/files/photo.png", nil)
	reqBin.Header.Set("Accept-Encoding", "gzip")
	wBin := httptest.NewRecorder()
	router.ServeHTTP(wBin, reqBin)
	if wBin.Header().Get("Content-Encoding") != "" {
		t.Fatalf("expected no gzip on binary file, got %q", wBin.Header().Get("Content-Encoding"))
	}
}

func TestLocalhostOnly(t *testing.T) {
	gin.SetMode(gin.TestMode)

	router := gin.New()
	router.SetTrustedProxies(nil)
	router.GET("/status", LocalhostOnly(), func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok"})
	})

	cases := []struct {
		name       string
		remoteAddr string
		headers    map[string]string
		wantCode   int
	}{
		{
			name:       "ipv4 loopback allowed",
			remoteAddr: "127.0.0.1:12345",
			wantCode:   http.StatusOK,
		},
		{
			name:       "ipv6 loopback allowed",
			remoteAddr: "[::1]:12345",
			wantCode:   http.StatusOK,
		},
		{
			name:       "public ip rejected",
			remoteAddr: "203.0.113.10:12345",
			wantCode:   http.StatusForbidden,
		},
		{
			name:       "private lan ip rejected",
			remoteAddr: "192.168.1.50:12345",
			wantCode:   http.StatusForbidden,
		},
		{
			name:       "x-forwarded-for rejected",
			remoteAddr: "127.0.0.1:12345",
			headers:    map[string]string{"X-Forwarded-For": "203.0.113.10"},
			wantCode:   http.StatusForbidden,
		},
		{
			name:       "x-real-ip rejected",
			remoteAddr: "127.0.0.1:12345",
			headers:    map[string]string{"X-Real-IP": "127.0.0.1"},
			wantCode:   http.StatusForbidden,
		},
		{
			name:       "forwarded header rejected",
			remoteAddr: "127.0.0.1:12345",
			headers:    map[string]string{"Forwarded": "for=203.0.113.10"},
			wantCode:   http.StatusForbidden,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodGet, "/status", nil)
			req.RemoteAddr = tc.remoteAddr
			for k, v := range tc.headers {
				req.Header.Set(k, v)
			}
			w := httptest.NewRecorder()
			router.ServeHTTP(w, req)
			if w.Code != tc.wantCode {
				t.Fatalf("status = %d, want %d", w.Code, tc.wantCode)
			}
		})
	}
}
