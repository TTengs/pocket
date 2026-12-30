// Package web serves the Angular build as a single-page app.
package web

import (
	"io/fs"
	"net/http"
	"path"
	"regexp"
	"strings"
)

// Handler serves files from root. Paths without a file extension that don't exist get index.html,
// so client-side routes such as /callback work on reload.
func Handler(root fs.FS) http.Handler {
	files := http.FileServerFS(root)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
		if name == "" || name == "index.html" {
			serveIndex(w, r, root)
			return
		}
		if info, err := fs.Stat(root, name); err == nil && !info.IsDir() {
			if isHashed(name) {
				w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			}
			files.ServeHTTP(w, r)
			return
		}
		if path.Ext(name) == "" {
			serveIndex(w, r, root)
			return
		}
		http.NotFound(w, r)
	})
}

// HasIndex reports whether root contains a build (index.html).
func HasIndex(root fs.FS) bool {
	_, err := fs.Stat(root, "index.html")
	return err == nil
}

func serveIndex(w http.ResponseWriter, r *http.Request, root fs.FS) {
	data, err := fs.ReadFile(root, "index.html")
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if r.Method == http.MethodHead {
		return
	}
	_, _ = w.Write(data)
}

// hashedName matches Angular's output bundles such as main-ABCD1234.js, styles-ABCD1234.css and
// chunk-DqUrn-q-.js (lazy chunk hashes may contain lowercase letters, '-' and '_').
var hashedName = regexp.MustCompile(`^[a-z]+-[A-Za-z0-9_-]{8}\.(js|css)$`)

func isHashed(name string) bool {
	return hashedName.MatchString(path.Base(name))
}
