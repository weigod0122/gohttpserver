package server

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/weigod0122/gohttpserver/pkg/config"
	"golang.org/x/text/encoding/simplifiedchinese"
)

func transferServer(t *testing.T) *HTTPStaticServer {
	t.Helper()
	s := NewHTTPStaticServer(t.TempDir())
	s.Upload, s.Delete = true, true
	s.transfers = newTransferLimits(config.Default())
	return s
}

func requestUpload(t *testing.T, dest, name string, data []byte, fields ...string) *http.Request {
	t.Helper()
	var b bytes.Buffer
	m := multipart.NewWriter(&b)
	f, err := m.CreateFormFile("file", name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.Write(data); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < len(fields); i += 2 {
		if err := m.WriteField(fields[i], fields[i+1]); err != nil {
			t.Fatal(err)
		}
	}
	if err := m.Close(); err != nil {
		t.Fatal(err)
	}
	r := httptest.NewRequest("POST", dest, &b)
	r.Header.Set("Content-Type", m.FormDataContentType())
	return r
}

func zipSample(t *testing.T, names ...string) []byte {
	t.Helper()
	var b bytes.Buffer
	zw := zip.NewWriter(&b)
	for _, name := range names {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.HasSuffix(name, "/") {
			if _, err := io.WriteString(w, "sample"); err != nil {
				t.Fatal(err)
			}
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func transferResponse(t *testing.T, s *HTTPStaticServer, req *http.Request, code int) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	s.ServeHTTP(w, req)
	if w.Code != code {
		t.Fatalf("%s %s: expected HTTP %d, got %d %q", req.Method, req.URL, code, w.Code, w.Body.String())
	}
	if req.Method == "POST" || req.Method == "DELETE" {
		var result struct{ Success *bool }
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil || result.Success == nil || *result.Success != (code == 200) {
			t.Fatalf("unexpected mutation response %q", w.Body.String())
		}
	}
	return w
}

func requireContents(t *testing.T, path, want string) {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil || string(data) != want {
		t.Fatalf("%s: got %q %v, want %q", path, data, err, want)
	}
}

func noStagingFiles(t *testing.T, dir string) {
	t.Helper()
	if err := filepath.WalkDir(dir, func(path string, de fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if isUploadStagingFile(de.Name()) {
			t.Errorf("unremoved staging file %s", path)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestExtractPreservesOriginalsAndCleansStaging(t *testing.T) {
	s := transferServer(t)
	writeTestFile(t, filepath.Join(s.Root, "release.zip"), "old archive")
	writeTestFile(t, filepath.Join(s.Root, "index.html"), "old index")
	writeTestFile(t, filepath.Join(s.Root, "existing/file"), "old content")
	for _, tt := range []struct {
		name string
		data []byte
		code int
	}{
		{"invalid", []byte("broken zip"), 400},
		{"overwrite existing", zipSample(t, "aaa.txt", "index.html"), 409},
		{"file over dir", zipSample(t, "aaa.txt", "existing"), 409},
		{"directory over file", zipSample(t, "aaa.txt", "index.html/foo"), 409},
		{"duplicate name", zipSample(t, "aaa.txt", "aaa.txt"), 409},
		{"reserved", zipSample(t, "aaa.txt", ".ghs.yml"), 400},
	} {
		t.Run(tt.name, func(t *testing.T) {
			transferResponse(t, s, requestUpload(t, "/", "release.zip", tt.data, "unzip", "true"), tt.code)
			requireContents(t, filepath.Join(s.Root, "release.zip"), "old archive")
			requireContents(t, filepath.Join(s.Root, "index.html"), "old index")
			requireContents(t, filepath.Join(s.Root, "existing/file"), "old content")
			if _, err := os.Stat(filepath.Join(s.Root, "aaa.txt")); !os.IsNotExist(err) {
				t.Fatalf("first entry survived failed extraction: %v", err)
			}
			noStagingFiles(t, s.Root)
		})
	}
	transferResponse(t, s, requestUpload(t, "/", "release.zip", zipSample(t, "existing/addition"), "unzip", "true"), 200)
	requireContents(t, filepath.Join(s.Root, "existing/addition"), "sample")
	requireContents(t, filepath.Join(s.Root, "release.zip"), "old archive")
	noStagingFiles(t, s.Root)
}

func TestExtractPublishesUnicodeAndIndexesImmediately(t *testing.T) {
	s := transferServer(t)
	gbName, err := simplifiedchinese.GB18030.NewEncoder().String("安装.txt")
	if err != nil {
		t.Fatal(err)
	}
	r := requestUpload(t, "/版本/下载/", "包.zip", zipSample(t, "foo.txt", "空目录/", "说明.md", gbName), "unzip", "true")
	transferResponse(t, s, r, 200)
	for _, name := range []string{"foo.txt", "说明.md", "安装.txt"} {
		requireContents(t, filepath.Join(s.Root, "版本/下载", name), "sample")
	}
	if fi, err := os.Stat(filepath.Join(s.Root, "版本/下载/空目录")); err != nil || !fi.IsDir() {
		t.Fatalf("empty directory %v %v", fi, err)
	}
	if results := s.findIndex("foo", "版本", 10); len(results) != 1 || results[0].Path != "版本/下载/foo.txt" {
		t.Fatalf("search: %v", results)
	}
	noStagingFiles(t, s.Root)
}

func TestExtractCommitRollsBackOnlyCreatedPaths(t *testing.T) {
	dir := t.TempDir()
	writeTestFile(t, filepath.Join(dir, "stage", "source"), "input")
	writeTestFile(t, filepath.Join(dir, "taken"), "existing")
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	err = publishExtraction(t.Context(), root, "stage", []extractedPath{
		{dst: "added", dir: true},
		{src: "source", dst: filepath.Join("added", "file")},
		{src: "source", dst: "taken"},
	})
	if !errors.Is(err, fs.ErrExist) {
		t.Fatalf("expected file conflict, got %v", err)
	}
	requireContents(t, filepath.Join(dir, "taken"), "existing")
	if _, err := root.Lstat("added"); !os.IsNotExist(err) {
		t.Fatal("partial installation left behind")
	}
}

func TestTransferBudgetsAndCancellation(t *testing.T) {
	s := transferServer(t)
	l := s.transfers
	l.uploadBytes = 4
	transferResponse(t, s, requestUpload(t, "/", "a", []byte("12345")), 413)
	transferResponse(t, s, requestUpload(t, "/", "a", []byte("1234")), 200)
	l.uploadBytes = 1 << 20
	l.extractBytes = 5
	transferResponse(t, s, requestUpload(t, "/", "f.zip", zipSample(t, "b"), "unzip", "true"), 413)
	l.extractBytes = 12
	l.archiveFiles = 1
	transferResponse(t, s, requestUpload(t, "/", "f.zip", zipSample(t, "b", "c"), "unzip", "true"), 413)
	l.archiveBytes = 3
	transferResponse(t, s, httptest.NewRequest("GET", "/?op=archive", nil), 413)
	l.archiveBytes = 4
	transferResponse(t, s, httptest.NewRequest("GET", "/?op=archive", nil), 200)

	for slots, r := range map[chan struct{}]*http.Request{
		l.uploads:  requestUpload(t, "/", "b", []byte("sample")),
		l.extracts: requestUpload(t, "/", "f.zip", zipSample(t, "b"), "unzip", "true"),
		l.archives: httptest.NewRequest("GET", "/?op=archive", nil),
	} {
		for admit(slots) {
		}
		transferResponse(t, s, r, 429)
		for len(slots) > 0 {
			<-slots
		}
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	transferResponse(t, s, requestUpload(t, "/", "b", []byte("sample")).WithContext(ctx), 408)
	if _, err := os.Stat(filepath.Join(s.Root, "b")); !os.IsNotExist(err) {
		t.Fatal("failed write persisted")
	}
	noStagingFiles(t, s.Root)
}

func TestArchiveHonorsEveryPolicy(t *testing.T) {
	s := transferServer(t)
	writeTestFile(t, filepath.Join(s.Root, "public/visible.txt"), "test")
	writeTestFile(t, filepath.Join(s.Root, "public/hidden.txt"), "hidden")
	writeTestFile(t, filepath.Join(s.Root, "public", YAMLCONF), "accessTables:\n- regex: hidden\n  allow: false\nupload: false\n")
	writeTestFile(t, filepath.Join(s.Root, uploadStagingPrefix+"pending", "partial"), "partial")
	writeTestFile(t, filepath.Join(s.Root, uploadStagingPrefix+"file"), "partial")
	w := transferResponse(t, s, httptest.NewRequest("GET", "/?op=archive", nil), 200)
	reader, err := zip.NewReader(bytes.NewReader(w.Body.Bytes()), int64(w.Body.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if len(reader.File) != 2 || reader.File[0].Name != "public/" || reader.File[1].Name != "public/visible.txt" {
		t.Fatalf("unexpected archive %#v", reader.File)
	}
	transferResponse(t, s, requestUpload(t, "/", "test.zip", zipSample(t, "public/new"), "unzip", "true"), 403)
	transferResponse(t, s, httptest.NewRequest("DELETE", "/public", nil), 403)
	requireContents(t, filepath.Join(s.Root, "public/hidden.txt"), "hidden")
}

func TestTransferMetadataAndExistingTargets(t *testing.T) {
	s := transferServer(t)
	writeTestFile(t, filepath.Join(s.Root, "LICENSE"), "x")
	writeTestFile(t, filepath.Join(s.Root, "build.v1", "foo"), "file")
	transferResponse(t, s, httptest.NewRequest("POST", "/LICENSE", nil), 409)
	transferResponse(t, s, httptest.NewRequest("POST", "/build.v1", nil), 200)
	transferResponse(t, s, httptest.NewRequest("DELETE", "/", nil), 403)
	transferResponse(t, s, httptest.NewRequest("GET", "/absent?op=info", nil), 404)
	for name, kind := range map[string]string{"LICENSE": "text", "build.v1": "dir"} {
		w := transferResponse(t, s, httptest.NewRequest("GET", "/"+name+"?op=info", nil), 200)
		var info FileJSONInfo
		if err := json.Unmarshal(w.Body.Bytes(), &info); err != nil || info.Type != kind || info.Path != name {
			t.Fatalf("unexpected metadata %q", w.Body.String())
		}
	}
	transferResponse(t, s, httptest.NewRequest("DELETE", "/build.v1", nil), 200)
	if len(s.findIndex("foo", "", 1)) != 0 {
		t.Fatal("stale index")
	}
}

type failedArchiveSink struct{ *httptest.ResponseRecorder }

func (failedArchiveSink) Write([]byte) (int, error) { return 0, io.ErrClosedPipe }

func TestArchiveStreamFailureAbortsAndReleasesSlot(t *testing.T) {
	s := transferServer(t)
	writeTestFile(t, filepath.Join(s.Root, "a.txt"), "hello")
	defer func() {
		if got := recover(); got != http.ErrAbortHandler {
			t.Fatalf("stream error returned normally or unexpected error: %v", got)
		}
		if len(s.transfers.archives) != 0 {
			t.Fatal("archive slot retained")
		}
	}()
	s.ServeHTTP(failedArchiveSink{httptest.NewRecorder()}, httptest.NewRequest("GET", "/?op=archive", nil))
}

func TestConcurrentUnzipRefusesOverwrites(t *testing.T) {
	s := transferServer(t)
	payload := zipSample(t, "dir/a.txt", "dir/b.txt")
	status := make(chan int, 2)
	for range 2 {
		r := requestUpload(t, "/", "example.zip", payload, "unzip", "true")
		go func() {
			w := httptest.NewRecorder()
			s.ServeHTTP(w, r)
			status <- w.Code
		}()
	}
	first, second := <-status, <-status
	if min(first, second) != 200 || max(first, second) != 409 {
		t.Fatalf("concurrent unzip statuses %d,%d", first, second)
	}
	requireContents(t, filepath.Join(s.Root, "dir/a.txt"), "sample")
	requireContents(t, filepath.Join(s.Root, "dir/b.txt"), "sample")
	noStagingFiles(t, s.Root)
}

func TestAbortedWriteLeavesOldVersion(t *testing.T) {
	s := transferServer(t)
	writeTestFile(t, filepath.Join(s.Root, "release"), "published")
	root, err := os.OpenRoot(s.Root)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	reader := &commitBlockingReader{data: []byte("new"), started: make(chan struct{}), release: make(chan struct{})}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- s.writeFile(ctx, root, "release", reader) }()
	select {
	case <-reader.started:
	case err := <-done:
		t.Fatalf("write did not start: %v", err)
	}
	cancel()
	close(reader.release)
	if err := <-done; !errors.Is(err, context.Canceled) {
		t.Fatalf("expected cancellation, got %v", err)
	}
	requireContents(t, filepath.Join(s.Root, "release"), "published")
	noStagingFiles(t, s.Root)
}

func TestUnzipMissingStageUndoReservation(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := publishNewFile(root, "missing", "target"); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("expected missing stage: %v", err)
	}
	if _, err := root.Stat("target"); !os.IsNotExist(err) {
		t.Fatalf("left an empty file: %v", err)
	}
}

func TestTransferTokenAfterFileAndCustomFilename(t *testing.T) {
	s := transferServer(t)
	writeTestFile(t, filepath.Join(s.Root, YAMLCONF), "upload: false\nusers:\n- token: example\n  upload: true\n")
	transferResponse(t, s, requestUpload(t, "/", "foo", []byte("unexpected")), 403)
	transferResponse(t, s, requestUpload(t, "/", "foo", []byte("published"), "token", "example", "filename", "newname.txt"), 200)
	requireContents(t, filepath.Join(s.Root, "newname.txt"), "published")
}
