package server

import (
	"fmt"
	"io"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/gorilla/mux"
)

const YAMLCONF = ".ghs.yml"

const uploadMemoryLimit = 1 << 20
const uploadStagingPrefix = ".gohttpserver-upload-"

type ApkInfo struct {
	PackageName  string `json:"packageName"`
	MainActivity string `json:"mainActivity"`
	Version      struct {
		Code int    `json:"code"`
		Name string `json:"name"`
	} `json:"version"`
}

type IndexFileItem struct {
	Path    string
	Size    int64
	ModTime int64
}

type HTTPStaticServer struct {
	Root       string
	Prefix     string
	Upload     bool
	Delete     bool
	Title      string
	Theme      string
	PlistProxy string
	AuthType   string

	transfers *transferLimits
	rebuildMu sync.Mutex
	indexMu   sync.RWMutex
	indexes   []IndexFileItem
	dirSizes  map[string]int64
	m         *mux.Router
	bufPool   sync.Pool // use sync.Pool caching buf to reduce gc ratio
}

func NewHTTPStaticServer(root string) *HTTPStaticServer {
	root = filepath.ToSlash(filepath.Clean(root))
	if !strings.HasSuffix(root, "/") {
		root = root + "/"
	}
	log.Printf("root path: %s\n", root)
	m := mux.NewRouter()
	s := &HTTPStaticServer{
		Root:     root,
		Theme:    "black",
		dirSizes: make(map[string]int64),
		m:        m,
		bufPool: sync.Pool{
			New: func() interface{} { return make([]byte, 32*1024) },
		},
	}

	m.Use(s.checkPath)
	m.HandleFunc("/-/ipa/icon/{path:.*}", s.hIpaIcon).Methods("GET", "HEAD")
	// routers for Apple *.ipa
	m.HandleFunc("/-/ipa/plist/{path:.*}", s.hPlist).Methods("GET", "HEAD")
	m.HandleFunc("/-/ipa/link/{path:.*}", s.hIpaLink).Methods("GET", "HEAD")

	m.HandleFunc("/{path:.*}", s.hIndex).Methods("GET", "HEAD")
	m.HandleFunc("/{path:.*}", s.hUploadOrMkdir).Methods("POST")
	m.HandleFunc("/{path:.*}", s.hDelete).Methods("DELETE")
	return s
}

func (s *HTTPStaticServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.m.ServeHTTP(w, r)
}

func (s *HTTPStaticServer) getRealPath(r *http.Request) string {
	return filepath.ToSlash(filepath.Join(s.Root, filepath.FromSlash(mux.Vars(r)["path"])))
}

func (s *HTTPStaticServer) hIndex(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	q := r.URL.Query()
	if q.Get("json") == "true" {
		s.hJSONList(w, r)
		return
	}
	switch q.Get("op") {
	case "info":
		s.hInfo(w, r)
		return
	case "archive":
		s.hZip(w, r)
		return
	}

	root, err := os.OpenRoot(s.Root)
	if err != nil {
		http.Error(w, "Shared directory unavailable", http.StatusServiceUnavailable)
		return
	}
	defer root.Close()
	name := filepath.FromSlash(mux.Vars(r)["path"])
	if name == "" {
		name = "."
	}
	f, err := root.Open(name)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		http.NotFound(w, r)
		return
	}
	if q.Get("raw") == "false" || info.IsDir() {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if r.Method != http.MethodHead {
			renderHTML(w, "assets/index.html", s)
		}
		return
	}
	if !info.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	}
	if q.Get("download") == "true" {
		w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": info.Name()}))
	}
	// ServeContent preserves Range and HEAD without redirecting index.html.
	w.Header().Set("Cache-Control", "private, no-cache")
	http.ServeContent(w, r, info.Name(), info.ModTime(), f)
}

func readAtMost(r io.Reader, limit int64) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("response exceeds %d bytes", limit)
	}
	return data, nil
}

type HTTPFileInfo struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Type    string `json:"type"`
	Size    int64  `json:"size"`
	ModTime int64  `json:"mtime"`
}

func isUploadStagingFile(name string) bool {
	return strings.HasPrefix(strings.ToLower(filepath.Base(name)), uploadStagingPrefix)
}
