package main

import (
	"context"
	"fmt"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/4xmen/payambar/internal/auth"
	"github.com/4xmen/payambar/internal/db"
	"github.com/4xmen/payambar/internal/handlers"
	"github.com/4xmen/payambar/internal/middlewares"
	"github.com/4xmen/payambar/internal/push"
	turnserver "github.com/4xmen/payambar/internal/turn"
	"github.com/4xmen/payambar/internal/ws"
	"github.com/4xmen/payambar/pkg/config"
	"github.com/gin-gonic/gin"
	"github.com/ulule/limiter/v3"
	"github.com/ulule/limiter/v3/drivers/store/memory"
)

func RunServer(cfg *config.Config) error {
	// Ensure data directories exist
	if err := os.MkdirAll(cfg.FileStoragePath, 0755); err != nil {
		return fmt.Errorf("failed to create file storage directory: %w", err)
	}
	if dbDir := filepath.Dir(cfg.DatabasePath); dbDir != "." && dbDir != "" {
		if err := os.MkdirAll(dbDir, 0755); err != nil {
			return fmt.Errorf("failed to create database directory: %w", err)
		}
	}
	// Initialize database
	database, err := db.New(cfg.DatabasePath)
	if err != nil {
		return fmt.Errorf("failed to initialize database: %w", err)
	}
	defer database.Close()

	// Initialize services
	authSvc := auth.New(database.GetConn(), cfg.JWTSecret)

	// Initialize WebSocket hub
	hub := ws.NewHub(database.GetConn())

	// Initialize embedded TURN server (optional)
	var embeddedTURN *turnserver.Server
	if cfg.TurnEnabled {
		embeddedTURN, err = turnserver.New(turnserver.Config{
			ListenAddress: cfg.TurnListenAddress,
			ListenPort:    cfg.TurnListenPort,
			RelayAddress:  cfg.TurnRelayAddress,
			RelayMinPort:  cfg.TurnRelayMinPort,
			RelayMaxPort:  cfg.TurnRelayMaxPort,
			Realm:         cfg.TurnRealm,
			ExternalIP:    cfg.TurnExternalIP,
			Username:      cfg.TurnUsername,
			Password:      cfg.TurnPassword,
			Secret:        cfg.TurnSecret,
		})
		if err != nil {
			return fmt.Errorf("failed to initialize embedded TURN server: %w", err)
		}
		if err := embeddedTURN.Start(); err != nil {
			return fmt.Errorf("failed to start embedded TURN server: %w", err)
		}
		log.Printf("Embedded TURN server listening on %s:%d (relay range %d-%d)", cfg.TurnListenAddress, cfg.TurnListenPort, cfg.TurnRelayMinPort, cfg.TurnRelayMaxPort)
	}

	// Initialize push notifier (only if VAPID keys are configured)
	var pushNotifier *push.Notifier
	if cfg.VAPIDPublicKey != "" && cfg.VAPIDPrivateKey != "" {
		pushNotifier = push.NewNotifier(database.GetConn(), cfg.VAPIDPublicKey, cfg.VAPIDPrivateKey)
		hub.SetPushNotifier(pushNotifier)
		log.Println("Web Push notifications enabled")
	} else {
		log.Println("Web Push notifications disabled (no VAPID keys configured)")
	}

	go hub.Run()

	// Initialize handlers
	authHandler := handlers.NewAuthHandler(authSvc)
	turnServerURL := cfg.TurnServer
	if turnServerURL == "" && cfg.TurnEnabled {
		host := cfg.TurnAdvertisedHost
		if host == "" {
			host = cfg.TurnExternalIP
		}
		if host == "" || host == "0.0.0.0" || host == "::" {
			host = cfg.TurnListenAddress
		}
		if host == "0.0.0.0" || host == "::" || host == "" {
			if ip, err := turnserver.FirstNonLoopbackIPv4(); err == nil {
				host = ip.String()
			}
		}
		if host != "" {
			turnServerURL = fmt.Sprintf("turn:%s:%d", host, cfg.TurnListenPort)
		}
	}

	msgHandler := handlers.NewMessageHandler(database.GetConn(), hub, cfg.FileStoragePath, cfg.MaxUploadSize, cfg.StunServers, turnServerURL, cfg.TurnUsername, cfg.TurnPassword, pushNotifier)
	turnSecret := cfg.TurnSecret
	if turnSecret == "" && cfg.TurnEnabled {
		turnSecret = cfg.TurnPassword
	}
	if turnSecret != "" {
		msgHandler.ConfigureTurnREST(turnSecret, cfg.TurnCredentialTTL)
	}

	// Setup router
	if cfg.Environment == "production" {
		gin.SetMode(gin.ReleaseMode)
	}

	router := gin.New()
	router.SetTrustedProxies(cfg.TrustedProxies)
	router.Use(middlewares.ServerErrorLogger())
	router.Use(gin.Logger())
	router.Use(middlewares.PanicRecovery())
	router.Use(middlewares.Cors(cfg.CORSOrigins))
	router.Use(middlewares.Gzip())
	router.Use(middlewares.Firewall())
	router.MaxMultipartMemory = cfg.MaxUploadSize

	// Public endpoints
	api := router.Group("/api")
	{
		loginLimiter := limiter.New(memory.NewStore(), limiter.Rate{Period: time.Minute, Limit: 5})
		registerLimiter := limiter.New(memory.NewStore(), limiter.Rate{Period: time.Minute, Limit: 2})

		// Auth endpoints
		api.POST("/auth/register", middlewares.RateLimitMiddleware(registerLimiter), authHandler.Register)
		api.POST("/auth/login", middlewares.RateLimitMiddleware(loginLimiter), authHandler.Login)

		// Public profile endpoint
		api.GET("/users/:username", msgHandler.GetUserProfile)

		// Push VAPID key (public)
		api.GET("/push/vapid-key", msgHandler.GetVAPIDKey)

		// Version endpoint (public)
		api.GET("/version", func(c *gin.Context) {
			c.JSON(200, gin.H{"version": Version, "max_upload_size": cfg.MaxUploadSize})
		})

		api.POST("/calls/decline", func(c *gin.Context) {
			var req struct {
				Token string `json:"token" binding:"required"`
			}
			if err := c.ShouldBindJSON(&req); err != nil {
				c.JSON(http.StatusBadRequest, gin.H{"error": __("invalid request")})
				return
			}
			if !hub.DeclineCallByToken(req.Token) {
				c.JSON(http.StatusNotFound, gin.H{"error": __("not found")})
				return
			}
			c.JSON(http.StatusOK, gin.H{"status": "declined"})
		})
	}

	// Protected endpoints
	protected := api.Group("")
	protected.Use(authHandler.AuthMiddleware())
	{
		// Messages
		protected.GET("/messages", msgHandler.GetConversation)
		protected.GET("/conversations", msgHandler.GetConversations)
		protected.POST("/keys/devices", msgHandler.UpsertDeviceKey)
		protected.GET("/keys/devices/self", msgHandler.GetMyDeviceKeys)
		protected.GET("/keys/users/:id/devices", msgHandler.GetUserDeviceKeys)
		protected.GET("/users", msgHandler.GetUsers)
		protected.POST("/conversations", msgHandler.CreateConversation)
		protected.DELETE("/conversations/:id", msgHandler.DeleteConversation)
		protected.PUT("/messages/:id/delivered", msgHandler.MarkAsDelivered)
		protected.PUT("/messages/:id/read", msgHandler.MarkAsRead)
		protected.PUT("/users/:id/read", msgHandler.MarkConversationAsRead)
		protected.DELETE("/messages/:id", msgHandler.DeleteMessage)
		protected.POST("/messages/:id/reactions", msgHandler.ToggleReaction)
		protected.POST("/upload", msgHandler.UploadFile)

		// Profile
		protected.GET("/profile", msgHandler.GetMyProfile)
		protected.PUT("/profile", msgHandler.UpdateProfile)
		protected.POST("/profile/avatar", msgHandler.UploadAvatar)
		protected.DELETE("/profile", msgHandler.DeleteAccount)

		// WebRTC
		protected.GET("/webrtc/config", msgHandler.GetWebRTCConfig)

		// Push notifications
		protected.POST("/push/subscribe", msgHandler.SubscribePush)
		protected.DELETE("/push/subscribe", msgHandler.UnsubscribePush)
	}

	// Serve uploaded files from configured storage path
	filesGroup := router.Group("/api/files")
	filesGroup.Use(func(c *gin.Context) {
		if c.Request.Method == http.MethodGet || c.Request.Method == http.MethodHead {
			c.Header("Cache-Control", "public, max-age=31536000, immutable")
		}
		c.Next()
	})
	filesGroup.Static("", cfg.FileStoragePath)

	// WebSocket endpoint
	router.GET("/ws", authHandler.AuthMiddleware(), hub.HandleWebSocket)

	// Health check
	router.GET("/health", func(c *gin.Context) {
		c.JSON(200, gin.H{"status": "ok"})
	})

	router.GET("/status", handlers.NewStatusHandler(database.GetConn(), cfg).Handle)
	// Serve embedded static files
	serveStatics(router)

	// Start server
	addr := fmt.Sprintf("0.0.0.0:%s", cfg.Port)
	log.Printf("Payambar %s starting on %s", Version, addr)

	srv := &http.Server{
		Addr:              addr,
		Handler:           router,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    1 << 20, // 1MB
	}

	// Setup graceful shutdown
	sigint := make(chan os.Signal, 1)
	signal.Notify(sigint, os.Interrupt, syscall.SIGTERM)

	serverErr := make(chan error, 1)
	go func() {
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			serverErr <- err
		}
	}()

	select {
	case err := <-serverErr:
		return err
	case <-sigint:
		log.Println("\nShutting down gracefully...")
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()

		if embeddedTURN != nil {
			if err := embeddedTURN.Close(); err != nil {
				log.Printf("Failed to shutdown embedded TURN server: %v", err)
			}
		}

		if err := srv.Shutdown(ctx); err != nil {
			log.Printf("Server shutdown error: %v", err)
			return err
		}
	}

	return nil
}

func serveStatics(router *gin.Engine) {
	router.GET("/favicon.svg", serveIcon("favicon.svg", "image/svg+xml"))
	router.GET("/favicon.ico", serveIcon("favicon.ico", "image/x-icon"))
	router.GET("/favicon-96.png", serveIcon("favicon-96.png", "image/png"))
	router.GET("/favicon-192.png", serveIcon("favicon-192.png", "image/png"))
	router.GET("/favicon-512.png", serveIcon("favicon-512.png", "image/png"))
	router.GET("/favicon-maskable-192.png", serveIcon("favicon-maskable-192.png", "image/png"))
	router.GET("/favicon-maskable-512.png", serveIcon("favicon-maskable-512.png", "image/png"))
	router.GET("/apple-touch-icon.png", serveIcon("apple-touch-icon.png", "image/png"))
	router.GET("/screenshot-540.png", serveIcon("screenshot-540.png", "image/png"))
	router.GET("/screenshot-1280.png", serveIcon("screenshot-1280.png", "image/png"))

	// Serve manifest.json
	router.GET("/manifest.json", func(c *gin.Context) {
		data, err := fs.ReadFile(staticFS, "static/manifest.json")
		if err != nil {
			c.JSON(404, gin.H{"error": __("not found")})
			return
		}
		c.Header("Cache-Control", "no-cache")
		c.Data(http.StatusOK, "application/json", data)
	})

	// Serve service worker
	router.GET("/sw.js", func(c *gin.Context) {
		data, err := fs.ReadFile(staticFS, "static/sw.js")
		if err != nil {
			c.JSON(404, gin.H{"error": __("not found")})
			return
		}
		c.Header("Cache-Control", "no-cache, no-store, must-revalidate")
		c.Header("Service-Worker-Allowed", "/")
		c.Data(http.StatusOK, "application/javascript", data)
	})

	// Serve fonts
	router.GET("/fonts/*filepath", func(c *gin.Context) {
		file := strings.TrimPrefix(c.Param("filepath"), "/")
		data, err := fs.ReadFile(staticFS, path.Join("static/fonts", file))
		if err != nil {
			c.JSON(404, gin.H{"error": __("not found")})
			return
		}
		c.Header("Cache-Control", "public, max-age=31536000, immutable")
		c.Data(http.StatusOK, "font/woff2", data)
	})

	// Serve frontend assets (Vite / bundler outputs)
	router.GET("/assets/*filepath", func(c *gin.Context) {
		file := strings.TrimPrefix(c.Param("filepath"), "/")
		data, err := fs.ReadFile(staticFS, path.Join("static/assets", file))
		if err != nil {
			c.JSON(404, gin.H{"error": __("not found")})
			return
		}
		c.Header("Cache-Control", "public, max-age=31536000, immutable")
		ext := strings.ToLower(path.Ext(file))
		switch ext {
		case ".js":
			c.Data(http.StatusOK, "application/javascript; charset=utf-8", data)
		case ".css":
			c.Data(http.StatusOK, "text/css; charset=utf-8", data)
		case ".woff2":
			c.Data(http.StatusOK, "font/woff2", data)
		case ".woff":
			c.Data(http.StatusOK, "font/woff", data)
		case ".svg":
			c.Data(http.StatusOK, "image/svg+xml", data)
		case ".png":
			c.Data(http.StatusOK, "image/png", data)
		default:
			c.Data(http.StatusOK, "application/octet-stream", data)
		}
	})

	router.GET("/", serveIndexHTML)
	router.HEAD("/", serveIndexHTML)
	router.GET("/index.html", serveIndexHTML)
	router.HEAD("/index.html", serveIndexHTML)

	router.NoRoute(func(c *gin.Context) {
		if !shouldServeSPA(c) {
			c.JSON(http.StatusNotFound, gin.H{"error": __("not found")})
			return
		}
		serveIndexHTML(c)
	})
}

func serveIndexHTML(c *gin.Context) {
	data, err := fs.ReadFile(staticFS, "static/index.html")
	if err != nil {
		c.JSON(404, gin.H{"error": __("not found")})
		return
	}
	c.Header("Cache-Control", "no-cache, no-store, must-revalidate")
	c.Data(http.StatusOK, "text/html; charset=utf-8", data)
}

// Serve PWA icons
func serveIcon(filename string, mimeType string) gin.HandlerFunc {
	return func(c *gin.Context) {
		data, err := fs.ReadFile(staticFS, "static/"+filename)
		if err != nil {
			c.JSON(404, gin.H{"error": __("not found")})
			return
		}
		c.Header("Cache-Control", "public, max-age=31536000, immutable")
		c.Data(http.StatusOK, mimeType, data)
	}
}
func shouldServeSPA(c *gin.Context) bool {
	if c.Request.Method != http.MethodGet && c.Request.Method != http.MethodHead {
		return false
	}

	accept := c.GetHeader("Accept")
	if !strings.Contains(accept, "text/html") {
		return false
	}

	reqPath := c.Request.URL.Path
	if reqPath == "" {
		return false
	}

	// Do not SPA-fallback unknown file-like paths (common scanner probes).
	if ext := strings.ToLower(path.Ext(reqPath)); ext != "" {
		return false
	}

	return true
}
