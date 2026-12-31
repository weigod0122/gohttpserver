// Package server implements the gohttpserver HTTP service.
package server

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"text/template"
	"time"

	"github.com/gorilla/handlers"
	"github.com/gorilla/mux"
	"github.com/weigod0122/gohttpserver/pkg/config"
)

const projectSite = "https://github.com/weigod0122/gohttpserver"

// BuildInfo describes the binary shown by --version and /-/sysinfo.
type BuildInfo struct {
	Version   string
	BuildTime string
	GitCommit string
}

// Message formats build information for the CLI version flag.
func (b BuildInfo) Message() string {
	t := template.Must(template.New("version").Parse(`GoHTTPServer
  Version:        {{.Version}}
  Go version:     {{.GoVersion}}
  OS/Arch:        {{.OSArch}}
  Git commit:     {{.GitCommit}}
  Built:          {{.Built}}
  Site:           {{.Site}}`))
	buf := bytes.NewBuffer(nil)
	_ = t.Execute(buf, map[string]interface{}{
		"Version":   b.Version,
		"GoVersion": runtime.Version(),
		"OSArch":    runtime.GOOS + "/" + runtime.GOARCH,
		"GitCommit": b.GitCommit,
		"Built":     b.BuildTime,
		"Site":      projectSite,
	})
	return buf.String()
}

type loggingResponseWriter struct {
	http.ResponseWriter
	status      int
	written     int64
	wroteHeader bool
}

func (w *loggingResponseWriter) WriteHeader(status int) {
	if w.wroteHeader {
		return
	}
	w.status = status
	w.wroteHeader = true
	w.ResponseWriter.WriteHeader(status)
}

func (w *loggingResponseWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	n, err := w.ResponseWriter.Write(p)
	w.written += int64(n)
	return n, err
}

func (w *loggingResponseWriter) ReadFrom(r io.Reader) (n int64, err error) {
	defer func() { w.written += n }()
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	if rf, ok := w.ResponseWriter.(io.ReaderFrom); ok {
		return rf.ReadFrom(r)
	}
	return io.Copy(struct{ io.Writer }{w.ResponseWriter}, r)
}

func (w *loggingResponseWriter) Flush() {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func (w *loggingResponseWriter) Hijack() (net.Conn, *bufio.ReadWriter, error) {
	hijacker, ok := w.ResponseWriter.(http.Hijacker)
	if !ok {
		return nil, nil, fmt.Errorf("response writer does not support hijacking")
	}
	return hijacker.Hijack()
}

func (w *loggingResponseWriter) Push(target string, opts *http.PushOptions) error {
	pusher, ok := w.ResponseWriter.(http.Pusher)
	if !ok {
		return http.ErrNotSupported
	}
	return pusher.Push(target, opts)
}

func (w *loggingResponseWriter) Unwrap() http.ResponseWriter {
	return w.ResponseWriter
}

func loggingHandler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		lw := &loggingResponseWriter{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			clientIP := r.RemoteAddr
			if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
				clientIP = host
			}
			// Queries may carry identity assertions, tokens or search terms.
			log.Printf("%s - %s %d %s bytes=%d elapsed=%s", clientIP, r.Method, lw.status, r.URL.EscapedPath(), lw.written, time.Since(start))
		}()
		next.ServeHTTP(lw, r)
	})
}

// NewHandler builds an independent HTTP handler with an initial search index.
// It does not register global routes, start a listener or own background work.
func NewHandler(cfg config.Config, build BuildInfo) (http.Handler, error) {
	h, s, err := buildHandler(cfg, build)
	if err != nil {
		return nil, err
	}
	if err := s.makeIndex(); err != nil {
		return nil, fmt.Errorf("build initial index: %w", err)
	}
	return h, nil
}

func buildHandler(cfg config.Config, build BuildInfo) (http.Handler, *HTTPStaticServer, error) {
	if err := cfg.Validate(); err != nil {
		return nil, nil, err
	}
	root, err := os.Stat(cfg.Root)
	if err != nil {
		return nil, nil, fmt.Errorf("open root directory: %w", err)
	}
	if !root.IsDir() {
		return nil, nil, errors.New("root must be a directory")
	}

	cfg.Prefix = config.NormalizePrefix(cfg.Prefix)
	if cfg.Debug {
		log.Printf("config prefix=%q auth=%q theme=%q upload=%t delete=%t cors=%t xheaders=%t tls=%t",
			cfg.Prefix, cfg.Auth.Type, cfg.Theme, cfg.Upload, cfg.Delete, cfg.CORS, cfg.XHeaders, cfg.Cert != "")
	}
	s := NewHTTPStaticServer(cfg.Root)
	s.Prefix, s.Theme, s.Title = cfg.Prefix, cfg.Theme, cfg.Title
	s.Upload, s.Delete, s.AuthType = cfg.Upload, cfg.Delete, cfg.Auth.Type
	s.PlistProxy = cfg.PlistProxy
	s.transfers = newTransferLimits(cfg)

	router := mux.NewRouter()
	router.PathPrefix("/-/assets/").HandlerFunc(serveAsset).Methods("GET", "HEAD")
	router.HandleFunc("/-/sysinfo", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]string{"version": build.Version})
	}).Methods("GET", "HEAD")

	var h http.Handler = router
	switch cfg.Auth.Type {
	case "http":
		h = basicAuth(h, cfg.Auth.HTTP)
	case "openid":
		h = openIDHandler(router, cfg.Auth, cfg.Prefix)
	case "oauth2-proxy":
		h = withUser(router, proxyUser)
	}
	router.PathPrefix("/").Handler(s)
	if cfg.Prefix != "" {
		h = mountPrefix(cfg.Prefix, h)
	}
	if cfg.CORS {
		h = handlers.CORS()(h)
	}
	h = loggingHandler(h)
	if cfg.XHeaders {
		h = handlers.ProxyHeaders(h)
	}
	return h, s, nil
}

func basicAuth(next http.Handler, credentials string) http.Handler {
	expected := sha256.Sum256([]byte(credentials))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name, pass, ok := r.BasicAuth()
		supplied := sha256.Sum256([]byte(name + ":" + pass))
		if !ok || subtle.ConstantTimeCompare(supplied[:], expected[:]) != 1 {
			w.Header().Set("WWW-Authenticate", `Basic realm="GoHTTPServer"`)
			http.Error(w, "Authentication required", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// Only this boundary removes the public prefix. All other routers, filesystem
// operations and search indexes receive the same application-relative paths.
func mountPrefix(prefix string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		if p == "/" {
			dest := &url.URL{Path: prefix + "/", RawQuery: r.URL.RawQuery}
			http.Redirect(w, r, dest.String(), http.StatusTemporaryRedirect)
			return
		}
		if p != prefix && !strings.HasPrefix(p, prefix+"/") {
			http.NotFound(w, r)
			return
		}
		req := r.Clone(r.Context())
		req.URL.Path = strings.TrimPrefix(p, prefix)
		req.URL.RawPath = ""
		if req.URL.Path == "" {
			req.URL.Path = "/"
		}
		next.ServeHTTP(w, req)
	})
}

// externalURL is also used by OpenID return URLs and device manifests.
// Only the explicitly enabled proxy middleware consumes forwarded headers.
func externalURL(r *http.Request, path string) *url.URL {
	scheme := "http"
	if r.TLS != nil || r.URL.Scheme == "https" {
		scheme = "https"
	}
	return &url.URL{Scheme: scheme, Host: r.Host, Path: path}
}

// Run owns the listener and the background indexer for the lifetime of the service.
func Run(cfg config.Config, build BuildInfo) error {
	log.SetFlags(log.Lshortfile | log.LstdFlags)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return run(ctx, cfg, build)
}

func run(ctx context.Context, cfg config.Config, build BuildInfo) error {
	h, s, err := buildHandler(cfg, build)
	if err != nil {
		return err
	}
	addr := cfg.Addr
	if addr == "" {
		addr = ":" + strconv.Itoa(cfg.Port)
	} else if !strings.Contains(addr, ":") {
		addr = ":" + addr
	}
	listener, err := net.Listen("tcp", addr)
	if err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           h,
		Addr:              addr,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    1 << 20,
	}
	indexCtx, cancelIndex := context.WithCancel(ctx)
	indexed := make(chan struct{})
	go func() {
		defer close(indexed)
		s.RunIndexer(indexCtx)
	}()
	defer func() {
		cancelIndex()
		<-indexed
	}()
	served := make(chan error, 1)
	go func() {
		if cfg.Cert != "" {
			served <- srv.ServeTLS(listener, cfg.Cert, cfg.Key)
		} else {
			served <- srv.Serve(listener)
		}
	}()
	log.Printf("listening on %s prefix=%q tls=%t", listener.Addr(), s.Prefix, cfg.Cert != "")
	select {
	case err = <-served:
		return err
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := srv.Shutdown(shutdownCtx); err != nil {
			srv.Close()
			return err
		}
		if err := <-served; !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	}
}
