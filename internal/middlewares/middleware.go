package middlewares

import (
	"bytes"
	"fmt"
	"log"
	"net"
	"net/http"
	"runtime/debug"
	"strings"
	"sync"
	"time"

	"github.com/4xmen/payambar/pkg/i18n"
	"github.com/gin-gonic/gin"
	"github.com/ulule/limiter/v3"
)

type responseBodyWriter struct {
	gin.ResponseWriter
	body *bytes.Buffer
}

func (w responseBodyWriter) Write(b []byte) (int, error) {
	if w.body.Len() < 512 {
		toWrite := len(b)
		if rem := 512 - w.body.Len(); rem < toWrite {
			toWrite = rem
		}
		w.body.Write(b[:toWrite])
	}
	return w.ResponseWriter.Write(b)
}

func (w responseBodyWriter) WriteString(s string) (int, error) {
	if w.body.Len() < 512 {
		toWrite := len(s)
		if rem := 512 - w.body.Len(); rem < toWrite {
			toWrite = rem
		}
		w.body.WriteString(s[:toWrite])
	}
	return w.ResponseWriter.WriteString(s)
}

func RateLimitMiddleware(limiterInstance *limiter.Limiter) gin.HandlerFunc {
	return func(c *gin.Context) {
		limiterContext, err := limiterInstance.Get(c.Request.Context(), c.ClientIP())
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": i18n.Translate("rate limiter error")})
			c.Abort()
			return
		}

		c.Header("X-RateLimit-Limit", fmt.Sprintf("%d", limiterContext.Limit))
		c.Header("X-RateLimit-Remaining", fmt.Sprintf("%d", limiterContext.Remaining))
		c.Header("X-RateLimit-Reset", fmt.Sprintf("%d", limiterContext.Reset))

		if limiterContext.Reached {
			c.JSON(http.StatusTooManyRequests, gin.H{"error": i18n.Translate("rate limit exceeded")})
			c.Abort()
			return
		}

		c.Next()
	}
}

var errorLogBufPool = sync.Pool{
	New: func() interface{} {
		return bytes.NewBuffer(make([]byte, 0, 512))
	},
}

func ServerErrorLogger() gin.HandlerFunc {
	return func(c *gin.Context) {
		start := time.Now()
		buf := errorLogBufPool.Get().(*bytes.Buffer)
		buf.Reset()
		blw := &responseBodyWriter{body: buf, ResponseWriter: c.Writer}
		origWriter := c.Writer
		c.Writer = blw

		c.Next()

		if c.Writer.Status() >= http.StatusInternalServerError {
			log.Printf(
				"HTTP %d %s %s ip=%s duration=%s errors=%q response=%q",
				c.Writer.Status(),
				c.Request.Method,
				c.Request.URL.Path,
				c.ClientIP(),
				time.Since(start).Truncate(time.Millisecond),
				c.Errors.ByType(gin.ErrorTypeAny).String(),
				strings.TrimSpace(buf.String()),
			)
		}
		c.Writer = origWriter
		buf.Reset()
		errorLogBufPool.Put(buf)
	}
}

func PanicRecovery() gin.HandlerFunc {
	return gin.CustomRecovery(func(c *gin.Context, recovered interface{}) {
		log.Printf(
			"panic recovered method=%s path=%s ip=%s error=%v\n%s",
			c.Request.Method,
			c.Request.URL.Path,
			c.ClientIP(),
			recovered,
			debug.Stack(),
		)
		c.AbortWithStatusJSON(http.StatusInternalServerError, gin.H{"error": i18n.Translate("internal server error")})
	})
}

func Cors(CORSOrigins string) gin.HandlerFunc {
	allowedOrigins := make([]string, 0)
	allowAll := false
	for _, part := range strings.Split(CORSOrigins, ",") {
		origin := strings.TrimSpace(part)
		if origin == "" {
			continue
		}
		if origin == "*" {
			allowAll = true
			continue
		}
		allowedOrigins = append(allowedOrigins, origin)
	}

	return func(c *gin.Context) {
		requestOrigin := strings.TrimSpace(c.GetHeader("Origin"))
		allowOrigin := ""

		if requestOrigin == "" {
			// No Origin header: preserve a configured origin for non-browser
			// clients/tests instead of emitting a credentials-unsafe "*".
			if len(allowedOrigins) > 0 {
				allowOrigin = allowedOrigins[0]
			} else if allowAll {
				allowOrigin = "*"
			}
		} else if allowAll {
			// Echo the concrete origin because credentials are allowed; "*"
			// is invalid with Access-Control-Allow-Credentials: true.
			allowOrigin = requestOrigin
		} else {
			for _, origin := range allowedOrigins {
				if origin == requestOrigin {
					allowOrigin = requestOrigin
					break
				}
			}
		}

		if allowOrigin != "" {
			c.Writer.Header().Set("Access-Control-Allow-Origin", allowOrigin)
			if allowOrigin != "*" {
				c.Writer.Header().Set("Access-Control-Allow-Credentials", "true")
			}
			c.Writer.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			c.Writer.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
			c.Writer.Header().Add("Vary", "Origin")
		}

		if c.Request.Method == "OPTIONS" {
			c.AbortWithStatus(204)
			return
		}

		c.Next()
	}
}

func LocalhostOnly() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !isLoopbackRequest(c) {
			c.AbortWithStatus(http.StatusForbidden)
			return
		}
		c.Next()
	}
}

func isLoopbackRequest(c *gin.Context) bool {
	if strings.TrimSpace(c.GetHeader("X-Forwarded-For")) != "" ||
		strings.TrimSpace(c.GetHeader("X-Real-IP")) != "" ||
		strings.TrimSpace(c.GetHeader("Forwarded")) != "" {
		return false
	}
	host, _, err := net.SplitHostPort(strings.TrimSpace(c.Request.RemoteAddr))
	if err != nil {
		host = strings.TrimSpace(c.Request.RemoteAddr)
	}
	remoteIP := net.ParseIP(strings.Trim(host, "[]"))
	if remoteIP == nil || !remoteIP.IsLoopback() {
		return false
	}
	clientIP := net.ParseIP(strings.TrimSpace(c.ClientIP()))
	return clientIP != nil && clientIP.IsLoopback()
}
