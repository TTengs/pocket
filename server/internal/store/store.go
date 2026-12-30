// Package store keeps tabs and their timing files as plain files in a directory.
//
// A tab named "Artist - Song" is stored as "Artist - Song.gp" (the Guitar Pro bytes, whatever the
// original format) and "Artist - Song.json" (its timing file, optional).
package store

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	tabExt    = ".gp"
	timingExt = ".json"
	maxName   = 200
)

var (
	ErrNotFound    = errors.New("not found")
	ErrInvalidName = errors.New("invalid tab name")
)

// Tab describes a stored tab.
type Tab struct {
	Name      string    `json:"name"`
	Size      int64     `json:"size"`
	UpdatedAt time.Time `json:"updatedAt"`
	HasTiming bool      `json:"hasTiming"`
}

// Store is a directory of tabs. It is safe for concurrent use: writes go through a temporary file
// and an atomic rename.
type Store struct {
	dir string
}

// New creates the directory if needed.
func New(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, fmt.Errorf("create %s: %w", dir, err)
	}
	return &Store{dir: dir}, nil
}

// ValidName reports whether name can be used as a tab name. Names become file names, so path
// separators, control characters, leading dots and overly long names are rejected.
func ValidName(name string) bool {
	if name == "" || len(name) > maxName || !utf8.ValidString(name) {
		return false
	}
	if strings.HasPrefix(name, ".") || strings.TrimSpace(name) != name {
		return false
	}
	for _, r := range name {
		if r == '/' || r == '\\' || r == ':' || unicode.IsControl(r) {
			return false
		}
	}
	return true
}

// List returns all tabs sorted by name (case-insensitive).
func (s *Store) List() ([]Tab, error) {
	entries, err := os.ReadDir(s.dir)
	if err != nil {
		return nil, err
	}
	timings := map[string]bool{}
	for _, e := range entries {
		if name, ok := strings.CutSuffix(e.Name(), timingExt); ok && e.Type().IsRegular() {
			timings[name] = true
		}
	}
	tabs := []Tab{}
	for _, e := range entries {
		name, ok := strings.CutSuffix(e.Name(), tabExt)
		if !ok || !e.Type().IsRegular() || !ValidName(name) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		tabs = append(tabs, Tab{Name: name, Size: info.Size(), UpdatedAt: info.ModTime().UTC(), HasTiming: timings[name]})
	}
	sort.Slice(tabs, func(i, j int) bool {
		a, b := strings.ToLower(tabs[i].Name), strings.ToLower(tabs[j].Name)
		if a == b {
			return tabs[i].Name < tabs[j].Name
		}
		return a < b
	})
	return tabs, nil
}

// OpenTab opens the Guitar Pro file of a tab.
func (s *Store) OpenTab(name string) (*os.File, error) {
	return s.open(name, tabExt)
}

// OpenTiming opens the timing file of a tab.
func (s *Store) OpenTiming(name string) (*os.File, error) {
	return s.open(name, timingExt)
}

// PutTab creates or replaces a tab. It reports whether the tab was created.
func (s *Store) PutTab(name string, r io.Reader) (bool, error) {
	return s.put(name, tabExt, r)
}

// PutTiming creates or replaces the timing file of a tab. The tab itself does not need to exist,
// so timing can be uploaded before or after the tab.
func (s *Store) PutTiming(name string, r io.Reader) (bool, error) {
	return s.put(name, timingExt, r)
}

// Delete removes a tab and its timing file.
func (s *Store) Delete(name string) error {
	if !ValidName(name) {
		return ErrInvalidName
	}
	found := false
	for _, ext := range []string{tabExt, timingExt} {
		err := os.Remove(s.path(name, ext))
		if err == nil {
			found = true
		} else if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
	}
	if !found {
		return ErrNotFound
	}
	return nil
}

func (s *Store) path(name, ext string) string {
	return filepath.Join(s.dir, name+ext)
}

func (s *Store) open(name, ext string) (*os.File, error) {
	if !ValidName(name) {
		return nil, ErrInvalidName
	}
	f, err := os.Open(s.path(name, ext))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, ErrNotFound
	}
	return f, err
}

func (s *Store) put(name, ext string, r io.Reader) (created bool, err error) {
	if !ValidName(name) {
		return false, ErrInvalidName
	}
	target := s.path(name, ext)
	_, statErr := os.Stat(target)
	created = errors.Is(statErr, fs.ErrNotExist)

	tmp, err := os.CreateTemp(s.dir, ".upload-*")
	if err != nil {
		return false, err
	}
	defer func() {
		if err != nil {
			_ = os.Remove(tmp.Name())
		}
	}()
	if _, err = io.Copy(tmp, r); err != nil {
		_ = tmp.Close()
		return false, err
	}
	if err = tmp.Sync(); err != nil {
		_ = tmp.Close()
		return false, err
	}
	if err = tmp.Close(); err != nil {
		return false, err
	}
	if err = os.Chmod(tmp.Name(), 0o644); err != nil {
		return false, err
	}
	if err = os.Rename(tmp.Name(), target); err != nil {
		return false, err
	}
	return created, nil
}
