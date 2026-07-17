package server

import (
	"bytes"
	"errors"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	gorillacontext "github.com/gorilla/context"
	"github.com/gorilla/mux"
)

type commitBlockingReader struct {
	data    []byte
	sent    bool
	started chan struct{}
	release chan struct{}
}

func (r *commitBlockingReader) Read(p []byte) (int, error) {
	if !r.sent {
		r.sent = true
		n := copy(p, r.data)
		close(r.started)
		return n, nil
	}
	<-r.release
	return 0, io.EOF
}

type failedUploadReader struct{}

func (failedUploadReader) Read([]byte) (int, error) {
	return 0, errors.New("injected upload failure")
}

func newIndexedTestServer(t *testing.T) (*HTTPStaticServer, string) {
	t.Helper()
	root := t.TempDir()
	s := &HTTPStaticServer{
		Root:     filepath.ToSlash(root) + "/",
		dirSizes: make(map[string]int64),
		bufPool: sync.Pool{
			New: func() interface{} { return make([]byte, 32*1024) },
		},
	}
	return s, root
}

func writeTestFile(t *testing.T, name, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(name), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestFindIndexLimitsResultsWithinPrefix(t *testing.T) {
	s, root := newIndexedTestServer(t)
	for i := 0; i < 10; i++ {
		writeTestFile(t, filepath.Join(root, "wanted", "file-"+string(rune('a'+i))+".txt"), "x")
		writeTestFile(t, filepath.Join(root, "outside", "file-"+string(rune('a'+i))+".txt"), "x")
	}
	if err := s.makeIndex(); err != nil {
		t.Fatal(err)
	}

	results := s.findIndex("FILE", "wanted", 3)
	if len(results) != 3 {
		t.Fatalf("got %d results, want 3", len(results))
	}
	for _, result := range results {
		if !strings.HasPrefix(result.Path, "wanted/") {
			t.Fatalf("result escaped prefix: %q", result.Path)
		}
	}
}

func TestMakeIndexReplacesDirectorySizes(t *testing.T) {
	s, root := newIndexedTestServer(t)
	oldFile := filepath.Join(root, "old", "nested", "file.txt")
	writeTestFile(t, oldFile, "12345")
	if err := s.makeIndex(); err != nil {
		t.Fatal(err)
	}
	if got := s.historyDirSize("old"); got != 5 {
		t.Fatalf("old directory size = %d, want 5", got)
	}

	if err := os.RemoveAll(filepath.Join(root, "old")); err != nil {
		t.Fatal(err)
	}
	writeTestFile(t, filepath.Join(root, "new", "file.txt"), "1234567")
	if err := s.makeIndex(); err != nil {
		t.Fatal(err)
	}
	if got := s.historyDirSize("old"); got != 0 {
		t.Fatalf("stale directory size retained: %d", got)
	}
	if got := s.historyDirSize("new"); got != 7 {
		t.Fatalf("new directory size = %d, want 7", got)
	}
}

func TestIndexCanRebuildDuringSearch(t *testing.T) {
	s, root := newIndexedTestServer(t)
	writeTestFile(t, filepath.Join(root, "entry.txt"), "x")

	done := make(chan struct{})
	go func() {
		defer close(done)
		for i := 0; i < 100; i++ {
			if err := s.makeIndex(); err != nil {
				t.Errorf("makeIndex: %v", err)
				return
			}
		}
	}()
	for i := 0; i < 100; i++ {
		_ = s.findIndex("entry", "", 50)
	}
	<-done
}

func TestReadAtMost(t *testing.T) {
	data, err := readAtMost(strings.NewReader("12345"), 5)
	if err != nil || string(data) != "12345" {
		t.Fatalf("readAtMost exact limit = %q, %v", data, err)
	}
	if _, err := readAtMost(strings.NewReader("123456"), 5); err == nil {
		t.Fatal("readAtMost accepted an oversized response")
	}
}

func TestPostWithoutMultipartCreatesDirectory(t *testing.T) {
	s, root := newIndexedTestServer(t)
	s.Upload = true
	req := httptest.NewRequest("POST", "/created", nil)
	req = mux.SetURLVars(req, map[string]string{"path": "created"})
	w := httptest.NewRecorder()

	s.hUploadOrMkdir(w, req)
	if w.Code != 200 {
		t.Fatalf("status = %d, body = %q", w.Code, w.Body.String())
	}
	if info, err := os.Stat(filepath.Join(root, "created")); err != nil || !info.IsDir() {
		t.Fatalf("directory was not created: %v", err)
	}
}

func TestSessionReadsDoNotRetainRequests(t *testing.T) {
	gorillacontext.Purge(0)
	conf := AccessConf{}
	router := mux.NewRouter()
	router.HandleFunc("/", func(w http.ResponseWriter, req *http.Request) {
		_ = conf.canUpload(req)
		_ = conf.canDelete(req)
	})
	for i := 0; i < 1000; i++ {
		router.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/", nil))
	}
	if retained := gorillacontext.Purge(0); retained != 0 {
		t.Fatalf("gorilla/context retained %d completed requests", retained)
	}
}

func TestUploadSpillsLargeFileToDiskAndRemovesTemporaryFile(t *testing.T) {
	s, root := newIndexedTestServer(t)
	s.Upload = true
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	part, err := mw.CreateFormFile("file", "large.bin")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := part.Write(make([]byte, uploadMemoryLimit+1)); err != nil {
		t.Fatal(err)
	}
	if err := mw.Close(); err != nil {
		t.Fatal(err)
	}

	req := httptest.NewRequest(http.MethodPost, "/", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	req = mux.SetURLVars(req, map[string]string{"path": ""})
	w := httptest.NewRecorder()
	s.hUploadOrMkdir(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %q", w.Code, w.Body.String())
	}
	info, err := os.Stat(filepath.Join(root, "large.bin"))
	if err != nil || info.Size() != uploadMemoryLimit+1 {
		t.Fatalf("uploaded file size = %v, err = %v", info, err)
	}
	fileHeader := req.MultipartForm.File["file"][0]
	if file, err := fileHeader.Open(); err == nil {
		file.Close()
		t.Fatal("multipart temporary file still exists after request completed")
	}
}

func TestAtomicReplaceKeepsOldFileVisibleUntilCommit(t *testing.T) {
	s, root := newIndexedTestServer(t)
	dstPath := filepath.Join(root, "shared.bin")
	if err := os.WriteFile(dstPath, []byte("complete-old-file"), 0644); err != nil {
		t.Fatal(err)
	}
	reader := &commitBlockingReader{
		data:    []byte("complete-new-file"),
		started: make(chan struct{}),
		release: make(chan struct{}),
	}
	errCh := make(chan error, 1)
	go func() {
		errCh <- s.replaceFileAtomically(dstPath, reader)
	}()
	select {
	case <-reader.started:
	case <-time.After(2 * time.Second):
		t.Fatal("upload did not start")
	}

	w := httptest.NewRecorder()
	http.ServeFile(w, httptest.NewRequest(http.MethodGet, "/shared.bin", nil), dstPath)
	if got := w.Body.String(); got != "complete-old-file" {
		t.Fatalf("download during upload = %q, want complete old file", got)
	}

	close(reader.release)
	if err := <-errCh; err != nil {
		t.Fatal(err)
	}
	w = httptest.NewRecorder()
	http.ServeFile(w, httptest.NewRequest(http.MethodGet, "/shared.bin", nil), dstPath)
	if got := w.Body.String(); got != "complete-new-file" {
		t.Fatalf("download after commit = %q, want complete new file", got)
	}
}

func TestAtomicReplaceFailureKeepsOldFileAndCleansStaging(t *testing.T) {
	s, root := newIndexedTestServer(t)
	dstPath := filepath.Join(root, "shared.bin")
	if err := os.WriteFile(dstPath, []byte("complete-old-file"), 0644); err != nil {
		t.Fatal(err)
	}
	if err := s.replaceFileAtomically(dstPath, failedUploadReader{}); err == nil {
		t.Fatal("failed upload unexpectedly succeeded")
	}
	data, err := os.ReadFile(dstPath)
	if err != nil {
		t.Fatal(err)
	}
	if got := string(data); got != "complete-old-file" {
		t.Fatalf("destination changed after failed upload: %q", got)
	}
	staging, err := filepath.Glob(filepath.Join(root, uploadStagingPrefix+"*"))
	if err != nil {
		t.Fatal(err)
	}
	if len(staging) != 0 {
		t.Fatalf("staging files were not removed: %v", staging)
	}
}

func TestUploadStagingFilesAreHiddenFromListsAndIndex(t *testing.T) {
	s, root := newIndexedTestServer(t)
	writeTestFile(t, filepath.Join(root, "visible.txt"), "visible")
	writeTestFile(t, filepath.Join(root, uploadStagingPrefix+"123"), "partial")
	if err := s.makeIndex(); err != nil {
		t.Fatal(err)
	}
	for _, item := range s.findIndex("", "", 50) {
		if isUploadStagingFile(item.Path) {
			t.Fatalf("staging file was indexed: %q", item.Path)
		}
	}

	req := httptest.NewRequest(http.MethodGet, "/?json=true", nil)
	req = mux.SetURLVars(req, map[string]string{"path": ""})
	w := httptest.NewRecorder()
	s.hJSONList(w, req)
	if strings.Contains(w.Body.String(), uploadStagingPrefix) {
		t.Fatalf("staging file appeared in directory response: %s", w.Body.String())
	}
}
