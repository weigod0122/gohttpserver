package server

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"embed"
	"fmt"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"
)

//go:embed assets
var assetsFS embed.FS

// Assets contains project assets.
var Assets = http.FS(assetsFS)

type staticAsset struct {
	raw, compressed []byte
	version         string
}

// The embedded filesystem is immutable. Generate each representation once
// and share it for every handler and request in the process.
var publicAssets = sync.OnceValue(func() map[string]staticAsset {
	files := make(map[string]staticAsset)
	err := fs.WalkDir(assetsFS, "assets", func(name string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() || path.Ext(name) == ".html" {
			return nil
		}
		data, err := assetsFS.ReadFile(name)
		if err != nil {
			return err
		}
		digest := sha256.Sum256(data)
		item := staticAsset{raw: data, version: fmt.Sprintf("%x", digest[:16])}
		switch path.Ext(name) {
		case ".js", ".css", ".svg":
			var buf bytes.Buffer
			zw := gzip.NewWriter(&buf)
			if _, err := zw.Write(data); err != nil {
				return err
			}
			if err := zw.Close(); err != nil {
				return err
			}
			if buf.Len() < len(data) {
				item.compressed = buf.Bytes()
			}
		}
		files[name] = item
		return nil
	})
	if err != nil {
		panic(err)
	}
	return files
})

func assetURL(name string) (string, error) {
	asset, ok := publicAssets()[name]
	if !ok {
		return "", fmt.Errorf("missing embedded asset %q", name)
	}
	return name + "?v=" + asset.version, nil
}

func acceptsGzip(header string) bool {
	wildcard := false
	for _, part := range strings.Split(header, ",") {
		coding, params, _ := strings.Cut(part, ";")
		coding = strings.TrimSpace(coding)
		if coding != "*" && !strings.EqualFold(coding, "gzip") {
			continue
		}
		allow := true
		for _, param := range strings.Split(params, ";") {
			key, value, ok := strings.Cut(param, "=")
			if ok && strings.EqualFold(strings.TrimSpace(key), "q") {
				q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				allow = err == nil && q > 0 && q <= 1
			}
		}
		if coding != "*" {
			return allow
		}
		wildcard = allow
	}
	return wildcard
}

func serveAsset(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimPrefix(r.URL.Path, "/-/")
	item, ok := publicAssets()[name]
	if !ok {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	if r.URL.Query().Get("v") == item.version {
		h.Set("Cache-Control", "public, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "public, no-cache")
	}
	h.Set("Content-Type", mime.TypeByExtension(path.Ext(name)))
	data, tag := item.raw, item.version
	if item.compressed != nil {
		h.Add("Vary", "Accept-Encoding")
		if acceptsGzip(strings.Join(r.Header.Values("Accept-Encoding"), ",")) {
			data, tag = item.compressed, tag+"-gzip"
			h.Set("Content-Encoding", "gzip")
		}
	}
	h.Set("ETag", strconv.Quote(tag))
	http.ServeContent(w, r, name, time.Time{}, bytes.NewReader(data))
}
