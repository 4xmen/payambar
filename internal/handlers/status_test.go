package handlers

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/4xmen/payambar/pkg/config"
	"github.com/gin-gonic/gin"
)

func TestStatusHandlerOmitsUploadDirScan(t *testing.T) {
	gin.SetMode(gin.TestMode)

	tmpDir := t.TempDir()
	dbPath := filepath.Join(tmpDir, "payambar.db")
	if err := os.WriteFile(dbPath, []byte("sqlite"), 0644); err != nil {
		t.Fatalf("write db file: %v", err)
	}

	cfg := &config.Config{
		Environment:     "test",
		Port:            "8080",
		DatabasePath:    dbPath,
		FileStoragePath: filepath.Join(tmpDir, "missing-uploads"),
	}

	router := gin.New()
	router.GET("/status", NewStatusHandler(testDB, cfg).Handle)

	req := httptest.NewRequest(http.MethodGet, "/status", nil)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, want %d", w.Code, http.StatusOK)
	}

	var body map[string]interface{}
	if err := json.Unmarshal(w.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode response: %v", err)
	}

	for _, removedKey := range []string{"UploadDirSize", "UploadDirSizeHuman", "UploadFileCount"} {
		if _, exists := body[removedKey]; exists {
			t.Fatalf("unexpected removed key %q in status response", removedKey)
		}
	}

	if warnings, ok := body["StorageWarnings"].([]interface{}); ok && len(warnings) > 0 {
		t.Fatalf("unexpected storage warnings without dirUsage: %v", warnings)
	}
}
