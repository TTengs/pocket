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

const password = "secret"

func newServer(t *testing.T) *httptest.Server {
	t.Helper()
	s, err := store.New(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(Handler(s, auth.New(password)))
	t.Cleanup(srv.Close)
	return srv
}

// loginCookie logs in and returns the session cookie value.
func loginCookie(t *testing.T, srv *httptest.Server) string {
	t.Helper()
	res, err := srv.Client().Post(srv.URL+"/api/login", "application/json", strings.NewReader(`{"password":"`+password+`"}`))
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	for _, c := range res.Cookies() {
		if c.Name == auth.CookieName {
			return c.Value
		}
	}
	t.Fatalf("login = %d without cookie", res.StatusCode)
	return ""
}

// do sends a request with the session cookie value (if not empty).
func do(t *testing.T, srv *httptest.Server, method, path, session, body string) (int, string) {
	t.Helper()
	req, err := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if session != "" {
		req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: session})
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
	for _, path := range []string{"/api/tabs", tabPath("x", ""), tabPath("x", "/timing"), "/api/unknown"} {
		if status, _ := do(t, srv, http.MethodGet, path, "", ""); status != http.StatusUnauthorized {
			t.Errorf("GET %s without session = %d", path, status)
		}
		if status, _ := do(t, srv, http.MethodGet, path, "bad", ""); status != http.StatusUnauthorized {
			t.Errorf("GET %s with bad session = %d", path, status)
		}
	}
}

func TestTabLifecycle(t *testing.T) {
	srv := newServer(t)
	good := loginCookie(t, srv)
	name := "Radiohead - Karma Police"

	if status, body := do(t, srv, http.MethodGet, "/api/tabs", good, ""); status != http.StatusOK || strings.TrimSpace(body) != "[]" {
		t.Fatalf("empty list = %d %s", status, body)
	}
	if status, _ := do(t, srv, http.MethodGet, tabPath(name, ""), good, ""); status != http.StatusNotFound {
		t.Fatalf("missing tab = %d", status)
	}

	if status, _ := do(t, srv, http.MethodPut, tabPath(name, ""), good, "GP-DATA"); status != http.StatusCreated {
		t.Fatalf("create tab = %d", status)
	}
	if status, _ := do(t, srv, http.MethodPut, tabPath(name, ""), good, "GP-DATA-2"); status != http.StatusNoContent {
		t.Fatalf("replace tab = %d", status)
	}
	if status, body := do(t, srv, http.MethodGet, tabPath(name, ""), good, ""); status != http.StatusOK || body != "GP-DATA-2" {
		t.Fatalf("get tab = %d %q", status, body)
	}

	if status, _ := do(t, srv, http.MethodGet, tabPath(name, "/timing"), good, ""); status != http.StatusNotFound {
		t.Fatalf("missing timing = %d", status)
	}
	if status, _ := do(t, srv, http.MethodPut, tabPath(name, "/timing"), good, "not json"); status != http.StatusBadRequest {
		t.Fatalf("invalid timing = %d", status)
	}
	if status, _ := do(t, srv, http.MethodPut, tabPath(name, "/timing"), good, "[1,2]"); status != http.StatusBadRequest {
		t.Fatalf("array timing = %d", status)
	}
	timing := `{"spotify":{"bpmOverride":null,"startOffsetMs":120,"syncPoints":[]}}`
	if status, _ := do(t, srv, http.MethodPut, tabPath(name, "/timing"), good, timing); status != http.StatusCreated {
		t.Fatalf("put timing = %d", status)
	}
	if status, body := do(t, srv, http.MethodGet, tabPath(name, "/timing"), good, ""); status != http.StatusOK || body != timing {
		t.Fatalf("get timing = %d %q", status, body)
	}

	status, body := do(t, srv, http.MethodGet, "/api/tabs", good, "")
	var tabs []store.Tab
	if err := json.Unmarshal([]byte(body), &tabs); err != nil || status != http.StatusOK {
		t.Fatalf("list = %d %s (%v)", status, body, err)
	}
	if len(tabs) != 1 || tabs[0].Name != name || !tabs[0].HasTiming || tabs[0].Size != 9 {
		t.Fatalf("list = %+v", tabs)
	}

	if status, _ := do(t, srv, http.MethodDelete, tabPath(name, ""), good, ""); status != http.StatusNoContent {
		t.Fatalf("delete = %d", status)
	}
	if status, _ := do(t, srv, http.MethodDelete, tabPath(name, ""), good, ""); status != http.StatusNotFound {
		t.Fatalf("delete twice = %d", status)
	}
}

func TestRejectsBadNamesAndLargeBodies(t *testing.T) {
	srv := newServer(t)
	good := loginCookie(t, srv)
	for _, name := range []string{"..", ".hidden", "a/b", "a\\b"} {
		status, _ := do(t, srv, http.MethodPut, tabPath(name, ""), good, "x")
		if status != http.StatusBadRequest && status != http.StatusNotFound && status != http.StatusMovedPermanently {
			t.Errorf("PUT %q = %d", name, status)
		}
	}
	big := strings.Repeat("x", MaxTimingBytes+1)
	if status, _ := do(t, srv, http.MethodPut, tabPath("big", "/timing"), good, big); status != http.StatusRequestEntityTooLarge {
		t.Errorf("large timing = %d", status)
	}
}

func TestSession(t *testing.T) {
	srv := newServer(t)
	if status, body := do(t, srv, http.MethodGet, "/api/session", "", ""); status != http.StatusOK || strings.TrimSpace(body) != `{"authenticated":false,"enabled":true}` {
		t.Fatalf("logged out session = %d %s", status, body)
	}
	good := loginCookie(t, srv)
	if status, body := do(t, srv, http.MethodGet, "/api/session", good, ""); status != http.StatusOK || strings.TrimSpace(body) != `{"authenticated":true,"enabled":true}` {
		t.Fatalf("logged in session = %d %s", status, body)
	}
	if status, _ := do(t, srv, http.MethodPost, "/api/login", "", `{"password":"wrong"}`); status != http.StatusUnauthorized {
		t.Fatalf("wrong password = %d", status)
	}
}

func TestRejectsCrossSiteWrites(t *testing.T) {
	srv := newServer(t)
	good := loginCookie(t, srv)
	req, _ := http.NewRequest(http.MethodPut, srv.URL+tabPath("x", ""), strings.NewReader("GP"))
	req.AddCookie(&http.Cookie{Name: auth.CookieName, Value: good})
	req.Header.Set("Sec-Fetch-Site", "cross-site")
	res, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-site PUT = %d", res.StatusCode)
	}
}
