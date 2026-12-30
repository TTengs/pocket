// Package auth protects the library with a password. Logging in sets a signed, HttpOnly session
// cookie, so it works in any browser (also where Spotify can't play, such as iPadOS).
package auth

import (
	"crypto/hmac"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	// CookieName is the session cookie. It is only sent to /api.
	CookieName = "pocket_session"
	// SessionTTL is how long a login lasts.
	SessionTTL = 180 * 24 * time.Hour

	// Failed logins are limited globally: a burst of maxFailures, then one per failureRefill.
	maxFailures   = 10
	failureRefill = 10 * time.Second
)

// Auth checks the password and issues and verifies session tokens. Tokens are signed with a key
// derived from the password, so changing the password logs every device out.
type Auth struct {
	password [32]byte
	key      []byte
	// Now is the clock; tests replace it.
	Now func() time.Time

	mu       sync.Mutex
	failures float64
	lastFail time.Time
}

// New returns an Auth for password. With an empty password the library is disabled: every login
// fails and no session is valid.
func New(password string) *Auth {
	a := &Auth{Now: time.Now}
	if password != "" {
		a.password = sha256.Sum256([]byte(password))
		mac := hmac.New(sha256.New, []byte("pocket-session-v1"))
		mac.Write([]byte(password))
		a.key = mac.Sum(nil)
	}
	return a
}

// Enabled reports whether a password is configured.
func (a *Auth) Enabled() bool {
	return a.key != nil
}

// CheckPassword compares in constant time.
func (a *Auth) CheckPassword(password string) bool {
	if !a.Enabled() {
		return false
	}
	sum := sha256.Sum256([]byte(password))
	return subtle.ConstantTimeCompare(sum[:], a.password[:]) == 1
}

// NewToken returns a session token valid for SessionTTL: "<expiry unix>.<signature>".
func (a *Auth) NewToken() string {
	expiry := strconv.FormatInt(a.Now().Add(SessionTTL).Unix(), 10)
	return expiry + "." + a.sign(expiry)
}

// Valid reports whether token was issued by this server (with the current password) and hasn't expired.
func (a *Auth) Valid(token string) bool {
	if !a.Enabled() {
		return false
	}
	expiry, sig, ok := strings.Cut(token, ".")
	if !ok || !hmac.Equal([]byte(sig), []byte(a.sign(expiry))) {
		return false
	}
	unix, err := strconv.ParseInt(expiry, 10, 64)
	return err == nil && a.Now().Before(time.Unix(unix, 0))
}

func (a *Auth) sign(s string) string {
	mac := hmac.New(sha256.New, a.key)
	mac.Write([]byte(s))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// Authenticated reports whether the request carries a valid session cookie.
func (a *Auth) Authenticated(r *http.Request) bool {
	c, err := r.Cookie(CookieName)
	return err == nil && a.Valid(c.Value)
}

// allowAttempt reports whether a login may be tried now (false while too many have failed).
func (a *Auth) allowAttempt() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.refill()
	return a.failures < maxFailures
}

func (a *Auth) recordFailure() {
	a.mu.Lock()
	defer a.mu.Unlock()
	a.refill()
	a.failures++
}

func (a *Auth) refill() {
	now := a.Now()
	if !a.lastFail.IsZero() {
		a.failures -= float64(now.Sub(a.lastFail)) / float64(failureRefill)
		if a.failures < 0 {
			a.failures = 0
		}
	}
	a.lastFail = now
}

// Login handles POST {"password": "..."}: 204 with the session cookie, 401 for a wrong password,
// 429 after too many failures and 503 when no password is configured.
func (a *Auth) Login(w http.ResponseWriter, r *http.Request) {
	if !a.Enabled() {
		writeError(w, http.StatusServiceUnavailable, "the library has no password (set POCKET_PASSWORD)")
		return
	}
	if !a.allowAttempt() {
		w.Header().Set("Retry-After", strconv.Itoa(int(failureRefill/time.Second)))
		writeError(w, http.StatusTooManyRequests, "too many attempts, try again shortly")
		return
	}
	var body struct {
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "expected {\"password\": \"...\"}")
		return
	}
	if !a.CheckPassword(body.Password) {
		a.recordFailure()
		writeError(w, http.StatusUnauthorized, "wrong password")
		return
	}
	a.setCookie(w, r, a.NewToken(), int(SessionTTL/time.Second))
	w.WriteHeader(http.StatusNoContent)
}

// Logout clears the session cookie.
func (a *Auth) Logout(w http.ResponseWriter, r *http.Request) {
	a.setCookie(w, r, "", -1)
	w.WriteHeader(http.StatusNoContent)
}

// Session reports {"enabled": <password configured>, "authenticated": <valid session>}.
func (a *Auth) Session(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]bool{
		"enabled":       a.Enabled(),
		"authenticated": a.Authenticated(r),
	})
}

// Middleware only lets requests with a valid session through (401 otherwise).
func (a *Auth) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !a.Authenticated(r) {
			writeError(w, http.StatusUnauthorized, "log in to the library")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *Auth) setCookie(w http.ResponseWriter, r *http.Request, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name:     CookieName,
		Value:    value,
		Path:     "/api",
		MaxAge:   maxAge,
		HttpOnly: true,
		// Railway terminates TLS in front of the server; locally it runs over plain http.
		Secure:   r.TLS != nil || r.Header.Get("X-Forwarded-Proto") == "https",
		SameSite: http.SameSiteStrictMode,
	})
}

func writeError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": message})
}
