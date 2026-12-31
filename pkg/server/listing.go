package server

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/gorilla/mux"
)

const searchPageSize = 50
const maxDirectoriesToProbe = 128

type directoryResponse struct {
	Files      []HTTPFileInfo `json:"files"`
	Auth       capabilities   `json:"auth"`
	HasMore    bool           `json:"hasMore"`
	NextOffset int            `json:"nextOffset"`
}

func (s *HTTPStaticServer) hJSONList(w http.ResponseWriter, r *http.Request) {
	dir := strings.Trim(mux.Vars(r)["path"], "/")
	realPath := s.getRealPath(r)
	q := r.URL.Query()
	auth := s.readAccessConf(realPath)
	if auth.denied {
		http.Error(w, "Access denied", http.StatusForbidden)
		return
	}
	out := directoryResponse{Files: make([]HTTPFileInfo, 0), Auth: auth.permissions(r)}
	if search := strings.TrimSpace(q.Get("search")); search != "" {
		if !isDir(realPath) {
			http.NotFound(w, r)
			return
		}
		field, order := q.Get("sort"), q.Get("order")
		if (field != "" && field != "name" && field != "size" && field != "mtime") ||
			(order != "" && order != "asc" && order != "desc") {
			http.Error(w, "Invalid sort options", http.StatusBadRequest)
			return
		}
		offset := 0
		if value := q.Get("offset"); value != "" {
			n, err := strconv.Atoi(value)
			if err != nil || n < 0 {
				http.Error(w, "Invalid offset", http.StatusBadRequest)
				return
			}
			offset = n
		}
		if s.snapshot() == nil {
			if err := s.rebuild(r.Context(), true); err != nil {
				http.Error(w, "Search index unavailable", http.StatusServiceUnavailable)
				return
			}
		}
		base := ""
		if dir != "" {
			base = dir + "/"
		}
		policies := map[string]AccessConf{path.Clean(dir): auth}
		showHidden := q.Get("hidden") == "true"
		results := s.searchIndex(search, dir, searchPageSize+1, offset, field, order == "desc", func(name string) bool {
			rel := strings.TrimPrefix(name, base)
			if !showHidden && (strings.HasPrefix(rel, ".") || strings.Contains(rel, "/.")) {
				return false
			}
			parent := path.Dir(name)
			policy, ok := policies[parent]
			if !ok {
				policy = s.readAccessConf(filepath.Join(s.Root, parent))
				policies[parent] = policy
			}
			return policy.canAccess(path.Base(name))
		})
		if len(results) > searchPageSize {
			out.HasMore = true
			out.NextOffset = offset + searchPageSize
			results = results[:searchPageSize]
		}
		for _, f := range results {
			out.Files = append(out.Files, HTTPFileInfo{Name: strings.TrimPrefix(f.Path, base), Path: f.Path, Type: "file", Size: f.Size, ModTime: f.ModTime})
		}
	} else {
		entries, err := os.ReadDir(realPath)
		if err != nil {
			if os.IsNotExist(err) {
				http.NotFound(w, r)
			} else {
				http.Error(w, "Cannot list directory", http.StatusForbidden)
			}
			return
		}
		dirs := 0
		for _, entry := range entries {
			if entry.IsDir() {
				dirs++
			}
		}
		out.Files = make([]HTTPFileInfo, 0, len(entries))
		for _, entry := range entries {
			if !auth.canAccess(entry.Name()) || (!entry.IsDir() && !entry.Type().IsRegular()) {
				continue
			}
			info, err := entry.Info()
			if err != nil {
				continue
			}
			file := HTTPFileInfo{Name: entry.Name(), Path: path.Join(dir, entry.Name()), ModTime: info.ModTime().UnixMilli(), Size: info.Size(), Type: "file"}
			if info.IsDir() {
				if dirs <= maxDirectoriesToProbe {
					file.Name = deepPath(realPath, entry.Name(), auth)
					file.Path = path.Join(dir, file.Name)
				}
				file.Type = "dir"
				file.Size = s.historyDirSize(file.Path)
			}
			out.Files = append(out.Files, file)
		}
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "private, no-store")
	_ = json.NewEncoder(w).Encode(out)
}

// Collapse a short chain of single subdirectories. A local policy file
// counts as an entry, so collapsing stops before crossing a policy boundary.
func deepPath(base, name string, auth AccessConf) string {
	for range 5 {
		dir, err := os.Open(filepath.Join(base, name))
		if err != nil {
			break
		}
		children, readErr := dir.ReadDir(2)
		dir.Close()
		if readErr != nil && readErr != io.EOF || len(children) != 1 || !children[0].IsDir() || !auth.canAccess(children[0].Name()) {
			break
		}
		name = path.Join(name, children[0].Name())
	}
	return name
}
