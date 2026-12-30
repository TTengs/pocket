// Command pocket serves the Pocket web app and its API.
//
// Configuration (environment):
//
//	PORT                      port to listen on (default 8080)
//	DATA_DIR                  where tabs are stored (default ./data); mount a volume here
//	POCKET_PASSWORD           password for the tab library (the library is disabled without it)
//	STATIC_DIR                serve the web app from this directory instead of the embedded build
package main

import (
	"context"
	"embed"
	"errors"
	"io/fs"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/TTengs/pocket/server/internal/api"
	"github.com/TTengs/pocket/server/internal/auth"
	"github.com/TTengs/pocket/server/internal/store"
	"github.com/TTengs/pocket/server/internal/web"
)

// The Angular build is copied into web/ before `go build` (see the Dockerfile).
//
//go:embed all:web
var embedded embed.FS

func main() {
	if err := run(); err != nil {
		slog.Error("server failed", "err", err)
		os.Exit(1)
	}
}

func run() error {
	port := env("PORT", "8080")
	dataDir := env("DATA_DIR", "data")

	tabs, err := store.New(filepath.Join(dataDir, "tabs"))
	if err != nil {
		return err
	}
	library := auth.New(os.Getenv("POCKET_PASSWORD"))
	if !library.Enabled() {
		slog.Warn("POCKET_PASSWORD is empty; the tab library is disabled")
	}

	static, err := staticFS()
	if err != nil {
		return err
	}

	mux := http.NewServeMux()
	mux.Handle("/api/", api.Handler(tabs, library))
	mux.Handle("/", web.Handler(static))

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           securityHeaders(mux),
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       2 * time.Minute,
		WriteTimeout:      2 * time.Minute,
		IdleTimeout:       2 * time.Minute,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	errs := make(chan error, 1)
	go func() {
		slog.Info("listening", "addr", srv.Addr, "data", dataDir)
		errs <- srv.ListenAndServe()
	}()
	select {
	case err := <-errs:
		return err
	case <-ctx.Done():
	}
	shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdown); err != nil && !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func staticFS() (fs.FS, error) {
	if dir := os.Getenv("STATIC_DIR"); dir != "" {
		root := os.DirFS(dir)
		if !web.HasIndex(root) {
			slog.Warn("STATIC_DIR has no index.html", "dir", dir)
		}
		return root, nil
	}
	root, err := fs.Sub(embedded, "web")
	if err != nil {
		return nil, err
	}
	if !web.HasIndex(root) {
		slog.Warn("no embedded web app; build the frontend into server/web or set STATIC_DIR")
	}
	return root, nil
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		next.ServeHTTP(w, r)
	})
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
