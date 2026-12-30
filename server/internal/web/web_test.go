package web

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"
)

func TestHandler(t *testing.T) {
	root := fstest.MapFS{
		"index.html":          {Data: []byte("<html>app</html>")},
		"main-ABCD1234.js":    {Data: []byte("js")},
		"favicon.svg":         {Data: []byte("<svg/>")},
		"samples/Tab One.gp":  {Data: []byte("gp")},
		"assets/font/x.woff2": {Data: []byte("font")},
	}
	h := Handler(root)

	cases := []struct {
		method, path string
		status       int
		body         string
		cache        string
	}{
		{"GET", "/", 200, "<html>app</html>", "no-cache"},
		{"GET", "/callback", 200, "<html>app</html>", "no-cache"},
		{"GET", "/callback?code=x", 200, "<html>app</html>", "no-cache"},
		{"GET", "/main-ABCD1234.js", 200, "js", "public, max-age=31536000, immutable"},
		{"GET", "/favicon.svg", 200, "<svg/>", ""},
		{"GET", "/samples/Tab%20One.gp", 200, "gp", ""},
		{"GET", "/missing.js", 404, "", ""},
		{"GET", "/assets", 200, "<html>app</html>", "no-cache"},
		{"HEAD", "/", 200, "", "no-cache"},
		{"POST", "/", 405, "", ""},
	}
	for _, c := range cases {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(c.method, c.path, nil))
		if rec.Code != c.status {
			t.Errorf("%s %s: status %d, want %d", c.method, c.path, rec.Code, c.status)
			continue
		}
		if c.status == http.StatusOK && rec.Body.String() != c.body {
			t.Errorf("%s %s: body %q, want %q", c.method, c.path, rec.Body.String(), c.body)
		}
		if got := rec.Header().Get("Cache-Control"); got != c.cache {
			t.Errorf("%s %s: Cache-Control %q, want %q", c.method, c.path, got, c.cache)
		}
	}
}

func TestIsHashed(t *testing.T) {
	for name, want := range map[string]bool{
		"main-XN2R4N2Z.js":     true,
		"styles-KFDGHPIU.css":  true,
		"chunk-DqUrn-q-.js":    true,
		"/a/chunk-BGAMFweB.js": true,
		"chunk-short.js":       false,
		"alphaTab.mjs":         false,
		"index.html":           false,
		"logo-ABCD1234.svg":    false,
		"My-Song-ABCD1234.js":  false,
	} {
		if got := isHashed(name); got != want {
			t.Errorf("isHashed(%q) = %v, want %v", name, got, want)
		}
	}
}
