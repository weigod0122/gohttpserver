package server

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/weigod0122/gohttpserver/pkg/config"
)

func handlerFixture(t *testing.T, cfg config.Config) http.Handler {
	t.Helper()
	h, err := NewHandler(cfg, BuildInfo{Version: "v1"})
	if err != nil {
		t.Fatal(err)
	}
	return h
}

func httpRequest(h http.Handler, path string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest("GET", path, nil)
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func TestAssetCompressionAndPrefix(t *testing.T) {
	cfg := config.Default()
	cfg.Root = t.TempDir()
	cfg.Prefix = "files/"
	h := handlerFixture(t, cfg)
	for _, p := range []string{"/files", "/files/"} {
		home := httpRequest(h, p)
		if home.Code != 200 || !strings.Contains(home.Body.String(), "</html>") {
			t.Fatalf("home %s: %d %q", p, home.Code, home.Body.String())
		}
		refs := regexp.MustCompile(`/files/-/assets/[^"'<> ]+\?v=[0-9a-f]+`).FindAllString(home.Body.String(), -1)
		if len(refs) < 11 {
			t.Fatalf("only %d fingerprinted assets, body=%s", len(refs), home.Body.String())
		}
		for _, ref := range refs {
			raw := httpRequest(h, ref, "Accept-Encoding", "gzip;q=0, *;q=1")
			if raw.Code != 200 || raw.Header().Get("Content-Encoding") != "" || !strings.Contains(raw.Header().Get("Cache-Control"), "immutable") || raw.Header().Get("ETag") == "" {
				t.Fatalf("raw %s: %d %v", ref, raw.Code, raw.Header())
			}
			zipped := httpRequest(h, ref, "Accept-Encoding", "br, gzip;q=0.8")
			if zipped.Code != 200 || zipped.Header().Get("Content-Encoding") != "gzip" || zipped.Header().Get("Vary") != "Accept-Encoding" || zipped.Header().Get("ETag") == raw.Header().Get("ETag") {
				t.Fatalf("gzip %s: %d %v", ref, zipped.Code, zipped.Header())
			}
			zr, err := gzip.NewReader(zipped.Body)
			if err != nil {
				t.Fatal(err)
			}
			data, err := io.ReadAll(zr)
			zr.Close()
			if err != nil || !bytes.Equal(data, raw.Body.Bytes()) {
				t.Fatalf("gzip mismatch %s: %v", ref, err)
			}
			hit := httpRequest(h, ref, "Accept-Encoding", "gzip", "If-None-Match", zipped.Header().Get("ETag"))
			if hit.Code != http.StatusNotModified || hit.Body.Len() != 0 {
				t.Fatalf("conditional %s: %d", ref, hit.Code)
			}
		}
	}
	if res := httpRequest(h, "/files/-/assets/js/app.js?v=stale"); res.Code != 200 || strings.Contains(res.Header().Get("Cache-Control"), "immutable") {
		t.Fatal("stale version should revalidate")
	}
	if res := httpRequest(h, "/files/-/sysinfo"); res.Code != 200 || !strings.Contains(res.Body.String(), "v1") {
		t.Fatal("version missing")
	}
	for _, missing := range []string{"/files-copy/", "/-/sysinfo", "/files/-/assets/index.html", "/files/-/assets/missing.js"} {
		if res := httpRequest(h, missing); res.Code != 404 {
			t.Fatalf("got %d for %s", res.Code, missing)
		}
	}
	if res := httpRequest(h, "/?search=data"); res.Code != 307 || res.Header().Get("Location") != "/files/?search=data" {
		t.Fatalf("bad prefix redirect %v", res.Header())
	}
}

func TestHTTPAuthAndRedactedLog(t *testing.T) {
	var logs bytes.Buffer
	saved := log.Writer()
	log.SetOutput(&logs)
	defer log.SetOutput(saved)
	cfg := config.Default()
	cfg.Root = t.TempDir()
	cfg.Debug = true
	cfg.Auth = config.Auth{Type: "http", HTTP: "sample:secret-value:with-colon", Secret: "another-secret"}
	h := handlerFixture(t, cfg)
	if res := httpRequest(h, "/?token=private-query"); res.Code != 401 || res.Header().Get("WWW-Authenticate") == "" {
		t.Fatal("authentication was not required")
	}
	req := httptest.NewRequest("GET", "/?json=true&token=private-query", nil)
	req.SetBasicAuth("sample", "secret-value:with-colon")
	res := httptest.NewRecorder()
	h.ServeHTTP(res, req)
	if res.Code != 200 {
		t.Fatalf("basic auth: %d", res.Code)
	}
	for _, private := range []string{"secret-value", "another-secret", "private-query", "token="} {
		if strings.Contains(logs.String(), private) {
			t.Fatal("sensitive value in log")
		}
	}
	if !strings.Contains(logs.String(), fmt.Sprintf("bytes=%d elapsed=", res.Body.Len())) {
		t.Fatalf("missing metrics %s", logs.String())
	}
}

func TestOAuthProxyIdentityAndPermissions(t *testing.T) {
	cfg := config.Default()
	cfg.Root = t.TempDir()
	cfg.Prefix = "/demo"
	cfg.Auth.Type = "oauth2-proxy"
	if err := os.WriteFile(filepath.Join(cfg.Root, YAMLCONF), []byte("users:\n- email: user@example.test\n  upload: true\n  delete: true\n  token: temporary-test-token\n"), 0600); err != nil {
		t.Fatal(err)
	}
	h := handlerFixture(t, cfg)
	headers := []string{"X-Auth-Request-Email", "user@example.test", "X-Auth-Request-Fullname", url.QueryEscape("测试 & 甲"), "X-Auth-Request-User", "dev"}
	me := httpRequest(h, "/demo/-/user", headers...)
	var user UserInfo
	if me.Code != 200 || json.Unmarshal(me.Body.Bytes(), &user) != nil || user.Email != "user@example.test" || user.Name != "测试 & 甲" || user.NickName != "dev" {
		t.Fatalf("unexpected identity %d %s", me.Code, me.Body)
	}
	for _, authenticated := range []bool{true, false} {
		var fields []string
		if authenticated {
			fields = headers
		}
		res := httpRequest(h, "/demo/?json=true", fields...)
		var result struct {
			Auth map[string]bool `json:"auth"`
		}
		if json.Unmarshal(res.Body.Bytes(), &result) != nil || len(result.Auth) != 2 || result.Auth["upload"] != authenticated || result.Auth["delete"] != authenticated {
			t.Fatalf("wrong user capabilities: %s", res.Body)
		}
	}
	cfg.Auth.Type = ""
	disabled := handlerFixture(t, cfg)
	if res := httpRequest(disabled, "/demo/?json=true", headers...); !strings.Contains(res.Body.String(), `"upload":false`) {
		t.Fatal("proxy identity active outside oauth2-proxy mode")
	}
}

func TestServiceShutdown(t *testing.T) {
	cfg := config.Default()
	cfg.Root = t.TempDir()
	cfg.Addr = "127.0.0.1:0"
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	result := make(chan error, 1)
	go func() { result <- run(ctx, cfg, BuildInfo{}) }()
	cancel()
	select {
	case err := <-result:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("server did not stop")
	}
}
