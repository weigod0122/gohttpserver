// Package server implements the gohttpserver HTTP service.
package server

import (
	"bufio"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"runtime"
	"strconv"
	"strings"
	"text/template"
	"time"

	"github.com/go-yaml/yaml"
	"github.com/goji/httpauth"
	"github.com/gorilla/handlers"
	"github.com/gorilla/mux"
	"gohttpserver/pkg/config"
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
	return w.ResponseWriter.Write(p)
}

func (w *loggingResponseWriter) ReadFrom(r io.Reader) (int64, error) {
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
		lw := &loggingResponseWriter{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			clientIP := r.RemoteAddr
			if host, _, err := net.SplitHostPort(r.RemoteAddr); err == nil {
				clientIP = host
			}
			log.Printf("%s - %s %d %s", clientIP, r.Method, lw.status, r.URL.RequestURI())
		}()
		next.ServeHTTP(lw, r)
	})
}

// Run builds the handler stack and blocks while serving HTTP or HTTPS.
func Run(cfg config.Config, build BuildInfo) error {
	if cfg.Debug {
		data, _ := yaml.Marshal(cfg)
		fmt.Printf("--- config ---\n%s\n", string(data))
	}
	log.SetFlags(log.Lshortfile | log.LstdFlags)

	cfg.Prefix = config.NormalizePrefix(cfg.Prefix)
	if cfg.Prefix != "" {
		log.Printf("url prefix: %s", cfg.Prefix)
	}

	staticServer := NewHTTPStaticServer(cfg.Root)
	staticServer.Prefix = cfg.Prefix
	staticServer.Theme = cfg.Theme
	staticServer.Title = cfg.Title
	staticServer.Upload = cfg.Upload
	staticServer.Delete = cfg.Delete
	staticServer.AuthType = cfg.Auth.Type

	if cfg.PlistProxy != "" {
		u, err := url.Parse(cfg.PlistProxy)
		if err != nil {
			return err
		}
		u.Scheme = "https"
		staticServer.PlistProxy = u.String()
	}
	if staticServer.PlistProxy != "" {
		log.Printf("plistproxy: %s", strconv.Quote(staticServer.PlistProxy))
	}

	var handler http.Handler = staticServer
	handler = loggingHandler(handler)

	userpass := strings.SplitN(cfg.Auth.HTTP, ":", 2)
	switch cfg.Auth.Type {
	case "http":
		if len(userpass) == 2 {
			handler = httpauth.SimpleBasicAuth(userpass[0], userpass[1])(handler)
		}
	case "openid":
		handleOpenID(cfg.Auth.OpenID, false)
	case "oauth2-proxy":
		handleOauth2()
	}

	if cfg.CORS {
		handler = handlers.CORS()(handler)
	}
	if cfg.XHeaders {
		handler = handlers.ProxyHeaders(handler)
	}

	mainRouter := mux.NewRouter()
	router := mainRouter
	if cfg.Prefix != "" {
		router = mainRouter.PathPrefix(cfg.Prefix).Subrouter()
		mainRouter.Handle(cfg.Prefix, handler)
		mainRouter.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, cfg.Prefix, http.StatusTemporaryRedirect)
		})
	}

	router.PathPrefix("/-/assets/").Handler(http.StripPrefix(cfg.Prefix+"/-/", http.FileServer(Assets)))
	router.HandleFunc("/-/sysinfo", func(w http.ResponseWriter, _ *http.Request) {
		data, _ := json.Marshal(map[string]interface{}{"version": build.Version})
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		_, _ = w.Write(data)
	})
	router.PathPrefix("/").Handler(handler)

	addr := cfg.Addr
	if addr == "" {
		addr = fmt.Sprintf(":%d", cfg.Port)
	}
	if !strings.Contains(addr, ":") {
		addr = ":" + addr
	}
	_, port, _ := net.SplitHostPort(addr)
	log.Printf("listening on %s, local address http://%s:%s", strconv.Quote(addr), getLocalIP(), port)

	httpServer := &http.Server{
		Handler:           mainRouter,
		Addr:              addr,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    1 << 20,
	}
	if cfg.Key != "" && cfg.Cert != "" {
		return httpServer.ListenAndServeTLS(cfg.Cert, cfg.Key)
	}
	return httpServer.ListenAndServe()
}
