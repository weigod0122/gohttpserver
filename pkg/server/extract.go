package server

import (
	"archive/zip"
	"context"
	"crypto/rand"
	"errors"
	"io"
	"io/fs"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"golang.org/x/text/encoding/simplifiedchinese"
)

// Decode only the ZIP entry, never the destination directory. Many writers
// omit the UTF-8 flag for ASCII or even valid multibyte UTF-8 names.
func zipEntryPath(f *zip.File) (string, error) {
	name := f.Name
	if !utf8.ValidString(name) {
		if f.Flags&(1<<11) != 0 {
			return "", errInvalidName
		}
		decoded, err := simplifiedchinese.GB18030.NewDecoder().String(name)
		if err != nil || strings.ContainsRune(decoded, utf8.RuneError) {
			return "", errInvalidName
		}
		name = decoded
	}
	name = strings.TrimSuffix(strings.ReplaceAll(name, "\\", "/"), "/")
	name = strings.TrimPrefix(name, "./")
	if !fs.ValidPath(name) {
		return "", errInvalidName
	}
	for part := range strings.SplitSeq(name, "/") {
		if err := checkFilename(part); err != nil {
			return "", err
		}
	}
	if !f.Mode().IsRegular() && !f.Mode().IsDir() {
		return "", errInvalidName
	}
	return filepath.FromSlash(name), nil
}

// Existing destinations may contain unrelated files. Unpack everything in an
// isolated directory on the same volume, then merge without replacing files.
func (s *HTTPStaticServer) extractArchive(req *http.Request, root *os.Root, dest string, source io.ReaderAt, size int64) error {
	zr, err := zip.NewReader(source, size)
	if err != nil {
		return errBadZip
	}
	limits := s.transferLimits()
	if len(zr.File) > limits.archiveFiles {
		return errTransferLimit
	}
	left := uint64(limits.extractBytes)
	paths := make([]string, len(zr.File))
	for i, f := range zr.File {
		if f.UncompressedSize64 > left {
			return errTransferLimit
		}
		left -= f.UncompressedSize64
		// Older GoHTTPServer directory archives include an explicit root entry.
		if f.Name == "./" && f.Mode().IsDir() {
			paths[i] = "."
			continue
		}
		paths[i], err = zipEntryPath(f)
		if err != nil {
			return err
		}
	}

	// A POST to a nonexistent directory must not leave it behind on failure.
	base := dest
	for {
		info, err := root.Lstat(base)
		if err == nil {
			if !info.IsDir() {
				return errConflict
			}
			break
		}
		if !errors.Is(err, fs.ErrNotExist) || base == "." {
			return err
		}
		base = filepath.Dir(base)
	}
	sub, err := filepath.Rel(base, dest)
	if err != nil {
		return err
	}
	stage := filepath.Join(base, uploadStagingPrefix+rand.Text())
	if err := root.Mkdir(stage, 0700); err != nil {
		return err
	}
	defer func() {
		if err := root.RemoveAll(stage); err != nil {
			log.Printf("cleaning up extracted files: %v", err)
		}
	}()
	staged, err := root.OpenRoot(stage)
	if err != nil {
		return err
	}
	defer staged.Close()
	if err := staged.MkdirAll(sub, 0755); err != nil {
		return err
	}
	for i, f := range zr.File {
		if err := req.Context().Err(); err != nil {
			return err
		}
		if err := stageZipEntry(req.Context(), staged, filepath.Join(sub, paths[i]), f); err != nil {
			return err
		}
	}

	limits.commitMu.Lock()
	defer limits.commitMu.Unlock()
	plan, err := s.planExtraction(req, root, staged, base)
	if err != nil {
		return err
	}
	return publishExtraction(req.Context(), root, stage, plan)
}

func stageZipEntry(ctx context.Context, stage *os.Root, path string, f *zip.File) error {
	if f.Mode().IsDir() {
		return stage.MkdirAll(path, 0755)
	}
	if err := stage.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	reader, err := f.Open()
	if err != nil {
		return errBadZip
	}
	defer reader.Close()
	out, err := stage.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644|(f.Mode().Perm()&0111))
	if err != nil {
		return err
	}
	// archive/zip checks the actual expanded length and CRC on the EOF read.
	n, copyErr := io.Copy(out, transferReader{ctx, reader})
	closeErr := out.Close()
	if copyErr != nil || uint64(n) != f.UncompressedSize64 {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		var pathErr *os.PathError
		if errors.As(copyErr, &pathErr) {
			return copyErr
		}
		return errBadZip
	}
	return closeErr
}

type extractedPath struct {
	src, dst string
	dir      bool
}

func (s *HTTPStaticServer) planExtraction(req *http.Request, root, staged *os.Root, base string) ([]extractedPath, error) {
	var plan []extractedPath
	policies := make(map[string]AccessConf)
	err := fs.WalkDir(staged.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if err := req.Context().Err(); err != nil {
			return err
		}
		if path == "." {
			return nil
		}
		rel := filepath.FromSlash(path)
		target := filepath.Join(base, rel)
		dir := filepath.Dir(target)
		policy, ok := policies[dir]
		if !ok {
			policy = s.readAccessConf(filepath.Join(s.Root, dir))
			if !policy.canUpload(req) {
				return fs.ErrPermission
			}
			policies[dir] = policy
		}
		if !policy.canAccess(entry.Name()) {
			return fs.ErrPermission
		}
		info, err := root.Lstat(target)
		if err == nil {
			if info.IsDir() && entry.IsDir() {
				return nil
			}
			return errConflict
		}
		if !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		plan = append(plan, extractedPath{rel, target, entry.IsDir()})
		return nil
	})
	return plan, err
}

// A link publishes a fully written file with no replacement, including when
// an external writer creates the target after preflight. Remove only this
// transaction's additions, children before parents, if publication fails.
func publishExtraction(ctx context.Context, root *os.Root, stage string, plan []extractedPath) error {
	for i, item := range plan {
		err := ctx.Err()
		if err == nil {
			if item.dir {
				err = root.Mkdir(item.dst, 0755)
			} else {
				err = publishNewFile(root, filepath.Join(stage, item.src), item.dst)
			}
		}
		if err != nil {
			for j := i - 1; j >= 0; j-- {
				if undoErr := root.Remove(plan[j].dst); undoErr != nil {
					log.Printf("rolling back ZIP extraction: %v", undoErr)
				}
			}
			return err
		}
	}
	return nil
}

func publishNewFile(root *os.Root, src, dst string) error {
	if err := root.Link(src, dst); err == nil || errors.Is(err, fs.ErrExist) {
		return err
	}
	// Some filesystems do not support hard links. Reserve the new path
	// exclusively before renaming, never replacing a pre-existing file.
	reservation, err := root.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	if err = reservation.Close(); err == nil {
		err = root.Rename(src, dst)
	}
	if err != nil {
		_ = root.Remove(dst)
	}
	return err
}

func unzipFile(filename, dest string) error {
	if dest == "" {
		dest = filepath.Dir(filename)
	}
	input, err := os.Open(filename)
	if err != nil {
		return err
	}
	defer input.Close()
	fi, err := input.Stat()
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(dest)
	if err != nil {
		return err
	}
	defer root.Close()
	s := &HTTPStaticServer{Root: dest, Upload: true}
	req, _ := http.NewRequest(http.MethodPost, "/", nil)
	return s.extractArchive(req, root, ".", input, fi.Size())
}
