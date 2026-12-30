package auth

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func newAuth(password string) (*Auth, *clock) {
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	a := New(password)
	a.Now = c.now
	return a, c
}

func TestPasswordAndTokens(t *testing.T) {
	a, c := newAuth("correct horse")
	if !a.Enabled() || !a.CheckPassword("correct horse") || a.CheckPassword("wrong") || a.CheckPassword("") {
		t.Fatal("password check")
	}
	token := a.NewToken()
	if !a.Valid(token) {
		t.Fatal("fresh token invalid")
	}
	for _, bad := range []string{"", "x", token + "x", "9999999999." + strings.Split(token, ".")[1]} {
		if a.Valid(bad) {
			t.Errorf("Valid(%q)", bad)
		}
	}
	if other, _ := newAuth("other"); other.Valid(token) {
		t.Error("token valid with another password")
	}
	c.t = c.t.Add(SessionTTL + time.Second)
	if a.Valid(token) {
		t.Error("expired token valid")
	}
}

func TestDisabled(t *testing.T) {
	a, _ := newAuth("")
	if a.Enabled() || a.CheckPassword("") || a.Valid(a.NewToken()) {
		t.Fatal("empty password must disable the library")
	}
	w := httptest.NewRecorder()
	a.Login(w, httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(`{"password":""}`)))
	if w.Code != http.StatusServiceUnavailable {
		t.Fatalf("login = %d", w.Code)
	}
}

func login(a *Auth, password string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	a.Login(w, httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(`{"password":"`+password+`"}`)))
	return w
}

func TestLoginSetsCookieAndMiddleware(t *testing.T) {
	a, _ := newAuth("pw")
	protected := a.Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusTeapot)
	}))

	w := login(a, "pw")
	if w.Code != http.StatusNoContent {
		t.Fatalf("login = %d", w.Code)
	}
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || cookies[0].Name != CookieName || !cookies[0].HttpOnly || cookies[0].SameSite != http.SameSiteStrictMode || cookies[0].Path != "/api" {
		t.Fatalf("cookie = %+v", cookies)
	}

	req := httptest.NewRequest(http.MethodGet, "/api/tabs", nil)
	w = httptest.NewRecorder()
	protected.ServeHTTP(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("without cookie = %d", w.Code)
	}
	req.AddCookie(cookies[0])
	w = httptest.NewRecorder()
	protected.ServeHTTP(w, req)
	if w.Code != http.StatusTeapot {
		t.Fatalf("with cookie = %d", w.Code)
	}
}

func TestSecureCookieBehindTLSProxy(t *testing.T) {
	a, _ := newAuth("pw")
	req := httptest.NewRequest(http.MethodPost, "/api/login", strings.NewReader(`{"password":"pw"}`))
	req.Header.Set("X-Forwarded-Proto", "https")
	w := httptest.NewRecorder()
	a.Login(w, req)
	if c := w.Result().Cookies(); len(c) != 1 || !c[0].Secure {
		t.Fatalf("cookie = %+v", c)
	}
}

func TestLoginRateLimit(t *testing.T) {
	a, c := newAuth("pw")
	for i := range maxFailures {
		if w := login(a, "wrong"); w.Code != http.StatusUnauthorized {
			t.Fatalf("attempt %d = %d", i, w.Code)
		}
	}
	if w := login(a, "pw"); w.Code != http.StatusTooManyRequests {
		t.Fatalf("over the limit = %d", w.Code)
	}
	c.t = c.t.Add(failureRefill)
	if w := login(a, "pw"); w.Code != http.StatusNoContent {
		t.Fatalf("after refill = %d", w.Code)
	}
}
