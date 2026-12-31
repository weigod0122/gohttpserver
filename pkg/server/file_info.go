package server

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"

	"github.com/shogo82148/androidbinary/apk"
)

type FileJSONInfo struct {
	Name    string      `json:"name"`
	Type    string      `json:"type"`
	Size    int64       `json:"size"`
	Path    string      `json:"path"`
	ModTime int64       `json:"mtime"`
	Extra   interface{} `json:"extra,omitempty"`
}

func parseApkInfo(file *os.File, size int64) (ai *ApkInfo) {
	defer func() {
		if err := recover(); err != nil {
			log.Println("parse-apk-info panic:", err)
		}
	}()
	apkf, err := apk.OpenZipReader(file, size)
	if err != nil {
		return
	}
	ai = &ApkInfo{}
	ai.MainActivity, _ = apkf.MainActivity()
	ai.PackageName = apkf.PackageName()
	ai.Version.Code = apkf.Manifest().VersionCode
	ai.Version.Name = apkf.Manifest().VersionName
	return
}

func (s *HTTPStaticServer) hInfo(w http.ResponseWriter, r *http.Request) {
	rel, err := filepath.Rel(s.Root, s.getRealPath(r))
	if err != nil || !filepath.IsLocal(rel) {
		transferError(w, os.ErrPermission)
		return
	}
	root, err := os.OpenRoot(s.Root)
	if err != nil {
		transferError(w, err)
		return
	}
	defer root.Close()
	fi, err := root.Stat(rel)
	if err != nil {
		transferError(w, err)
		return
	}
	info := FileJSONInfo{
		Name:    fi.Name(),
		Size:    fi.Size(),
		ModTime: fi.ModTime().UnixMilli(),
		Path:    filepath.ToSlash(rel),
		Type:    "text",
	}
	if fi.IsDir() {
		info.Type = "dir"
		info.Size = s.historyDirSize(info.Path)
	} else if !fi.Mode().IsRegular() {
		http.NotFound(w, r)
		return
	} else {
		switch strings.ToLower(filepath.Ext(fi.Name())) {
		case ".md", ".markdown":
			info.Type = "markdown"
		case ".apk":
			info.Type = "apk"
			f, err := root.Open(rel)
			if err != nil {
				transferError(w, err)
				return
			}
			defer f.Close()
			info.Extra = parseApkInfo(f, fi.Size())
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(info)
}
