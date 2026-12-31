package server

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestIndexActualDiskSpelling(t *testing.T) {
	for _, tc := range []struct{ stored, alternate string }{
		{"Demo", "demo"},
		{"Café", "Cafe\u0301"},
	} {
		t.Run(tc.alternate, func(t *testing.T) {
			s := transferServer(t)
			writeTestFile(t, filepath.Join(s.Root, tc.stored, "report.txt"), "abc")
			writeTestFile(t, filepath.Join(s.Root, tc.stored+".txt"), "12345")
			writeTestFile(t, filepath.Join(s.Root, tc.stored+"2", "next.txt"), "x")
			if err := s.makeIndex(); err != nil {
				t.Fatal(err)
			}

			// Compare to a full reference scan at each step. Linux may store
			// distinct names while macOS can resolve both spellings to one.
			check := func() {
				t.Helper()
				want, err := s.scan(context.Background(), filepath.Clean(s.Root))
				if err != nil {
					t.Fatal(err)
				}
				got := s.snapshot()
				if !slices.Equal(got, want) {
					t.Fatalf("incremental index %+v, disk %+v", got, want)
				}
				var total int64
				for _, item := range want {
					total += item.Size
				}
				w := transferResponse(t, s, httptest.NewRequest("GET", "/?op=info", nil), 200)
				var root FileJSONInfo
				if err := json.Unmarshal(w.Body.Bytes(), &root); err != nil || root.Size != total {
					t.Fatalf("root metadata %s want size %d", w.Body.String(), total)
				}
				if s.historyDirSize("") != total || s.historyDirSize("/") != total {
					t.Errorf("root aliases disagree")
				}
			}
			check()
			transferResponse(t, s, requestUpload(t, "/", tc.alternate+".txt", []byte("newCase")), 200)
			check()
			alias := "/" + url.PathEscape(tc.alternate)
			transferResponse(t, s, requestUpload(t, alias, "example.txt", []byte("abc")), 200)
			check()
			got := listForTest(t, s, alias+"/?json=true&search=example")
			if len(got.Files) != 1 || got.Files[0].Name != "example.txt" {
				t.Fatalf("bad filtered response: %+v", got)
			}
			// On a case-sensitive volume the original directory is independent.
			stored, err := os.Stat(filepath.Join(s.Root, tc.stored))
			if err != nil {
				t.Fatal(err)
			}
			other, err := os.Stat(filepath.Join(s.Root, tc.alternate))
			if err != nil {
				t.Fatal(err)
			}
			size := int64(3)
			if os.SameFile(stored, other) {
				size += 3
			}
			w := transferResponse(t, s, httptest.NewRequest("GET", alias+"?op=info", nil), 200)
			var info FileJSONInfo
			if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil || info.Size != size {
				t.Fatalf("directory metadata %s want size %d", w.Body.String(), size)
			}
			transferResponse(t, s, httptest.NewRequest("DELETE", alias, nil), 200)
			transferResponse(t, s, httptest.NewRequest("DELETE", alias+".txt", nil), 200)
			check()
			if !slices.ContainsFunc(s.snapshot(), func(item IndexFileItem) bool { return strings.HasSuffix(item.Path, "2/next.txt") }) {
				t.Fatal("refresh removed similarly named sibling")
			}
		})
	}
}

func TestCanonicalDirBeforeInitialScan(t *testing.T) {
	s := transferServer(t)
	writeTestFile(t, filepath.Join(s.Root, "Outer", "Inner", "Notes.txt"), "ok")
	if got := s.canonicalDir("."); got != "" {
		t.Fatal(got)
	}
	if got := s.canonicalDir("Outer/Inner/Notes.txt"); got != "Outer/Inner/Notes.txt" {
		t.Fatal(got)
	}
	if _, err := os.Lstat(filepath.Join(s.Root, "outer")); err == nil {
		if got := s.canonicalDir("outer/INNER/new/dir"); got != "Outer/Inner/new/dir" {
			t.Fatal(got)
		}
	}
	if err := os.Symlink("Outer", filepath.Join(s.Root, "link")); err == nil {
		if got := s.canonicalDir("link/INNER/NOTES.txt"); got != "link/INNER/NOTES.txt" {
			t.Fatal(got)
		}
	}
}
