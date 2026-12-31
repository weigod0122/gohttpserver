package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/weigod0122/gohttpserver/pkg/config"
)

func newListHandler(t *testing.T, root, prefix string) http.Handler {
	t.Helper()
	cfg := config.Default()
	cfg.Root, cfg.Prefix, cfg.Upload, cfg.Delete = root, prefix, true, true
	h, err := NewHandler(cfg, BuildInfo{})
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func listForTest(t *testing.T, h http.Handler, url string) directoryResponse {
	t.Helper()
	r := httptest.NewRequest("GET", url, nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	var result directoryResponse
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &result) != nil {
		t.Fatalf("%s got %d %s", url, w.Code, w.Body.String())
	}
	var check struct {
		Auth map[string]bool `json:"auth"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &check); err != nil || !reflect.DeepEqual(check.Auth, map[string]bool{"upload": result.Auth.Upload, "delete": result.Auth.Delete}) {
		t.Fatalf("auth must contain only upload and delete: %v", err)
	}
	return result
}

func TestSearchFiltersBeforePagination(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, YAMLCONF), "users:\n- email: test@example.org\n  token: sample\n  upload: true\n")
	writeTestFile(t, filepath.Join(root, "files", YAMLCONF), "accessTables:\n- regex: '^deny'\n  allow: false\n")
	for i := range 60 {
		for _, prefix := range []string{".hidden", "allow", "deny"} {
			writeTestFile(t, filepath.Join(root, "files", fmt.Sprintf("%s-match-%02d.txt", prefix, i)), "x")
		}
	}
	for _, prefix := range []string{"", "/files"} {
		h := newListHandler(t, root, prefix)
		u := prefix + "/?json=true&search=match"
		first := listForTest(t, h, u)
		next := listForTest(t, h, u+"&offset=50")
		if !first.HasMore || first.NextOffset != 50 || len(first.Files) != 50 || next.HasMore || len(next.Files) != 10 {
			t.Fatalf("page sizes: %d,%d", len(first.Files), len(next.Files))
		}
		for i, f := range append(first.Files, next.Files...) {
			if f.Path != fmt.Sprintf("files/allow-match-%02d.txt", i) || f.Name != f.Path {
				t.Errorf("item %d: %+v", i, f)
			}
		}
		if got := listForTest(t, h, prefix+"/files/?json=true&search=match&hidden=true"); got.Files[0].Name != ".hidden-match-00.txt" {
			t.Errorf("hidden result: %+v", got.Files[0])
		}
		if got := listForTest(t, h, prefix+"/files/?json=true&search=MATCH%20-allow"); len(got.Files) != 0 {
			t.Errorf("exclusion failed: %+v", got.Files[0])
		}
	}
}

func TestMutationSearchAndDirectorySizes(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "build.v1", "before.txt"), "old")
	writeTestFile(t, filepath.Join(root, "build.v1.txt"), "sibling")
	h := newListHandler(t, root, "/files")
	list := func() directoryResponse { return listForTest(t, h, "/files/?json=true") }
	if got := list(); len(got.Files) != 2 || got.Files[0].Size != 3 {
		t.Fatalf("initial sizes %+v", got)
	}
	for _, content := range []string{"hello", "updated text"} {
		var body bytes.Buffer
		form := multipart.NewWriter(&body)
		part, err := form.CreateFormFile("file", "after.txt")
		if err != nil {
			t.Fatal(err)
		}
		part.Write([]byte(content))
		form.Close()
		r := httptest.NewRequest("POST", "/files/build.v1/", &body)
		r.Header.Set("Content-Type", form.FormDataContentType())
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		if got := list().Files[0].Size; got != int64(len(content)+3) {
			t.Fatalf("size %d", got)
		}
	}
	for _, p := range []string{"build.v1/before.txt", "build.v1"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("DELETE", "/files/"+p, nil))
		if w.Code != 200 {
			t.Fatal(w.Code, w.Body.String())
		}
		results := listForTest(t, h, "/files/?json=true&search=txt")
		if p == "build.v1" {
			if len(results.Files) != 1 || results.Files[0].Name != "build.v1.txt" {
				t.Fatal(results)
			}
		} else if len(results.Files) != 2 || results.Files[1].Name != "build.v1/after.txt" {
			t.Fatal(results)
		}
	}
}

func TestDownloadLiteralIndexAndRange(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "中文", "index.html"), "example")
	h := newListHandler(t, root, "/web")
	for _, tc := range []struct {
		method, span, want string
		status             int
	}{
		{"GET", "", "example", 200}, {"HEAD", "", "", 200}, {"GET", "bytes=1-3", "xam", 206},
	} {
		r := httptest.NewRequest(tc.method, "/web/中文/index.html?download=true", nil)
		if tc.span != "" {
			r.Header.Set("Range", tc.span)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		kind, args, err := mime.ParseMediaType(w.Header().Get("Content-Disposition"))
		if err != nil || kind != "attachment" || args["filename"] != "index.html" || w.Code != tc.status || w.Body.String() != tc.want {
			t.Fatalf("%+v: %d %s %v", tc, w.Code, w.Body.String(), w.Header())
		}
	}
}

func TestDirectoryPolicyAndFolding(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "one/two/three/note.txt"), "content")
	writeTestFile(t, filepath.Join(root, "private", YAMLCONF), "delete: false\nupload: false\naccessTables:\n- regex: '^hidden'\n  allow: false\n")
	writeTestFile(t, filepath.Join(root, "private/hidden"), "not listed")
	h := newListHandler(t, root, "")
	if f := listForTest(t, h, "/?json=true").Files[0]; f.Name != "one/two/three" || f.Size != 7 {
		t.Fatal(f)
	}
	if dir := listForTest(t, h, "/private/?json=true"); len(dir.Files) != 0 || dir.Auth.Upload || dir.Auth.Delete {
		t.Fatalf("%+v", dir)
	}
	for _, url := range []string{"/private/.ghs.yml", "/private/hidden?op=info", "/private/hidden?download=true"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", url, nil))
		if w.Code != http.StatusForbidden {
			t.Fatalf("%s: %d", url, w.Code)
		}
	}
}

func TestRefreshSubtreeAndStopIndexer(t *testing.T) {
	s, root := newIndexedTestServer(t)
	writeTestFile(t, filepath.Join(root, "dir-1"), "a")
	writeTestFile(t, filepath.Join(root, "dir.txt"), "b")
	writeTestFile(t, filepath.Join(root, "dir/old"), "c")
	writeTestFile(t, filepath.Join(root, "dir2/e"), "d")
	if err := s.makeIndex(); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(root, "dir/old")); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(root, "dir/new"), "updated")
	s.refreshPath(filepath.Join(root, "dir"))
	files := s.snapshot()
	if !sort.SliceIsSorted(files, func(i, j int) bool { return files[i].Path < files[j].Path }) || len(files) != 4 || files[2].Path != "dir/new" || s.historyDirSize("dir") != 7 {
		t.Fatal(files)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { defer close(done); s.RunIndexer(ctx) }()
	cancel()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("indexer did not stop")
	}
}

func TestPolicyGrantWithMultipartToken(t *testing.T) {
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, YAMLCONF), "upload: false\nusers:\n- email: test@example.org\n  upload: true\n  token: example-token\n")
	h := newListHandler(t, root, "")
	var buf bytes.Buffer
	form := multipart.NewWriter(&buf)
	part, err := form.CreateFormFile("file", "test.txt")
	if err != nil {
		t.Fatal(err)
	}
	part.Write([]byte("token test"))
	form.WriteField("token", "example-token")
	form.Close()
	r := httptest.NewRequest("POST", "/", &buf)
	r.Header.Set("Content-Type", form.FormDataContentType())
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	if w.Code != 200 || strings.Contains(w.Body.String(), root) {
		t.Fatal(w.Code, w.Body.String())
	}
	if files := listForTest(t, h, "/?json=true"); files.Auth.Upload || len(files.Files) != 1 {
		t.Fatal(files)
	}
}

func TestGlobalSearchOrder(t *testing.T) {
	root := t.TempDir()
	for i := range 107 {
		name := filepath.Join(root, fmt.Sprintf("match%d.log", i))
		writeTestFile(t, name, strings.Repeat("x", i+1))
		stamp := time.Unix(100000-int64(i), 0)
		if err := os.Chtimes(name, stamp, stamp); err != nil {
			t.Fatal(err)
		}
	}
	h := newListHandler(t, root, "/files")
	for _, sortQuery := range []string{"sort=size&order=desc", "sort=mtime&order=asc", "sort=name&order=desc"} {
		offset := 0
		for {
			page := listForTest(t, h, fmt.Sprintf("/files/?json=true&search=match&offset=%d&%s", offset, sortQuery))
			for _, item := range page.Files {
				if int(item.Size) != 107-offset {
					t.Fatalf("%s position %d: %+v", sortQuery, offset, item)
				}
				offset++
			}
			if !page.HasMore {
				break
			}
			if page.NextOffset != offset {
				t.Fatalf("offset %d, want %d", page.NextOffset, offset)
			}
		}
		if offset != 107 {
			t.Fatalf("got %d results", offset)
		}
	}
}
