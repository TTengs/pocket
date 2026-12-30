// Package auth lets requests through only for allowed Spotify users.
//
// The browser sends its Spotify access token (from the PKCE login) as a Bearer token. The token is
// checked by asking Spotify who it belongs to (GET /v1/me), and the user id is compared with an
// allowlist. Results are cached briefly so not every request reaches Spotify.
package auth

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"
)

const (
	DefaultMeURL = "https://api.spotify.com/v1/me"
	// Cache lifetimes; Spotify tokens live for an hour.
	validTTL   = 5 * time.Minute
	invalidTTL = time.Minute
	maxEntries = 1000
)

var (
	ErrNoToken      = errors.New("missing bearer token")
	ErrInvalidToken = errors.New("invalid Spotify token")
	ErrForbidden    = errors.New("Spotify user is not allowed")
)

type ctxKey struct{}

// UserID returns the Spotify user id of an authenticated request.
func UserID(ctx context.Context) string {
	id, _ := ctx.Value(ctxKey{}).(string)
	return id
}

type entry struct {
	userID  string
	err     error
	expires time.Time
}

// Verifier resolves Spotify access tokens to allowed user ids.
type Verifier struct {
	MeURL  string
	Client *http.Client
	Now    func() time.Time

	allowed map[string]bool
	mu      sync.Mutex
	cache   map[[32]byte]entry
}

// NewVerifier allows the given Spotify user ids. With none, every request is refused.
func NewVerifier(allowedUserIDs []string) *Verifier {
	allowed := map[string]bool{}
	for _, id := range allowedUserIDs {
		if id = strings.TrimSpace(id); id != "" {
			allowed[id] = true
		}
	}
	return &Verifier{
		MeURL:   DefaultMeURL,
		Client:  &http.Client{Timeout: 10 * time.Second},
		Now:     time.Now,
		allowed: allowed,
		cache:   map[[32]byte]entry{},
	}
}

// AllowedCount is the number of allowed users.
func (v *Verifier) AllowedCount() int {
	return len(v.allowed)
}

// Verify returns the user id of an allowed token, or ErrInvalidToken / ErrForbidden.
func (v *Verifier) Verify(ctx context.Context, token string) (string, error) {
	if token == "" {
		return "", ErrNoToken
	}
	key := sha256.Sum256([]byte(token))
	now := v.Now()

	v.mu.Lock()
	cached, ok := v.cache[key]
	v.mu.Unlock()
	if ok && now.Before(cached.expires) {
		return cached.userID, cached.err
	}

	userID, err := v.lookup(ctx, token)
	if err != nil && !errors.Is(err, ErrInvalidToken) {
		// Spotify unreachable or failing: don't cache, let the client retry.
		return "", err
	}
	if err == nil && !v.allowed[userID] {
		err = ErrForbidden
	}
	ttl := validTTL
	if errors.Is(err, ErrInvalidToken) {
		ttl = invalidTTL
	}

	v.mu.Lock()
	if len(v.cache) >= maxEntries {
		for k, e := range v.cache {
			if !now.Before(e.expires) {
				delete(v.cache, k)
			}
		}
		if len(v.cache) >= maxEntries {
			clear(v.cache)
		}
	}
	v.cache[key] = entry{userID: userID, err: err, expires: now.Add(ttl)}
	v.mu.Unlock()
	return userID, err
}

func (v *Verifier) lookup(ctx context.Context, token string) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, v.MeURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	res, err := v.Client.Do(req)
	if err != nil {
		return "", fmt.Errorf("spotify /me: %w", err)
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusBadRequest:
		return "", ErrInvalidToken
	case res.StatusCode != http.StatusOK:
		return "", fmt.Errorf("spotify /me: status %d", res.StatusCode)
	}
	var me struct {
		ID string `json:"id"`
	}
	if err := json.NewDecoder(res.Body).Decode(&me); err != nil {
		return "", fmt.Errorf("spotify /me: %w", err)
	}
	if me.ID == "" {
		return "", ErrInvalidToken
	}
	return me.ID, nil
}

// Middleware rejects requests without an allowed Spotify token: 401 for a missing or invalid
// token, 403 for a user that isn't allowed, 502 when Spotify can't be reached.
func (v *Verifier) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, _ := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		userID, err := v.Verify(r.Context(), strings.TrimSpace(token))
		switch {
		case err == nil:
			next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), ctxKey{}, userID)))
		case errors.Is(err, ErrNoToken), errors.Is(err, ErrInvalidToken):
			w.Header().Set("WWW-Authenticate", `Bearer realm="pocket"`)
			http.Error(w, err.Error(), http.StatusUnauthorized)
		case errors.Is(err, ErrForbidden):
			slog.Warn("refused Spotify user", "user", userID)
			http.Error(w, err.Error(), http.StatusForbidden)
		default:
			slog.Error("verify Spotify token", "err", err)
			http.Error(w, "could not verify Spotify token", http.StatusBadGateway)
		}
	})
}
