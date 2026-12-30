package store

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestValidName(t *testing.T) {
	valid := []string{"Radiohead - Creep", "Magtens Korridorer – Nordhavn", "a", "AC.DC Back in Black"}
	for _, name := range valid {
		if !ValidName(name) {
			t.Errorf("ValidName(%q) = false, want true", name)
		}
	}
	invalid := []string{"", ".", "..", "../etc/passwd", "a/b", `a\b`, "a:b", ".hidden", " padded", "padded ", "tab\x00", "new\nline", strings.Repeat("x", 201), "\xff"}
	for _, name := range invalid {
		if ValidName(name) {
			t.Errorf("ValidName(%q) = true, want false", name)
		}
	}
}

func TestPutListOpenDelete(t *testing.T) {
	dir := t.TempDir()
	s, err := New(dir)
	if err != nil {
		t.Fatal(err)
	}

	created, err := s.PutTab("b tab", strings.NewReader("gp-bytes"))
	if err != nil || !created {
		t.Fatalf("PutTab = %v, %v; want created", created, err)
	}
	created, err = s.PutTab("b tab", strings.NewReader("gp-bytes-2"))
	if err != nil || created {
		t.Fatalf("PutTab replace = %v, %v; want replaced", created, err)
	}
	if _, err := s.PutTab("A tab", strings.NewReader("x")); err != nil {
		t.Fatal(err)
	}
	if _, err := s.PutTiming("b tab", strings.NewReader("{}")); err != nil {
		t.Fatal(err)
	}
	// Timing without a tab, and stray files, are not listed.
	if _, err := s.PutTiming("orphan", strings.NewReader("{}")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "notes.txt"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}

	tabs, err := s.List()
	if err != nil {
		t.Fatal(err)
	}
	if len(tabs) != 2 || tabs[0].Name != "A tab" || tabs[1].Name != "b tab" {
		t.Fatalf("List = %+v", tabs)
	}
	if tabs[0].HasTiming || !tabs[1].HasTiming || tabs[1].Size != int64(len("gp-bytes-2")) {
		t.Fatalf("List details = %+v", tabs)
	}

	f, err := s.OpenTab("b tab")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := io.ReadAll(f)
	f.Close()
	if string(data) != "gp-bytes-2" {
		t.Fatalf("OpenTab = %q", data)
	}

	if err := s.Delete("b tab"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.OpenTiming("b tab"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("OpenTiming after delete: %v", err)
	}
	if err := s.Delete("b tab"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Delete twice: %v", err)
	}
	if _, err := s.OpenTab("../x"); !errors.Is(err, ErrInvalidName) {
		t.Fatalf("OpenTab traversal: %v", err)
	}

	// No temporary files are left behind.
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), ".upload-") {
			t.Fatalf("leftover temp file %s", e.Name())
		}
	}
}
