// Package api implements the /api endpoints.
package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"os"

	"github.com/TTengs/pocket/server/internal/auth"
	"github.com/TTengs/pocket/server/internal/store"
)

const (
	MaxTabBytes    = 20 << 20
	MaxTimingBytes = 1 << 20
)

// Handler returns the API routes. The tab routes require a library login (see auth).
func Handler(s *store.Store, a *auth.Auth) http.Handler {
	private := http.NewServeMux()
	private.HandleFunc("GET /api/tabs", listTabs(s))
	private.HandleFunc("GET /api/tabs/{name}", getTab(s))
	private.HandleFunc("PUT /api/tabs/{name}", putTab(s))
	private.HandleFunc("DELETE /api/tabs/{name}", deleteTab(s))
	private.HandleFunc("GET /api/tabs/{name}/timing", getTiming(s))
	private.HandleFunc("PUT /api/tabs/{name}/timing", putTiming(s))

	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		_, _ = io.WriteString(w, "ok\n")
	})
	mux.HandleFunc("GET /api/session", a.Session)
	mux.HandleFunc("POST /api/login", a.Login)
	mux.HandleFunc("POST /api/logout", a.Logout)
	mux.Handle("/api/", a.Middleware(private))
	// Rejects cross-site PUT/POST/DELETE (CSRF); the session cookie is also SameSite=Strict.
	return noStore(http.NewCrossOriginProtection().Handler(mux))
}

func noStore(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func listTabs(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, _ *http.Request) {
		tabs, err := s.List()
		if err != nil {
			serverError(w, "list tabs", err)
			return
		}
		writeJSON(w, http.StatusOK, tabs)
	}
}

func getTab(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		serveFile(w, r, s.OpenTab, "application/octet-stream")
	}
}

func getTiming(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		serveFile(w, r, s.OpenTiming, "application/json")
	}
}

func putTab(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		body := http.MaxBytesReader(w, r.Body, MaxTabBytes)
		created, err := s.PutTab(r.PathValue("name"), body)
		writePutResult(w, created, err)
	}
}

func putTiming(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		name := r.PathValue("name")
		if !store.ValidName(name) {
			http.Error(w, store.ErrInvalidName.Error(), http.StatusBadRequest)
			return
		}
		data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, MaxTimingBytes))
		if err != nil {
			writePutResult(w, false, err)
			return
		}
		var timing map[string]json.RawMessage
		if err := json.Unmarshal(data, &timing); err != nil || timing == nil {
			http.Error(w, "timing must be a JSON object", http.StatusBadRequest)
			return
		}
		created, err := s.PutTiming(name, bytes.NewReader(data))
		writePutResult(w, created, err)
	}
}

func deleteTab(s *store.Store) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		err := s.Delete(r.PathValue("name"))
		switch {
		case err == nil:
			w.WriteHeader(http.StatusNoContent)
		case errors.Is(err, store.ErrNotFound):
			http.Error(w, "tab not found", http.StatusNotFound)
		case errors.Is(err, store.ErrInvalidName):
			http.Error(w, err.Error(), http.StatusBadRequest)
		default:
			serverError(w, "delete tab", err)
		}
	}
}

func serveFile(w http.ResponseWriter, r *http.Request, open func(string) (*os.File, error), contentType string) {
	f, err := open(r.PathValue("name"))
	switch {
	case errors.Is(err, store.ErrNotFound):
		http.Error(w, "not found", http.StatusNotFound)
		return
	case errors.Is(err, store.ErrInvalidName):
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	case err != nil:
		serverError(w, "open file", err)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		serverError(w, "stat file", err)
		return
	}
	w.Header().Set("Content-Type", contentType)
	http.ServeContent(w, r, "", info.ModTime(), f)
}

func writePutResult(w http.ResponseWriter, created bool, err error) {
	var tooLarge *http.MaxBytesError
	switch {
	case err == nil && created:
		w.WriteHeader(http.StatusCreated)
	case err == nil:
		w.WriteHeader(http.StatusNoContent)
	case errors.As(err, &tooLarge):
		http.Error(w, "body too large", http.StatusRequestEntityTooLarge)
	case errors.Is(err, store.ErrInvalidName):
		http.Error(w, err.Error(), http.StatusBadRequest)
	default:
		serverError(w, "write file", err)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func serverError(w http.ResponseWriter, what string, err error) {
	slog.Error(what, "err", err)
	http.Error(w, "internal error", http.StatusInternalServerError)
}
