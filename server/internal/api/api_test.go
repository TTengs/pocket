package api

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/TTengs/pocket/server/internal/auth"
	"github.com/TTengs/pocket/server/internal/store"
)

func newServer(t *testing.T) *httptest.Server {
	t.Helper()
	spotify := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") == "Bearer good" {
			_, _ = w.Write([]byte(`{"id":"me"}`))
			return
		}
		w.WriteHeader(http.StatusUnauthorized)
	}))
	t.Cleanup(spotify.Close)
	verifier := auth.NewVerifier([]string{"me"})
	verifier.MeURL = spotify.URL

	s, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(Handler(s, verifier))
	t.Cleanup(srv.Close)
	return srv
}

func do(t *testing.T, srv *httptest.Server, method, path, token, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	return res.StatusCode, string(data)
}

func tabPath(name string, suffix string) string {
	return "/api/tabs/" + url.PathEscape(name) + suffix
}

func TestHealthIsPublic(t *testing.T) {
	srv := newServer(t)
	if status, _ := do(t, srv, http.MethodGet, "/api/health", "", ""); status != http.StatusOK {
		t.Fatalf("health = %d", status)
	}
}

func TestRequiresAuth(t *testing.T) {
	srv := newServer(t)
	for _, path := range []string{"/api/session", "/api/tabs", tabPath("x", ""), tabPath("x", "/timing"), "/api/unknown"} {
		if status, _ := do(t, srv, http.MethodGet, path, "", ""); status != http.StatusUnauthorized {
			t.Errorf("GET %s without token = %d", path, status)
		}
		if status, _ := do(t, srv, http.MethodGet, path, "bad", ""); status != http.StatusUnauthorized {
			t.Errorf("GET %s with bad token = %d", path, status)
		}
	}
}

func TestTabLifecycle(t *testing.T) {
	srv := newServer(t)
	name := "Radiohead - Karma Police"

	if status, body := do(t, srv, http.MethodGet, "/api/session", "good", ""); status != http.StatusOK || !strings.Contains(body, `"me"`) {
		t.Fatalf("session = %d %s", status, body)
	}
	if status, body := do(t, srv, http.MethodGet, "/api/tabs", "good", ""); status != http.StatusOK || strings.TrimSpace(body) != "[]" {
		t.Fatalf("empty list = %d %s", status, body)
	}
	if status, _ := do(t, srv, http.MethodGet, tabPath(name, ""), "good", ""); status != http.StatusNotFound {
		t.Fatalf("missing tab = %d", status)
	}

	if status, _ := do(t, srv, http.MethodPut, tabPath(name, ""), "good", "GP-DATA"); status != http.StatusCreated {
		t.Fatalf("create tab = %d", status)
	}
	if status, _ := do(t, srv, http.MethodPut, tabPath(name, ""), "good", "GP-DATA-2"); status != http.StatusNoContent {
		t.Fatalf("replace tab = %d", status)
	}
	if status, body := do(t, srv, http.MethodGet, tabPath(name, ""), "good", ""); status != http.StatusOK || body != "GP-DATA-2" {
		t.Fatalf("get tab = %d %q", status, body)
	}

	if status, _ := do(t, srv, http.MethodGet, tabPath(name, "/timing"), "good", ""); status != http.StatusNotFound {
		t.Fatalf("missing timing = %d", status)
	}
	if status, _ := do(t, srv, http.MethodPut, tabPath(name, "/timing"), "good", "not json"); status != http.StatusBadRequest {
		t.Fatalf("invalid timing = %d", status)
	}
	if status, _ := do(t, srv, http.MethodPut, tabPath(name, "/timing"), "good", "[1,2]"); status != http.StatusBadRequest {
		t.Fatalf("array timing = %d", status)
	}
	timing := `{"spotify":{"bpmOverride":null,"startOffsetMs":120,"syncPoints":[]}}`
	if status, _ := do(t, srv, http.MethodPut, tabPath(name, "/timing"), "good", timing); status != http.StatusCreated {
		t.Fatalf("put timing = %d", status)
	}
	if status, body := do(t, srv, http.MethodGet, tabPath(name, "/timing"), "good", ""); status != http.StatusOK || body != timing {
		t.Fatalf("get timing = %d %q", status, body)
	}

	status, body := do(t, srv, http.MethodGet, "/api/tabs", "good", "")
	var tabs []store.Tab
	if err := json.Unmarshal([]byte(body), &tabs); err != nil || status != http.StatusOK {
		t.Fatalf("list = %d %s (%v)", status, body, err)
	}
	if len(tabs) != 1 || tabs[0].Name != name || !tabs[0].HasTiming || tabs[0].Size != 9 {
		t.Fatalf("list = %+v", tabs)
	}

	if status, _ := do(t, srv, http.MethodDelete, tabPath(name, ""), "good", ""); status != http.StatusNoContent {
		t.Fatalf("delete = %d", status)
	}
	if status, _ := do(t, srv, http.MethodDelete, tabPath(name, ""), "good", ""); status != http.StatusNotFound {
		t.Fatalf("delete twice = %d", status)
	}
}

func TestRejectsBadNamesAndLargeBodies(t *testing.T) {
	srv := newServer(t)
	for _, name := range []string{"..", ".hidden", "a/b", "a\\b"} {
		status, _ := do(t, srv, http.MethodPut, tabPath(name, ""), "good", "x")
		if status != http.StatusBadRequest && status != http.StatusNotFound && status != http.StatusMovedPermanently {
			t.Errorf("PUT %q = %d", name, status)
		}
	}
	big := strings.Repeat("x", MaxTimingBytes+1)
	if status, _ := do(t, srv, http.MethodPut, tabPath("big", "/timing"), "good", big); status != http.StatusRequestEntityTooLarge {
		t.Errorf("large timing = %d", status)
	}
}
