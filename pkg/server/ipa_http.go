package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"github.com/gorilla/mux"
)

const maxPlistResponseSize = 8 << 20

var plistHTTPClient = &http.Client{Timeout: 30 * time.Second}

func (s *HTTPStaticServer) openIPA(w http.ResponseWriter, r *http.Request) *os.File {
	w.Header().Set("Cache-Control", "private, no-store")
	name := mux.Vars(r)["path"]
	if !strings.EqualFold(path.Ext(name), ".ipa") {
		http.NotFound(w, r)
		return nil
	}
	f, err := os.OpenInRoot(s.Root, filepath.FromSlash(name))
	if err != nil {
		http.NotFound(w, r)
		return nil
	}
	if st, err := f.Stat(); err != nil || !st.Mode().IsRegular() {
		f.Close()
		http.NotFound(w, r)
		return nil
	}
	return f
}

func (s *HTTPStaticServer) ipaManifest(r *http.Request, f *os.File) ([]byte, error) {
	info, icon, err := readIPA(f)
	if err != nil {
		return nil, err
	}
	return generateDownloadPlist(externalURL(r, s.Prefix), mux.Vars(r)["path"], info, len(icon) > 0)
}

func (s *HTTPStaticServer) hPlist(w http.ResponseWriter, r *http.Request) {
	f := s.openIPA(w, r)
	if f == nil {
		return
	}
	defer f.Close()
	data, err := s.ipaManifest(r, f)
	if err != nil {
		http.Error(w, "Invalid IPA manifest", http.StatusUnprocessableEntity)
		return
	}
	w.Header().Set("Content-Type", "text/xml; charset=utf-8")
	w.Write(data)
}

func (s *HTTPStaticServer) hIpaIcon(w http.ResponseWriter, r *http.Request) {
	f := s.openIPA(w, r)
	if f == nil {
		return
	}
	defer f.Close()
	_, icon, err := readIPA(f)
	if err != nil || len(icon) == 0 {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Write(icon)
}

func (s *HTTPStaticServer) hIpaLink(w http.ResponseWriter, r *http.Request) {
	f := s.openIPA(w, r)
	if f == nil {
		return
	}
	defer f.Close()
	name := mux.Vars(r)["path"]
	manifest := externalURL(r, s.Prefix+"/-/ipa/plist/"+name)
	link := manifest.String()
	if manifest.Scheme != "https" {
		if s.PlistProxy == "" {
			http.Error(w, "IPA installation requires HTTPS or a configured plist proxy", http.StatusBadRequest)
			return
		}
		// Construct locally rather than issuing a second request to the HTTP Host.
		data, err := s.ipaManifest(r, f)
		if err != nil {
			http.Error(w, "Invalid IPA manifest", http.StatusUnprocessableEntity)
			return
		}
		link, err = s.genPlistLink(r, data)
		if err != nil {
			http.Error(w, "Plist proxy unavailable", http.StatusBadGateway)
			return
		}
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	renderHTML(w, "assets/ipa-install.html", map[string]string{
		"Name": path.Base(name), "PlistLink": link, "Prefix": s.Prefix,
	})
}

func (s *HTTPStaticServer) genPlistLink(r *http.Request, data []byte) (string, error) {
	req, err := http.NewRequestWithContext(r.Context(), http.MethodPost, s.PlistProxy, bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "text/xml")
	resp, err := plistHTTPClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", errors.New("plist proxy request failed")
	}
	body, err := readAtMost(resp.Body, maxPlistResponseSize)
	if err != nil {
		return "", err
	}
	var result struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(body, &result); err != nil {
		return "", err
	}
	key := strings.TrimSpace(result.Key)
	if key == "" || key == "." || key == ".." || strings.ContainsAny(key, "/\\") {
		return "", errors.New("invalid plist proxy key")
	}
	return url.JoinPath(s.PlistProxy, url.PathEscape(key))
}
