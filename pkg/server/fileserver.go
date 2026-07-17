package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"html/template"
	"io"
	"io/ioutil"
	"log"
	"mime"
	"net/http"
	"net/url"
	"os"
	slashpath "path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-yaml/yaml"
	"github.com/gorilla/mux"
	"github.com/shogo82148/androidbinary/apk"
)

const YAMLCONF = ".ghs.yml"

const maxPlistResponseSize = 8 << 20
const uploadMemoryLimit = 1 << 20
const uploadStagingPrefix = ".gohttpserver-upload-"
const defaultPlistProxy = "https://plistproxy.herokuapp.com/plist"

var plistHTTPClient = &http.Client{Timeout: 30 * time.Second}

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
	Root            string
	Prefix          string
	Upload          bool
	Delete          bool
	Title           string
	Theme           string
	PlistProxy      string
	GoogleTrackerID string
	AuthType        string

	indexMu  sync.RWMutex
	indexes  []IndexFileItem
	dirSizes map[string]int64
	m        *mux.Router
	bufPool  sync.Pool // use sync.Pool caching buf to reduce gc ratio
}

func NewHTTPStaticServer(root string) *HTTPStaticServer {
	// if root == "" {
	// 	root = "./"
	// }
	// root = filepath.ToSlash(root)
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

	go func() {
		time.Sleep(1 * time.Second)
		for {
			startTime := time.Now()
			log.Println("Started making search index")
			s.makeIndex()
			log.Printf("Completed search index in %v", time.Since(startTime))
			//time.Sleep(time.Second * 1)
			time.Sleep(time.Minute * 10)
		}
	}()

	// routers for Apple *.ipa
	m.HandleFunc("/-/ipa/plist/{path:.*}", s.hPlist)
	m.HandleFunc("/-/ipa/link/{path:.*}", s.hIpaLink)

	m.HandleFunc("/{path:.*}", s.hIndex).Methods("GET", "HEAD")
	m.HandleFunc("/{path:.*}", s.hUploadOrMkdir).Methods("POST")
	m.HandleFunc("/{path:.*}", s.hDelete).Methods("DELETE")
	return s
}

func (s *HTTPStaticServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.m.ServeHTTP(w, r)
}

// Return real path with Seperator(/)
func (s *HTTPStaticServer) getRealPath(r *http.Request) string {
	path := mux.Vars(r)["path"]
	if !strings.HasPrefix(path, "/") {
		path = "/" + path
	}
	path = filepath.Clean(path) // prevent .. for safe issues
	relativePath, err := filepath.Rel(s.Prefix, path)
	if err != nil {
		relativePath = path
	}
	realPath := filepath.Join(s.Root, relativePath)
	return filepath.ToSlash(realPath)
}

func (s *HTTPStaticServer) hIndex(w http.ResponseWriter, r *http.Request) {
	path := mux.Vars(r)["path"]
	realPath := s.getRealPath(r)
	if r.FormValue("json") == "true" {
		s.hJSONList(w, r)
		return
	}

	if r.FormValue("op") == "info" {
		s.hInfo(w, r)
		return
	}

	if r.FormValue("op") == "archive" {
		s.hZip(w, r)
		return
	}

	log.Println("GET", path, realPath)
	if r.FormValue("raw") == "false" || isDir(realPath) {
		if r.Method == "HEAD" {
			return
		}
		renderHTML(w, "assets/index.html", s)
	} else {
		if filepath.Base(path) == YAMLCONF {
			auth := s.readAccessConf(realPath)
			if !auth.Delete {
				http.Error(w, "Security warning, not allowed to read", http.StatusForbidden)
				return
			}
		}
		if r.FormValue("download") == "true" {
			w.Header().Set("Content-Disposition", "attachment; filename="+strconv.Quote(filepath.Base(path)))
		}
		http.ServeFile(w, r, realPath)
	}
}

func (s *HTTPStaticServer) hDelete(w http.ResponseWriter, req *http.Request) {
	path := mux.Vars(req)["path"]
	realPath := s.getRealPath(req)
	// path = filepath.Clean(path) // for safe reason, prevent path contain ..
	auth := s.readAccessConf(realPath)
	if !auth.canDelete(req) {
		http.Error(w, "Delete forbidden", http.StatusForbidden)
		return
	}

	// TODO: path safe check
	err := os.RemoveAll(realPath)
	if err != nil {
		pathErr, ok := err.(*os.PathError)
		if ok {
			http.Error(w, pathErr.Op+" "+path+": "+pathErr.Err.Error(), 500)
		} else {
			http.Error(w, err.Error(), 500)
		}
		return
	}
	w.Write([]byte("Success"))
}

func (s *HTTPStaticServer) hUploadOrMkdir(w http.ResponseWriter, req *http.Request) {
	dirpath := s.getRealPath(req)
	parseErr := req.ParseMultipartForm(uploadMemoryLimit)
	defer func() {
		if req.MultipartForm != nil {
			req.MultipartForm.RemoveAll()
		}
	}()
	if parseErr != nil && parseErr != http.ErrNotMultipart {
		log.Println("Parse multipart form:", parseErr)
		http.Error(w, parseErr.Error(), http.StatusBadRequest)
		return
	}

	// check auth
	auth := s.readAccessConf(dirpath)
	if !auth.canUpload(req) {
		http.Error(w, "Upload forbidden", http.StatusForbidden)
		return
	}

	file, header, err := req.FormFile("file")
	missingFile := err == http.ErrMissingFile || err == http.ErrNotMultipart
	defer func() {
		if file != nil {
			file.Close()
		}
	}()
	if err != nil && !missingFile {
		log.Println("Parse form file:", err)
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	if _, err := os.Stat(dirpath); os.IsNotExist(err) {
		if err := os.MkdirAll(dirpath, os.ModePerm); err != nil {
			log.Println("Create directory:", err)
			http.Error(w, "Directory create "+err.Error(), http.StatusInternalServerError)
			return
		}
	}

	if missingFile || file == nil { // only mkdir
		w.Header().Set("Content-Type", "application/json;charset=utf-8")
		json.NewEncoder(w).Encode(map[string]interface{}{
			"success":     true,
			"destination": dirpath,
		})
		return
	}

	filename := req.FormValue("filename")
	if filename == "" {
		filename = header.Filename
	}
	if err := checkFilename(filename); err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}

	dstPath := filepath.Join(dirpath, filename)

	if err := s.replaceFileAtomically(dstPath, file); err != nil {
		log.Println("Handle upload file:", err)
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json;charset=utf-8")

	if req.FormValue("unzip") == "true" {
		err = unzipFile(dstPath, dirpath)
		os.Remove(dstPath)
		message := "success"
		if err != nil {
			message = err.Error()
		}
		json.NewEncoder(w).Encode(map[string]interface{}{
			"success":     err == nil,
			"description": message,
		})
		return
	}

	json.NewEncoder(w).Encode(map[string]interface{}{
		"success":     true,
		"destination": dstPath,
	})
}

func (s *HTTPStaticServer) replaceFileAtomically(dstPath string, src io.Reader) (err error) {
	dir := filepath.Dir(dstPath)
	staging, err := os.CreateTemp(dir, uploadStagingPrefix+"*")
	if err != nil {
		return fmt.Errorf("create upload staging file: %w", err)
	}
	stagingPath := staging.Name()
	committed := false
	defer func() {
		if !committed {
			staging.Close()
			os.Remove(stagingPath)
		}
	}()

	mode := os.FileMode(0644)
	if info, statErr := os.Stat(dstPath); statErr == nil {
		mode = info.Mode().Perm()
	}
	if err := staging.Chmod(mode); err != nil {
		return fmt.Errorf("set upload staging permissions: %w", err)
	}

	buf := s.bufPool.Get().([]byte)
	defer s.bufPool.Put(buf)
	if _, err := io.CopyBuffer(staging, src, buf); err != nil {
		return fmt.Errorf("write upload staging file: %w", err)
	}
	if err := staging.Close(); err != nil {
		return fmt.Errorf("close upload staging file: %w", err)
	}
	if err := os.Rename(stagingPath, dstPath); err != nil {
		return fmt.Errorf("commit uploaded file: %w", err)
	}
	committed = true
	return nil
}

type FileJSONInfo struct {
	Name    string      `json:"name"`
	Type    string      `json:"type"`
	Size    int64       `json:"size"`
	Path    string      `json:"path"`
	ModTime int64       `json:"mtime"`
	Extra   interface{} `json:"extra,omitempty"`
}

// path should be absolute
func parseApkInfo(path string) (ai *ApkInfo) {
	defer func() {
		if err := recover(); err != nil {
			log.Println("parse-apk-info panic:", err)
		}
	}()
	apkf, err := apk.OpenFile(path)
	if err != nil {
		return
	}
	defer apkf.Close()
	ai = &ApkInfo{}
	ai.MainActivity, _ = apkf.MainActivity()
	ai.PackageName = apkf.PackageName()
	ai.Version.Code = apkf.Manifest().VersionCode
	ai.Version.Name = apkf.Manifest().VersionName
	return
}

func (s *HTTPStaticServer) hInfo(w http.ResponseWriter, r *http.Request) {
	path := mux.Vars(r)["path"]
	relPath := s.getRealPath(r)

	fi, err := os.Stat(relPath)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	fji := &FileJSONInfo{
		Name:    fi.Name(),
		Size:    fi.Size(),
		Path:    path,
		ModTime: fi.ModTime().UnixNano() / 1e6,
	}
	ext := filepath.Ext(path)
	switch ext {
	case ".md":
		fji.Type = "markdown"
	case ".apk":
		fji.Type = "apk"
		fji.Extra = parseApkInfo(relPath)
	case "":
		fji.Type = "dir"
	default:
		fji.Type = "text"
	}
	data, _ := json.Marshal(fji)
	w.Header().Set("Content-Type", "application/json")
	w.Write(data)
}

func (s *HTTPStaticServer) hZip(w http.ResponseWriter, r *http.Request) {
	CompressToZip(w, s.getRealPath(r))
}

func (s *HTTPStaticServer) hUnzip(w http.ResponseWriter, r *http.Request) {
	vars := mux.Vars(r)
	zipPath, path := vars["zip_path"], vars["path"]
	ctype := mime.TypeByExtension(filepath.Ext(path))
	if ctype != "" {
		w.Header().Set("Content-Type", ctype)
	}
	err := ExtractFromZip(filepath.Join(s.Root, zipPath), path, w)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
}

func combineURL(r *http.Request, path string) *url.URL {
	return &url.URL{
		Scheme: r.URL.Scheme,
		Host:   r.Host,
		Path:   path,
	}
}

func (s *HTTPStaticServer) hPlist(w http.ResponseWriter, r *http.Request) {
	path := mux.Vars(r)["path"]
	// rename *.plist to *.ipa
	if filepath.Ext(path) == ".plist" {
		path = path[0:len(path)-6] + ".ipa"
	}

	relPath := s.getRealPath(r)
	plinfo, err := parseIPA(relPath)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}

	scheme := "http"
	if r.TLS != nil {
		scheme = "https"
	}
	baseURL := &url.URL{
		Scheme: scheme,
		Host:   r.Host,
	}
	data, err := generateDownloadPlist(baseURL, path, plinfo)
	if err != nil {
		http.Error(w, err.Error(), 500)
		return
	}
	w.Header().Set("Content-Type", "text/xml")
	w.Write(data)
}

func (s *HTTPStaticServer) hIpaLink(w http.ResponseWriter, r *http.Request) {
	path := mux.Vars(r)["path"]
	var plistUrl string

	if r.URL.Scheme == "https" {
		plistUrl = combineURL(r, "/-/ipa/plist/"+path).String()
	} else if s.PlistProxy != "" {
		httpPlistLink := "http://" + r.Host + "/-/ipa/plist/" + path
		url, err := s.genPlistLink(httpPlistLink)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		plistUrl = url
	} else {
		http.Error(w, "500: Server should be https:// or provide valid plistproxy", 500)
		return
	}

	w.Header().Set("Content-Type", "text/html")
	log.Println("PlistURL:", plistUrl)
	renderHTML(w, "assets/ipa-install.html", map[string]string{
		"Name":      filepath.Base(path),
		"PlistLink": plistUrl,
	})
}

func (s *HTTPStaticServer) genPlistLink(httpPlistLink string) (plistUrl string, err error) {
	// Maybe need a proxy, a little slowly now.
	pp := s.PlistProxy
	if pp == "" {
		pp = defaultPlistProxy
	}
	resp, err := plistHTTPClient.Get(httpPlistLink)
	if err != nil {
		return
	}
	defer resp.Body.Close()

	data, err := readAtMost(resp.Body, maxPlistResponseSize)
	if err != nil {
		return "", err
	}
	req, err := http.NewRequest(http.MethodPost, pp, bytes.NewReader(data))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "text/xml")
	retData, err := plistHTTPClient.Do(req)
	if err != nil {
		return
	}
	defer retData.Body.Close()

	jsonData, err := readAtMost(retData.Body, maxPlistResponseSize)
	if err != nil {
		return "", err
	}
	var ret map[string]string
	if err = json.Unmarshal(jsonData, &ret); err != nil {
		return
	}
	plistUrl = pp + "/" + ret["key"]
	return
}

func readAtMost(r io.Reader, limit int64) ([]byte, error) {
	data, err := ioutil.ReadAll(io.LimitReader(r, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(data)) > limit {
		return nil, fmt.Errorf("response exceeds %d bytes", limit)
	}
	return data, nil
}

func (s *HTTPStaticServer) hFileOrDirectory(w http.ResponseWriter, r *http.Request) {
	http.ServeFile(w, r, s.getRealPath(r))
}

type HTTPFileInfo struct {
	Name    string `json:"name"`
	Path    string `json:"path"`
	Type    string `json:"type"`
	Size    int64  `json:"size"`
	ModTime int64  `json:"mtime"`
}

type AccessTable struct {
	Regex   string `yaml:"regex"`
	Allow   bool   `yaml:"allow"`
	pattern *regexp.Regexp
}

type UserControl struct {
	Email string
	// Access bool
	Upload bool
	Delete bool
	Token  string
}

type AccessConf struct {
	Upload       bool          `yaml:"upload" json:"upload"`
	Delete       bool          `yaml:"delete" json:"delete"`
	Users        []UserControl `yaml:"users" json:"users"`
	AccessTables []AccessTable `yaml:"accessTables"`
}

func (c *AccessConf) compileAccessTables() {
	for i := range c.AccessTables {
		c.AccessTables[i].pattern, _ = regexp.Compile(c.AccessTables[i].Regex)
	}
}

func (c *AccessConf) canAccess(fileName string) bool {
	for _, table := range c.AccessTables {
		// skip wrong format regex
		if table.pattern == nil {
			continue
		}
		if table.pattern.MatchString(fileName) {
			return table.Allow
		}
	}
	return true
}

func (c *AccessConf) canDelete(r *http.Request) bool {
	session, err := store.New(r, defaultSessionName)
	if err != nil {
		return c.Delete
	}
	val := session.Values["user"]
	if val == nil {
		return c.Delete
	}
	userInfo := val.(*UserInfo)
	for _, rule := range c.Users {
		if rule.Email == userInfo.Email {
			return rule.Delete
		}
	}
	return c.Delete
}

func (c *AccessConf) canUploadByToken(token string) bool {
	for _, rule := range c.Users {
		if rule.Token == token {
			return rule.Upload
		}
	}
	return c.Upload
}

func (c *AccessConf) canUpload(r *http.Request) bool {
	token := r.FormValue("token")
	if token != "" {
		return c.canUploadByToken(token)
	}
	session, err := store.New(r, defaultSessionName)
	if err != nil {
		return c.Upload
	}
	val := session.Values["user"]
	if val == nil {
		return c.Upload
	}
	userInfo := val.(*UserInfo)

	for _, rule := range c.Users {
		if rule.Email == userInfo.Email {
			return rule.Upload
		}
	}
	return c.Upload
}

func (s *HTTPStaticServer) hJSONList(w http.ResponseWriter, r *http.Request) {
	requestPath := mux.Vars(r)["path"]
	realPath := s.getRealPath(r)
	search := r.FormValue("search")
	auth := s.readAccessConf(realPath)
	auth.compileAccessTables()
	auth.Upload = auth.canUpload(r)
	auth.Delete = auth.canDelete(r)

	lrs := make([]HTTPFileInfo, 0, 50)
	if search != "" {
		results := s.findIndex(search, requestPath, 50)
		for _, item := range results {
			if !auth.canAccess(slashpath.Base(item.Path)) {
				continue
			}
			name, err := filepath.Rel(requestPath, item.Path)
			if err != nil {
				log.Println(requestPath, item.Path, err)
				name = item.Path
			}
			lrs = append(lrs, HTTPFileInfo{
				Name:    filepath.ToSlash(name),
				Path:    item.Path,
				Type:    "file",
				Size:    item.Size,
				ModTime: item.ModTime,
			})
		}
	} else {
		infos, err := ioutil.ReadDir(realPath)
		if err != nil {
			http.Error(w, err.Error(), 500)
			return
		}
		for _, info := range infos {
			if isUploadStagingFile(info.Name()) {
				continue
			}
			if !auth.canAccess(info.Name()) {
				continue
			}
			path := filepath.Join(requestPath, info.Name())
			lr := HTTPFileInfo{
				Name:    info.Name(),
				Path:    path,
				ModTime: info.ModTime().UnixNano() / 1e6,
			}
			if info.IsDir() {
				name := deepPath(realPath, info.Name())
				lr.Name = name
				lr.Path = filepath.Join(filepath.Dir(path), name)
				lr.Type = "dir"
				lr.Size = s.historyDirSize(lr.Path)
			} else {
				lr.Type = "file"
				lr.Size = info.Size()
			}
			lrs = append(lrs, lr)
		}
	}

	data, _ := json.Marshal(map[string]interface{}{
		"files": lrs,
		"auth":  auth,
	})
	w.Header().Set("Content-Type", "application/json")
	w.Write(data)
}

func (s *HTTPStaticServer) makeIndex() error {
	indexes := make([]IndexFileItem, 0)
	dirSizes := make(map[string]int64)
	var err = filepath.Walk(s.Root, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			log.Printf("WARN: Visit path: %s error: %v", strconv.Quote(path), err)
			return filepath.SkipDir
			// return err
		}
		if info.IsDir() {
			return nil
		}
		if isUploadStagingFile(info.Name()) {
			return nil
		}

		relPath, relErr := filepath.Rel(s.Root, path)
		if relErr != nil {
			return relErr
		}
		relPath = filepath.ToSlash(relPath)
		indexes = append(indexes, IndexFileItem{
			Path:    relPath,
			Size:    info.Size(),
			ModTime: info.ModTime().UnixNano() / 1e6,
		})
		for dir := slashpath.Dir(relPath); dir != "." && dir != "/" && dir != ""; dir = slashpath.Dir(dir) {
			dirSizes[dir] += info.Size()
		}
		return nil
	})
	if err != nil {
		return err
	}
	s.indexMu.Lock()
	s.indexes = indexes
	s.dirSizes = dirSizes
	s.indexMu.Unlock()
	return nil
}

func (s *HTTPStaticServer) historyDirSize(dir string) int64 {
	dir = strings.Trim(filepath.ToSlash(dir), "/")
	s.indexMu.RLock()
	size := s.dirSizes[dir]
	s.indexMu.RUnlock()
	return size
}

type searchTerm struct {
	text     string
	contains bool
}

func (s *HTTPStaticServer) findIndex(text, prefix string, limit int) []IndexFileItem {
	if limit <= 0 {
		return nil
	}
	keywords := strings.Fields(strings.ToLower(text))
	terms := make([]searchTerm, 0, len(keywords))
	for _, keyword := range keywords {
		contains := true
		if strings.HasPrefix(keyword, "-") {
			contains = false
			keyword = keyword[1:]
		}
		if keyword != "" {
			terms = append(terms, searchTerm{text: keyword, contains: contains})
		}
	}
	prefix = strings.Trim(filepath.ToSlash(prefix), "/")
	ret := make([]IndexFileItem, 0, limit)
	s.indexMu.RLock()
	defer s.indexMu.RUnlock()
	for _, item := range s.indexes {
		if prefix != "" && item.Path != prefix && !strings.HasPrefix(item.Path, prefix+"/") {
			continue
		}
		ok := true
		lowerPath := strings.ToLower(item.Path)
		for _, term := range terms {
			ok = term.contains == strings.Contains(lowerPath, term.text)
			if !ok {
				break
			}
		}
		if ok {
			ret = append(ret, item)
			if len(ret) == limit {
				break
			}
		}
	}
	return ret
}

func (s *HTTPStaticServer) defaultAccessConf() AccessConf {
	return AccessConf{
		Upload: s.Upload,
		Delete: s.Delete,
	}
}

func (s *HTTPStaticServer) readAccessConf(realPath string) (ac AccessConf) {
	relativePath, err := filepath.Rel(s.Root, realPath)
	if err != nil || relativePath == "." || relativePath == "" { // actually relativePath is always "." if root == realPath
		ac = s.defaultAccessConf()
		realPath = s.Root
	} else {
		parentPath := filepath.Dir(realPath)
		ac = s.readAccessConf(parentPath)
	}
	if isFile(realPath) {
		realPath = filepath.Dir(realPath)
	}
	cfgFile := filepath.Join(realPath, YAMLCONF)
	data, err := ioutil.ReadFile(cfgFile)
	if err != nil {
		if os.IsNotExist(err) {
			return
		}
		log.Printf("Err read .ghs.yml: %v", err)
	}
	err = yaml.Unmarshal(data, &ac)
	if err != nil {
		log.Printf("Err format .ghs.yml: %v", err)
	}
	return
}

func deepPath(basedir, name string) string {
	// loop max 5, incase of for loop not finished
	maxDepth := 5
	for depth := 0; depth <= maxDepth; depth += 1 {
		dir, err := os.Open(filepath.Join(basedir, name))
		if err != nil {
			break
		}
		finfos, readErr := dir.Readdir(2)
		dir.Close()
		if readErr != nil && readErr != io.EOF || len(finfos) != 1 {
			break
		}
		if finfos[0].IsDir() {
			name = filepath.ToSlash(filepath.Join(name, finfos[0].Name()))
		} else {
			break
		}
	}
	return name
}

func assetsContent(name string) string {
	fd, err := Assets.Open(name)
	if err != nil {
		panic(err)
	}
	defer fd.Close()
	data, err := ioutil.ReadAll(fd)
	if err != nil {
		panic(err)
	}
	return string(data)
}

// TODO: I need to read more abouthtml/template
var (
	funcMap template.FuncMap
)

func init() {
	funcMap = template.FuncMap{
		"title": strings.Title,
		"urlhash": func(path string) string {
			httpFile, err := Assets.Open(path)
			if err != nil {
				return path + "#no-such-file"
			}
			defer httpFile.Close()
			info, err := httpFile.Stat()
			if err != nil {
				return path + "#stat-error"
			}
			return fmt.Sprintf("%s?t=%d", path, info.ModTime().Unix())
		},
	}
}

var (
	_tmpls  = make(map[string]*template.Template)
	tmplsMu sync.RWMutex
)

func renderHTML(w http.ResponseWriter, name string, v interface{}) {
	tmplsMu.RLock()
	if t, ok := _tmpls[name]; ok {
		tmplsMu.RUnlock()
		t.Execute(w, v)
		return
	}
	tmplsMu.RUnlock()

	tmplsMu.Lock()
	defer tmplsMu.Unlock()
	if t, ok := _tmpls[name]; ok {
		t.Execute(w, v)
		return
	}
	t := template.Must(template.New(name).Funcs(funcMap).Delims("[[", "]]").Parse(assetsContent(name)))
	_tmpls[name] = t
	t.Execute(w, v)
}

func checkFilename(name string) error {
	if strings.ContainsAny(name, "\\/:*<>|") {
		return errors.New("Name should not contains \\/:*<>|")
	}
	if isUploadStagingFile(name) {
		return errors.New("Name uses a reserved upload prefix")
	}
	return nil
}

func isUploadStagingFile(name string) bool {
	return strings.HasPrefix(filepath.Base(name), uploadStagingPrefix)
}
