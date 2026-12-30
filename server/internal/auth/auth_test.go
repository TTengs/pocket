package auth

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

// fakeSpotify answers /v1/me: "good" belongs to "me", "other" to "someone-else", anything else is
// rejected. "down" makes it fail.
func fakeSpotify(t *testing.T, calls *atomic.Int32) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.Header.Get("Authorization") {
		case "Bearer good":
			_, _ = w.Write([]byte(`{"id":"me","display_name":"Me"}`))
		case "Bearer other":
			_, _ = w.Write([]byte(`{"id":"someone-else"}`))
		case "Bearer down":
			w.WriteHeader(http.StatusServiceUnavailable)
		default:
			w.WriteHeader(http.StatusUnauthorized)
		}
	}))
	t.Cleanup(srv.Close)
	return srv
}

func newVerifier(t *testing.T, calls *atomic.Int32) (*Verifier, *time.Time) {
	v := NewVerifier([]string{" me ", ""})
	v.MeURL = fakeSpotify(t, calls).URL
	now := time.Unix(1_700_000_000, 0)
	v.Now = func() time.Time { return now }
	return v, &now
}

func TestVerify(t *testing.T) {
	var calls atomic.Int32
	v, now := newVerifier(t, &calls)
	ctx := context.Background()

	if id, err := v.Verify(ctx, "good"); err != nil || id != "me" {
		t.Fatalf("good = %q, %v", id, err)
	}
	if _, err := v.Verify(ctx, "other"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("other: %v", err)
	}
	if _, err := v.Verify(ctx, "bad"); !errors.Is(err, ErrInvalidToken) {
		t.Fatalf("bad: %v", err)
	}
	if _, err := v.Verify(ctx, ""); !errors.Is(err, ErrNoToken) {
		t.Fatalf("empty: %v", err)
	}
	if _, err := v.Verify(ctx, "down"); err == nil || errors.Is(err, ErrInvalidToken) {
		t.Fatalf("down: %v", err)
	}

	// Results are cached.
	before := calls.Load()
	_, _ = v.Verify(ctx, "good")
	_, _ = v.Verify(ctx, "other")
	_, _ = v.Verify(ctx, "bad")
	if calls.Load() != before {
		t.Fatalf("expected cached results, got %d new calls", calls.Load()-before)
	}
	// Failures to reach Spotify are not cached.
	_, _ = v.Verify(ctx, "down")
	if calls.Load() != before+1 {
		t.Fatal("expected an outage not to be cached")
	}

	// And expire.
	*now = now.Add(validTTL + time.Second)
	_, _ = v.Verify(ctx, "good")
	if calls.Load() != before+2 {
		t.Fatal("expected cache entry to expire")
	}
}

func TestNoAllowedUsersRefusesEveryone(t *testing.T) {
	var calls atomic.Int32
	v := NewVerifier(nil)
	v.MeURL = fakeSpotify(t, &calls).URL
	if _, err := v.Verify(context.Background(), "good"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("err = %v, want ErrForbidden", err)
	}
}

func TestMiddleware(t *testing.T) {
	var calls atomic.Int32
	v, _ := newVerifier(t, &calls)
	h := v.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(UserID(r.Context())))
	}))

	cases := []struct {
		header string
		status int
	}{
		{"Bearer good", http.StatusOK},
		{"", http.StatusUnauthorized},
		{"Basic good", http.StatusUnauthorized},
		{"Bearer bad", http.StatusUnauthorized},
		{"Bearer other", http.StatusForbidden},
		{"Bearer down", http.StatusBadGateway},
	}
	for _, c := range cases {
		req := httptest.NewRequest(http.MethodGet, "/api/tabs", nil)
		if c.header != "" {
			req.Header.Set("Authorization", c.header)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != c.status {
			t.Errorf("%q: status %d, want %d", c.header, rec.Code, c.status)
		}
		if c.status == http.StatusOK && rec.Body.String() != "me" {
			t.Errorf("user id = %q", rec.Body.String())
		}
	}
}
