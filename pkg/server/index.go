package server

import (
	"context"
	"errors"
	"io/fs"
	"log"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"golang.org/x/text/unicode/norm"
)

// Readers take a reference to a sorted immutable slice. Index writers serialize
// disk scans and publication, so a periodic rebuild cannot undo a newer write.
func (s *HTTPStaticServer) snapshot() []IndexFileItem {
	s.indexMu.RLock()
	defer s.indexMu.RUnlock()
	return s.indexes
}

func (s *HTTPStaticServer) historyDirSize(dir string) int64 {
	s.indexMu.RLock()
	defer s.indexMu.RUnlock()
	return s.dirSizes[path.Clean(strings.Trim(filepath.ToSlash(dir), "/"))]
}

func (s *HTTPStaticServer) scan(ctx context.Context, start string) ([]IndexFileItem, error) {
	items := make([]IndexFileItem, 0)
	err := filepath.WalkDir(start, func(name string, entry fs.DirEntry, err error) error {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if err != nil {
			if name != start && (os.IsNotExist(err) || os.IsPermission(err)) {
				return nil
			}
			return err
		}
		if name != filepath.Clean(s.Root) && (isUploadStagingFile(entry.Name()) || strings.EqualFold(entry.Name(), YAMLCONF)) {
			if entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		info, err := entry.Info()
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		rel, err := filepath.Rel(s.Root, name)
		if err != nil {
			return err
		}
		items = append(items, IndexFileItem{Path: filepath.ToSlash(rel), Size: info.Size(), ModTime: info.ModTime().UnixMilli()})
		return nil
	})
	sort.Slice(items, func(i, j int) bool { return items[i].Path < items[j].Path })
	return items, err
}

func adjustSizes(sizes map[string]int64, items []IndexFileItem, sign int64) {
	for _, file := range items {
		for dir := path.Dir(file.Path); ; dir = path.Dir(dir) {
			sizes[dir] += sign * file.Size
			if sizes[dir] == 0 {
				delete(sizes, dir)
			}
			if dir == "." || dir == "/" {
				break
			}
		}
	}
}

func (s *HTTPStaticServer) rebuild(ctx context.Context, onlyIfMissing bool) error {
	s.rebuildMu.Lock()
	defer s.rebuildMu.Unlock()
	if onlyIfMissing && s.snapshot() != nil {
		return nil
	}
	start := time.Now()
	items, err := s.scan(ctx, filepath.Clean(s.Root))
	if err != nil {
		return err
	}
	sizes := make(map[string]int64)
	adjustSizes(sizes, items, 1)
	s.indexMu.Lock()
	s.indexes, s.dirSizes = items, sizes
	s.indexMu.Unlock()
	log.Printf("Search index ready files=%d elapsed=%s", len(items), time.Since(start))
	return nil
}

func (s *HTTPStaticServer) makeIndex() error {
	return s.rebuild(context.Background(), false)
}

func (s *HTTPStaticServer) RunIndexer(ctx context.Context) {
	for {
		if err := s.rebuild(ctx, false); err != nil && ctx.Err() == nil {
			log.Printf("Search index failed: %v", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(10 * time.Minute):
		}
	}
}

func lowerBound(items []IndexFileItem, prefix string) int {
	return sort.Search(len(items), func(i int) bool { return items[i].Path >= prefix })
}

// A directory's descendants occupy a contiguous interval in byte order.
// Use the first prefix after the slash, not a bare directory name (dir2).
func descendants(items []IndexFileItem, dir string) (int, int) {
	return lowerBound(items, dir+"/"), lowerBound(items, dir+string('/'+1))
}

// canonicalDir resolves a root-relative file or directory to the spelling
// returned by directory enumeration, including the case of each ancestor.
// Never fold index keys: even on a single host, mounts differ in how they
// handle case and Unicode normalization.
func (s *HTTPStaticServer) canonicalDir(name string) string {
	name = strings.Trim(filepath.ToSlash(name), "/")
	if name == "" || name == "." {
		return ""
	}
	items := s.snapshot()
	var root *os.Root
	dir := ""
	for name != "" {
		part, rest, _ := strings.Cut(name, "/")
		name = rest
		candidate := path.Join(dir, part)
		i := lowerBound(items, candidate)
		// An indexed spelling needs no directory I/O.
		if i < len(items) && items[i].Path == candidate {
			dir = candidate
			continue
		}
		i = lowerBound(items, candidate+"/")
		if i < len(items) && strings.HasPrefix(items[i].Path, candidate+"/") {
			dir = candidate
			continue
		}
		if root == nil {
			var err error
			root, err = os.OpenRoot(s.Root)
			if err != nil {
				return path.Join(candidate, name)
			}
			defer root.Close()
			// An indexed parent may have been replaced since the last scan.
			if dir != "" {
				var parent string
				for segment := range strings.SplitSeq(dir, "/") {
					parent = filepath.Join(parent, segment)
					if info, err := root.Lstat(parent); err != nil || !info.IsDir() {
						return path.Join(candidate, name)
					}
				}
			}
		}
		actual := diskName(root, filepath.FromSlash(candidate))
		if actual == "" {
			// Do not probe through a missing, special or symlink component.
			return path.Join(candidate, name)
		}
		dir = path.Join(dir, actual)
	}
	return dir
}

// Look only in the immediate parent on an index miss. Check file identity
// before accepting an alternate spelling, and prefer exact hard-link names.
func diskName(root *os.Root, candidate string) string {
	parent, part := filepath.Dir(candidate), filepath.Base(candidate)
	target, err := root.Lstat(candidate)
	if err != nil || (!target.Mode().IsRegular() && !target.IsDir()) {
		return ""
	}
	dir, err := root.Open(parent)
	if err != nil {
		return part
	}
	defer dir.Close()
	want, match := norm.NFC.String(part), part
	for {
		names, err := dir.Readdirnames(128)
		for _, name := range names {
			if name == part {
				return part
			}
			if strings.EqualFold(norm.NFC.String(name), want) {
				if info, statErr := root.Lstat(filepath.Join(parent, name)); statErr == nil && os.SameFile(info, target) {
					match = name
				}
			}
		}
		if err != nil {
			return match
		}
	}
}

// refreshPath re-reads only the changed file or subtree after a committed
// write. Removal of a directory also removes all of its descendants.
func (s *HTTPStaticServer) refreshPath(realPath string) {
	rel, err := filepath.Rel(s.Root, realPath)
	if err != nil || !filepath.IsLocal(rel) {
		return
	}
	if rel == "." || s.snapshot() == nil {
		if err := s.makeIndex(); err != nil {
			log.Printf("Reindex after write failed: %v", err)
		}
		return
	}
	s.rebuildMu.Lock()
	defer s.rebuildMu.Unlock()
	rel = s.canonicalDir(rel)
	items, err := s.scan(context.Background(), filepath.Join(s.Root, rel))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		log.Printf("Refresh after write failed: %v", err)
		return
	}
	old := s.snapshot()
	i := lowerBound(old, rel)
	j := i
	if i < len(old) && old[i].Path == rel {
		j++
	}
	// Names such as "dir.txt" sort between "dir" and "dir/child".
	a, b := descendants(old, rel)
	next := make([]IndexFileItem, 0, len(old)+len(items)-(j-i)-(b-a))
	next = append(next, old[:i]...)
	file := len(items) == 1 && items[0].Path == rel
	if file {
		next = append(next, items...)
	}
	next = append(next, old[j:a]...)
	if !file {
		next = append(next, items...)
	}
	next = append(next, old[b:]...)
	s.indexMu.Lock()
	adjustSizes(s.dirSizes, old[i:j], -1)
	adjustSizes(s.dirSizes, old[a:b], -1)
	adjustSizes(s.dirSizes, items, 1)
	s.indexes = next
	s.indexMu.Unlock()
}
