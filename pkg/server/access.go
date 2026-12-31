package server

import (
	"crypto/subtle"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/go-yaml/yaml"
	"github.com/gorilla/mux"
)

type AccessTable struct {
	Regex   string `yaml:"regex"`
	Allow   bool   `yaml:"allow"`
	pattern *regexp.Regexp
}

type UserControl struct {
	Email  string
	Upload bool
	Delete bool
	Token  string `json:"-"`
}

// Only capabilities belong in a client response. Policies are server-side.
type AccessConf struct {
	Upload       bool          `yaml:"upload" json:"upload"`
	Delete       bool          `yaml:"delete" json:"delete"`
	Users        []UserControl `yaml:"users" json:"-"`
	AccessTables []AccessTable `yaml:"accessTables" json:"-"`
	denied       bool
}

type capabilities struct {
	Upload bool `json:"upload"`
	Delete bool `json:"delete"`
}

func (c *AccessConf) compileAccessTables() {
	for i := range c.AccessTables {
		pattern, err := regexp.Compile(c.AccessTables[i].Regex)
		if err != nil {
			log.Print("Invalid access rule in .ghs.yml")
			*c = AccessConf{denied: true}
			return
		}
		c.AccessTables[i].pattern = pattern
	}
}

func (c *AccessConf) canAccess(name string) bool {
	if c.denied || strings.Contains(name, "\\") || strings.EqualFold(name, YAMLCONF) || isUploadStagingFile(name) {
		return false
	}
	for _, table := range c.AccessTables {
		if table.pattern != nil && table.pattern.MatchString(name) {
			return table.Allow
		}
	}
	return true
}

func (c *AccessConf) permissions(r *http.Request) capabilities {
	if c.denied {
		return capabilities{}
	}
	if user := currentUser(r); user != nil && user.Email != "" {
		for _, rule := range c.Users {
			if rule.Email == user.Email {
				return capabilities{Upload: rule.Upload, Delete: rule.Delete}
			}
		}
	}
	return capabilities{Upload: c.Upload, Delete: c.Delete}
}

func (c *AccessConf) canDelete(r *http.Request) bool {
	return c.permissions(r).Delete
}

func (c *AccessConf) canUpload(r *http.Request) bool {
	if token := r.FormValue("token"); token != "" {
		for _, rule := range c.Users {
			if subtle.ConstantTimeCompare([]byte(rule.Token), []byte(token)) == 1 {
				return !c.denied && rule.Upload
			}
		}
		return false
	}
	return c.permissions(r).Upload
}

func (s *HTTPStaticServer) defaultAccessConf() AccessConf {
	return AccessConf{Upload: s.Upload, Delete: s.Delete}
}

// Apply one directory's policy on top of the inherited settings.
func (c AccessConf) withOverrides(dir string) AccessConf {
	name := filepath.Join(dir, YAMLCONF)
	info, err := os.Lstat(name)
	if os.IsNotExist(err) {
		return c
	}
	if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
		log.Printf("Cannot read directory policy in %q", dir)
		return AccessConf{denied: true}
	}
	data, err := os.ReadFile(name)
	// A child must never modify shared slices in its parent's policy.
	c.Users = append([]UserControl(nil), c.Users...)
	c.AccessTables = append([]AccessTable(nil), c.AccessTables...)
	if err != nil || yaml.UnmarshalStrict(data, &c) != nil {
		log.Printf("Invalid directory policy in %q", dir)
		return AccessConf{denied: true}
	}
	c.compileAccessTables()
	return c
}

func (s *HTTPStaticServer) readAccessConf(realPath string) AccessConf {
	rel, err := filepath.Rel(s.Root, realPath)
	if err != nil || !filepath.IsLocal(rel) {
		return AccessConf{denied: true}
	}
	dir := s.Root
	c := s.defaultAccessConf().withOverrides(dir)
	if rel == "." {
		return c
	}
	for _, part := range strings.Split(filepath.ToSlash(rel), "/") {
		if !c.canAccess(part) {
			return AccessConf{denied: true}
		}
		dir = filepath.Join(dir, part)
		info, err := os.Lstat(dir)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil || (!info.Mode().IsRegular() && !info.IsDir()) {
			return AccessConf{denied: true}
		}
		if info.IsDir() {
			c = c.withOverrides(dir)
		}
	}
	return c
}

// All file operations, including metadata and IPA requests, use the same
// root-relative namespace. The HTTP entry point already removed the URL prefix.
func (s *HTTPStaticServer) checkPath(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		vars := mux.Vars(r)
		name := strings.TrimSuffix(vars["path"], "/")
		if strings.HasPrefix(r.URL.Path, "/-/ipa/plist/") && strings.HasSuffix(name, ".plist") {
			name = strings.TrimSuffix(name, ".plist") + ".ipa"
		}
		if name != "" && (!filepath.IsLocal(filepath.FromSlash(name)) || strings.ContainsAny(name, "\\\x00") || filepath.ToSlash(filepath.Clean(name)) != name || name == ".") {
			transferError(w, errInvalidName)
			return
		}
		vars["path"] = s.canonicalDir(name)
		if s.readAccessConf(s.getRealPath(r)).denied {
			transferError(w, os.ErrPermission)
			return
		}
		next.ServeHTTP(w, r)
	})
}
