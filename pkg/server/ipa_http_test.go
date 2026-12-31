package server

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"

	goplist "github.com/fork2fix/go-plist"
	"github.com/weigod0122/gohttpserver/pkg/config"
)

func makeIPAFixture(t *testing.T, name string, withIcon bool) {
	t.Helper()
	b := &plistBundle{CFBundleIdentifier: "dev.test", CFBundleName: "Test", CFBundleVersion: "1"}
	b.CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconFiles = []string{"AppIcon"}
	data, err := goplist.Marshal(b, goplist.XMLFormat)
	if err != nil {
		t.Fatal(err)
	}
	entries := map[string][]byte{"Info.plist": data}
	if withIcon {
		entries["AppIcon@2x.png"] = []byte("\x89PNG\r\n\x1a\n")
	}
	f, err := os.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	zw := zip.NewWriter(f)
	for n, raw := range entries {
		wr, err := zw.Create("Payload/Test.app/" + n)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := wr.Write(raw); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}

func manifestLink(t *testing.T, page string) string {
	t.Helper()
	_, tail, found := strings.Cut(page, "var plistLink = ")
	line, _, _ := strings.Cut(tail, ";")
	var result string
	if !found || json.Unmarshal([]byte(line), &result) != nil {
		t.Fatalf("invalid manifest link %s", line)
	}
	return result
}

func TestIPADirectTLSAndForwardedHTTPS(t *testing.T) {
	const name = "版本 + 1.ipa"
	for _, proxy := range []bool{true, false} {
		cfg := config.Default()
		cfg.Root = t.TempDir()
		cfg.XHeaders = proxy
		cfg.Prefix = "/files"
		makeIPAFixture(t, filepath.Join(cfg.Root, name), proxy)
		h := handlerFixture(t, cfg)
		var svc *httptest.Server
		if proxy {
			svc = httptest.NewServer(h)
		} else {
			svc = httptest.NewTLSServer(h)
		}
		defer svc.Close()
		origin := strings.Replace(svc.URL, "http://", "https://", 1)
		get := func(p string) []byte {
			t.Helper()
			req, err := http.NewRequest("GET", svc.URL+p, nil)
			if err != nil {
				t.Fatal(err)
			}
			if proxy {
				req.Header.Set("X-Forwarded-Proto", "https")
			}
			resp, err := svc.Client().Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			data, err := io.ReadAll(resp.Body)
			if err != nil || resp.StatusCode != 200 {
				t.Fatalf("%s failed %d %s: %v", p, resp.StatusCode, data, err)
			}
			return data
		}
		escaped := url.PathEscape(name)
		page := get("/files/-/ipa/link/" + escaped)
		link := manifestLink(t, string(page))
		if link != origin+"/files/-/ipa/plist/"+escaped {
			t.Fatalf("wrong manifest %s", link)
		}
		xml := get(strings.TrimPrefix(link, origin))
		if alias := get("/files/-/ipa/plist/" + strings.TrimSuffix(escaped, ".ipa") + ".plist"); !bytes.Equal(xml, alias) {
			t.Fatal("plist alias differs")
		}
		var manifest downloadPlist
		if err := goplist.NewDecoder(bytes.NewReader(xml)).Decode(&manifest); err != nil {
			t.Fatal(err)
		}
		if len(manifest.Items) != 1 {
			t.Fatalf("invalid manifest %s", xml)
		}
		assets := manifest.Items[0].Assets
		if len(assets) == 0 || (len(assets) == 2) != proxy || assets[0].URL != origin+"/files/"+escaped {
			t.Fatalf("invalid assets %s", xml)
		}
		for _, asset := range assets {
			if !strings.HasPrefix(asset.URL, origin+"/files/") || len(get(strings.TrimPrefix(asset.URL, origin))) == 0 {
				t.Fatalf("broken URL %s", asset.URL)
			}
		}
		if !proxy {
			if res := httpRequest(h, "/files/-/ipa/link/"+escaped, "X-Forwarded-Proto", "https"); res.Code != 400 {
				t.Errorf("trusted disabled forwarded headers")
			}
		}
	}
}

func TestPlistProxy(t *testing.T) {
	proxy := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, err := io.ReadAll(r.Body)
		if err != nil || r.Method != "POST" || !bytes.Contains(data, []byte("http://example.com/files/release.ipa")) {
			t.Errorf("unexpected proxy request %v %s", err, data)
		}
		fmt.Fprint(w, `{"key":"demo"}`)
	}))
	defer proxy.Close()
	old := plistHTTPClient
	plistHTTPClient = proxy.Client()
	defer func() { plistHTTPClient = old }()
	cfg := config.Default()
	cfg.Root = t.TempDir()
	cfg.Prefix = "/files"
	cfg.PlistProxy = proxy.URL + "/plist"
	makeIPAFixture(t, filepath.Join(cfg.Root, "release.ipa"), false)
	res := httpRequest(handlerFixture(t, cfg), "/files/-/ipa/link/release.ipa")
	if res.Code != 200 || manifestLink(t, res.Body.String()) != proxy.URL+"/plist/demo" {
		t.Fatalf("proxy response %d %s", res.Code, res.Body)
	}
}
