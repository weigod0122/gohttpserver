package server

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"log"
	"math"
	"mime/multipart"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"github.com/weigod0122/gohttpserver/pkg/config"
)

// Admission limits are per server, not per client. Expensive copies run in
// parallel. Publication of prepared files is serialized with other mutations.
type transferLimits struct {
	uploads, archives, extracts             chan struct{}
	uploadBytes, archiveBytes, extractBytes int64
	archiveFiles                            int
	commitMu                                sync.Mutex
}

func newTransferLimits(cfg config.Config) *transferLimits {
	return &transferLimits{
		uploads:      make(chan struct{}, cfg.MaxUploads),
		archives:     make(chan struct{}, cfg.MaxArchives),
		extracts:     make(chan struct{}, cfg.MaxExtracts),
		uploadBytes:  cfg.MaxUploadBytes,
		archiveBytes: cfg.MaxArchiveBytes,
		extractBytes: cfg.MaxExtractBytes,
		archiveFiles: cfg.MaxArchiveFiles,
	}
}

var defaultTransfers = newTransferLimits(config.Default())

func (s *HTTPStaticServer) transferLimits() *transferLimits {
	if s.transfers != nil {
		return s.transfers
	}
	return defaultTransfers
}

func admit(slots chan struct{}) bool {
	select {
	case slots <- struct{}{}:
		return true
	default:
		return false
	}
}

var (
	errTransferBusy  = errors.New("too many concurrent transfers, try again later")
	errTransferLimit = errors.New("transfer byte or entry limit exceeded")
	errConflict      = errors.New("a file or folder with that name already exists")
	errInvalidName   = errors.New("invalid or reserved name")
	errInvalidForm   = errors.New("invalid upload form")
	errBadZip        = errors.New("invalid ZIP archive")
)

func transferError(w http.ResponseWriter, err error) {
	status, message := http.StatusInternalServerError, "file operation failed"
	var tooLarge *http.MaxBytesError
	switch {
	case errors.Is(err, errTransferBusy):
		w.Header().Set("Retry-After", "1")
		status, message = http.StatusTooManyRequests, errTransferBusy.Error()
	case errors.Is(err, errTransferLimit), errors.As(err, &tooLarge), errors.Is(err, multipart.ErrMessageTooLarge):
		status, message = http.StatusRequestEntityTooLarge, errTransferLimit.Error()
	case errors.Is(err, fs.ErrExist), errors.Is(err, errConflict):
		status, message = http.StatusConflict, errConflict.Error()
	case errors.Is(err, fs.ErrPermission):
		status, message = http.StatusForbidden, "permission denied"
	case errors.Is(err, fs.ErrNotExist):
		status, message = http.StatusNotFound, "file or folder not found"
	case errors.Is(err, errInvalidName), errors.Is(err, errInvalidForm), errors.Is(err, errBadZip):
		status, message = http.StatusBadRequest, err.Error()
	case errors.Is(err, context.Canceled), errors.Is(err, context.DeadlineExceeded):
		status, message = http.StatusRequestTimeout, "transfer cancelled"
	default:
		log.Printf("file operation failed: %v", err)
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{"success": false, "description": message})
}

func transferSuccess(w http.ResponseWriter, destination string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_ = json.NewEncoder(w).Encode(map[string]any{"success": true, "destination": filepath.ToSlash(destination)})
}

func checkFilename(name string) error {
	if name == "." || name == ".." || !filepath.IsLocal(name) || strings.ContainsAny(name, "\x00\\/:*<>|") ||
		strings.EqualFold(name, YAMLCONF) || isUploadStagingFile(name) {
		return errInvalidName
	}
	return nil
}

type transferReader struct {
	ctx context.Context
	src io.Reader
}

func (r transferReader) Read(p []byte) (int, error) {
	if err := r.ctx.Err(); err != nil {
		return 0, err
	}
	return r.src.Read(p)
}

func (s *HTTPStaticServer) hDelete(w http.ResponseWriter, req *http.Request) {
	dst := s.getRealPath(req)
	rel, err := filepath.Rel(s.Root, dst)
	if err != nil || !filepath.IsLocal(rel) || rel == "." {
		transferError(w, fs.ErrPermission)
		return
	}
	root, err := os.OpenRoot(s.Root)
	if err != nil {
		transferError(w, err)
		return
	}
	defer root.Close()
	if err := s.deleteEntry(req, root, rel); err != nil {
		transferError(w, err)
		return
	}
	s.refreshPath(dst)
	transferSuccess(w, rel)
}

func (s *HTTPStaticServer) deleteEntry(req *http.Request, root *os.Root, rel string) error {
	limits := s.transferLimits()
	limits.commitMu.Lock()
	defer limits.commitMu.Unlock()
	auth := s.readAccessConf(filepath.Join(s.Root, rel))
	if !auth.canDelete(req) {
		return fs.ErrPermission
	}
	if err := s.walkVisible(req, root, rel, true, nil); err != nil {
		return err
	}
	if err := req.Context().Err(); err != nil {
		return err
	}
	return root.RemoveAll(rel)
}

func (s *HTTPStaticServer) hUploadOrMkdir(w http.ResponseWriter, req *http.Request) {
	limits := s.transferLimits()
	if !admit(limits.uploads) {
		transferError(w, errTransferBusy)
		return
	}
	defer func() { <-limits.uploads }()

	// Bound both file data and multipart overhead. Parse before checking the
	// permission because clients may append the form token after the file.
	bodyLimit := min(limits.uploadBytes, math.MaxInt64-uploadMemoryLimit) + uploadMemoryLimit
	req.Body = http.MaxBytesReader(w, req.Body, bodyLimit)
	parseErr := req.ParseMultipartForm(uploadMemoryLimit)
	if req.MultipartForm != nil {
		defer req.MultipartForm.RemoveAll()
	}
	if parseErr != nil && !errors.Is(parseErr, http.ErrNotMultipart) {
		var tooLarge *http.MaxBytesError
		if !errors.As(parseErr, &tooLarge) && !errors.Is(parseErr, multipart.ErrMessageTooLarge) {
			parseErr = errInvalidForm
		}
		transferError(w, parseErr)
		return
	}
	dir, err := filepath.Rel(s.Root, s.getRealPath(req))
	if err != nil || !filepath.IsLocal(dir) {
		transferError(w, fs.ErrPermission)
		return
	}
	root, err := os.OpenRoot(s.Root)
	if err != nil {
		transferError(w, err)
		return
	}
	defer root.Close()
	dst, err := s.upload(req, root, dir)
	if err != nil {
		transferError(w, err)
		return
	}
	s.refreshPath(filepath.Join(s.Root, dst))
	transferSuccess(w, dst)
}

func (s *HTTPStaticServer) upload(req *http.Request, root *os.Root, dir string) (string, error) {
	if err := req.Context().Err(); err != nil {
		return "", err
	}
	if dir != "." {
		for part := range strings.SplitSeq(filepath.ToSlash(dir), "/") {
			if err := checkFilename(part); err != nil {
				return "", err
			}
		}
	}
	auth := s.readAccessConf(filepath.Join(s.Root, dir))
	if !auth.canUpload(req) {
		return "", fs.ErrPermission
	}
	limits := s.transferLimits()
	if req.MultipartForm == nil {
		if req.ContentLength != 0 || req.FormValue("unzip") == "true" {
			return "", errInvalidForm
		}
		limits.commitMu.Lock()
		defer limits.commitMu.Unlock()
		return dir, ensureFolder(root, dir)
	}
	headers := req.MultipartForm.File["file"]
	if len(headers) != 1 || len(req.MultipartForm.File) != 1 {
		return "", errInvalidForm
	}
	header := headers[0]
	if header.Size > limits.uploadBytes {
		return "", errTransferLimit
	}
	name := req.FormValue("filename")
	if name == "" {
		name = header.Filename
	}
	if err := checkFilename(name); err != nil {
		return "", err
	}
	file, err := header.Open()
	if err != nil {
		return "", err
	}
	defer file.Close()

	if req.FormValue("unzip") == "true" {
		if !admit(limits.extracts) {
			return "", errTransferBusy
		}
		defer func() { <-limits.extracts }()
		return dir, s.extractArchive(req, root, dir, file, header.Size)
	}
	// Resolve an existing filename before checking the rule or replacing it.
	// Keep the spelling aligned with the index on case-insensitive filesystems.
	target := filepath.FromSlash(s.canonicalDir(filepath.Join(dir, name)))
	if !auth.canAccess(filepath.Base(target)) {
		return "", fs.ErrPermission
	}
	return target, s.writeFile(req.Context(), root, target, file)
}

func (s *HTTPStaticServer) replaceFileAtomically(dstPath string, src io.Reader) error {
	root, err := os.OpenRoot(s.Root)
	if err != nil {
		return err
	}
	defer root.Close()
	rel, err := filepath.Rel(s.Root, dstPath)
	if err != nil || !filepath.IsLocal(rel) {
		return fs.ErrPermission
	}
	return s.writeFile(context.Background(), root, rel, src)
}

func ensureFolder(root *os.Root, dir string) error {
	info, err := root.Lstat(dir)
	if errors.Is(err, fs.ErrNotExist) {
		return root.MkdirAll(dir, 0755)
	}
	if err == nil && !info.IsDir() {
		return errConflict
	}
	return err
}

func (s *HTTPStaticServer) writeFile(ctx context.Context, root *os.Root, target string, src io.Reader) error {
	dir := filepath.Dir(target)
	tmp := filepath.Join(dir, uploadStagingPrefix+rand.Text())
	limits := s.transferLimits()
	limits.commitMu.Lock()
	if err := ensureFolder(root, dir); err != nil {
		limits.commitMu.Unlock()
		return err
	}
	file, err := root.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
	limits.commitMu.Unlock()
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	mode := os.FileMode(0644)
	if info, statErr := root.Lstat(target); statErr == nil {
		if !info.Mode().IsRegular() {
			file.Close()
			return errConflict
		}
		mode = info.Mode().Perm()
	} else if !errors.Is(statErr, os.ErrNotExist) {
		file.Close()
		return statErr
	}
	buf, _ := s.bufPool.Get().([]byte)
	if len(buf) > 0 {
		defer s.bufPool.Put(buf)
	}
	_, err = io.CopyBuffer(file, transferReader{ctx, src}, buf)
	if err == nil {
		err = file.Chmod(mode)
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}

	limits.commitMu.Lock()
	defer limits.commitMu.Unlock()
	if err := ctx.Err(); err != nil {
		return err
	}
	return root.Rename(tmp, target)
}
