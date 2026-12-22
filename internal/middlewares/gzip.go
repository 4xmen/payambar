package middlewares

import (
	"compress/gzip"
	"io"
	"net/http"
	"strings"
	"sync"

	"github.com/gin-gonic/gin"
)

var gzipWriterPool = sync.Pool{
	New: func() interface{} {
		w, _ := gzip.NewWriterLevel(io.Discard, gzip.DefaultCompression)
		return w
	},
}

type gzipResponseWriter struct {
	gin.ResponseWriter
	gz          *gzip.Writer
	wroteHeader bool
	wroteBody   bool
	passthrough bool
}

func shouldSkipGzipPath(path string) bool {
	if path == "/ws" || strings.HasPrefix(path, "/api/files/") || strings.HasPrefix(path, "/fonts/") {
		return true
	}
	lower := strings.ToLower(path)
	return strings.HasSuffix(lower, ".png") ||
		strings.HasSuffix(lower, ".jpg") ||
		strings.HasSuffix(lower, ".jpeg") ||
		strings.HasSuffix(lower, ".webp") ||
		strings.HasSuffix(lower, ".woff2") ||
		strings.HasSuffix(lower, ".ico") ||
		strings.HasSuffix(lower, ".mp4") ||
		strings.HasSuffix(lower, ".webm")
}

func isCompressibleContentType(ct string) bool {
	if ct == "" {
		return true
	}
	lower := strings.ToLower(ct)
	return strings.Contains(lower, "application/json") ||
		strings.Contains(lower, "text/") ||
		strings.Contains(lower, "application/javascript") ||
		strings.Contains(lower, "image/svg+xml") ||
		strings.Contains(lower, "application/manifest+json")
}

func (w *gzipResponseWriter) WriteHeader(code int) {
	if w.wroteHeader {
		return
	}
	w.wroteHeader = true
	if code == http.StatusNoContent ||
		code == http.StatusNotModified ||
		w.Header().Get("Content-Encoding") != "" ||
		w.Header().Get("Content-Range") != "" ||
		!isCompressibleContentType(w.Header().Get("Content-Type")) {
		w.passthrough = true
		w.ResponseWriter.WriteHeader(code)
		return
	}
	w.Header().Del("Content-Length")
	w.Header().Set("Content-Encoding", "gzip")
	w.Header().Add("Vary", "Accept-Encoding")
	w.ResponseWriter.WriteHeader(code)
}

func (w *gzipResponseWriter) Write(data []byte) (int, error) {
	if !w.wroteHeader {
		if w.Header().Get("Content-Type") == "" {
			w.Header().Set("Content-Type", http.DetectContentType(data))
		}
		w.WriteHeader(http.StatusOK)
	}
	if w.passthrough {
		return w.ResponseWriter.Write(data)
	}
	w.wroteBody = true
	return w.gz.Write(data)
}

func (w *gzipResponseWriter) WriteString(s string) (int, error) {
	return w.Write([]byte(s))
}

func (w *gzipResponseWriter) Flush() {
	if !w.passthrough && w.wroteHeader {
		_ = w.gz.Flush()
	}
	w.ResponseWriter.Flush()
}

func Gzip() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Method == http.MethodHead ||
			!strings.Contains(c.GetHeader("Accept-Encoding"), "gzip") ||
			strings.Contains(strings.ToLower(c.GetHeader("Upgrade")), "websocket") ||
			shouldSkipGzipPath(c.Request.URL.Path) {
			c.Next()
			return
		}

		gz := gzipWriterPool.Get().(*gzip.Writer)
		gz.Reset(c.Writer)

		origWriter := c.Writer
		grw := &gzipResponseWriter{
			ResponseWriter: origWriter,
			gz:             gz,
		}
		c.Writer = grw

		defer func() {
			if grw.wroteHeader && !grw.passthrough && grw.wroteBody {
				_ = gz.Close()
			}
			gz.Reset(io.Discard)
			gzipWriterPool.Put(gz)
			c.Writer = origWriter
		}()

		c.Next()
	}
}
