package server

import (
	"archive/zip"
	"context"
	"errors"
	"io"
	"io/fs"
	"log"
	"mime"
	"net/http"
	"os"
	"path/filepath"
	"strings"
)

// Walk each directory under its own policy. Archives omit hidden entries.
// A recursive deletion must be permitted for every entry before it starts.
func (s *HTTPStaticServer) walkVisible(r *http.Request, root *os.Root, name string, deleting bool, visit func(string, fs.FileInfo) error) error {
	base := filepath.ToSlash(name)
	policies := make(map[string]AccessConf)
	return fs.WalkDir(root.FS(), base, func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := r.Context().Err(); err != nil {
			return err
		}
		rel := filepath.FromSlash(path)
		if path != base {
			parent := policies[filepath.Dir(rel)]
			if !parent.canAccess(entry.Name()) || !(entry.IsDir() || entry.Type().IsRegular()) {
				if deleting {
					return fs.ErrPermission
				}
				if entry.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
		}
		if entry.IsDir() {
			policy := s.readAccessConf(filepath.Join(s.Root, rel))
			if policy.denied || (deleting && !policy.canDelete(r)) {
				if deleting || path == base {
					return fs.ErrPermission
				}
				return fs.SkipDir
			}
			policies[rel] = policy
		}
		if visit == nil || path == base {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		return visit(rel, info)
	})
}

type Zip struct {
	*zip.Writer
}

// Add preserves the public single-entry writer for library users.
func (z *Zip) Add(relpath, abspath string) error {
	root, err := os.OpenRoot(filepath.Dir(abspath))
	if err != nil {
		return err
	}
	defer root.Close()
	name := filepath.Base(abspath)
	info, err := root.Lstat(name)
	if err != nil {
		return err
	}
	return z.add(context.Background(), root, archiveEntry{name, strings.TrimLeft(filepath.ToSlash(relpath), "/"), info})
}

type archiveEntry struct {
	source string
	name   string
	info   fs.FileInfo
}

func (z *Zip) add(ctx context.Context, root *os.Root, entry archiveEntry) error {
	if !fs.ValidPath(entry.name) || strings.Contains(entry.name, "\\") {
		return errInvalidName
	}
	header, err := zip.FileInfoHeader(entry.info)
	if err != nil {
		return err
	}
	header.Name = entry.name
	if entry.info.IsDir() {
		header.Name += "/"
		_, err = z.CreateHeader(header)
		return err
	}
	if !entry.info.Mode().IsRegular() {
		return fs.ErrPermission
	}
	f, err := root.Open(entry.source)
	if err != nil {
		return err
	}
	defer f.Close()
	// A replaced or grown file must not invalidate the preflight byte limit.
	current, err := f.Stat()
	if err != nil {
		return err
	}
	if !os.SameFile(entry.info, current) || current.Size() != entry.info.Size() || !current.ModTime().Equal(entry.info.ModTime()) {
		return errConflict
	}
	header.Method = zip.Deflate
	writer, err := z.CreateHeader(header)
	if err != nil {
		return err
	}
	_, err = io.CopyN(writer, transferReader{ctx, f}, entry.info.Size())
	return err
}

// CompressToZip serves an archive with the default limits and the directory's
// own policy, retaining the public entry point for callers outside HTTPStaticServer.
func CompressToZip(w http.ResponseWriter, rootDir string) {
	s := &HTTPStaticServer{Root: filepath.Clean(rootDir)}
	r, _ := http.NewRequest(http.MethodGet, "/", nil)
	s.hZip(w, r)
}

func (s *HTTPStaticServer) hZip(w http.ResponseWriter, r *http.Request) {
	limits := s.transferLimits()
	if !admit(limits.archives) {
		transferError(w, errTransferBusy)
		return
	}
	defer func() { <-limits.archives }()
	root, err := os.OpenRoot(s.Root)
	if err != nil {
		transferError(w, err)
		return
	}
	defer root.Close()
	dir := s.getRealPath(r)
	base, err := filepath.Rel(s.Root, dir)
	if err != nil || !filepath.IsLocal(base) {
		transferError(w, fs.ErrPermission)
		return
	}
	fi, err := root.Lstat(base)
	if err != nil {
		transferError(w, err)
		return
	}
	if !fi.IsDir() {
		transferError(w, errConflict)
		return
	}

	// Fail before sending any bytes when the directory exceeds configured limits.
	var entries []archiveEntry
	left := limits.archiveBytes
	err = s.walkVisible(r, root, base, false, func(path string, info fs.FileInfo) error {
		if len(entries) >= limits.archiveFiles {
			return errTransferLimit
		}
		if !info.IsDir() {
			if info.Size() > left {
				return errTransferLimit
			}
			left -= info.Size()
		}
		name, err := filepath.Rel(base, path)
		if err != nil {
			return err
		}
		entries = append(entries, archiveEntry{path, filepath.ToSlash(name), info})
		return nil
	})
	if err != nil {
		transferError(w, err)
		return
	}
	filename := filepath.Base(dir)
	if filename == "." || filename == string(filepath.Separator) {
		filename = "archive"
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": filename + ".zip"}))
	if r.Method == http.MethodHead {
		return
	}

	zw := &Zip{zip.NewWriter(w)}
	for _, entry := range entries {
		err = r.Context().Err()
		if err == nil {
			err = zw.add(r.Context(), root, entry)
		}
		if err != nil {
			break
		}
	}
	if err == nil {
		err = zw.Close()
	}
	if err != nil {
		// Returning normally could publish an incomplete archive as HTTP 200.
		if !errors.Is(err, context.Canceled) {
			log.Printf("archive stream failed: %v", err)
		}
		panic(http.ErrAbortHandler)
	}
}
