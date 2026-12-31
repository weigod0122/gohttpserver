package server

import (
	"archive/zip"
	"fmt"
	"io"
	"path"
	"path/filepath"
	"strconv"
	"strings"
)

func ExtractFromZip(zipFile, path string, w io.Writer) (err error) {
	cf, err := zip.OpenReader(zipFile)
	if err != nil {
		return
	}
	defer cf.Close()

	for _, file := range cf.File {
		matched, matchErr := matchArchivePath(path, file.Name)
		if matchErr != nil {
			return matchErr
		}
		if !matched {
			continue
		}
		rc, er := file.Open()
		if er != nil {
			err = er
			return
		}
		defer rc.Close()
		_, err = io.Copy(w, rc)
		if err != nil {
			return
		}
		return
	}
	return fmt.Errorf("File %s not found", strconv.Quote(path))
}

// matchArchivePath matches slash-separated archive paths. A "**" segment
// matches zero or more complete path segments; other segments use the
// standard path.Match syntax.
func matchArchivePath(pattern, name string) (bool, error) {
	pattern = strings.TrimPrefix(filepath.ToSlash(pattern), "/")
	name = strings.TrimPrefix(filepath.ToSlash(name), "/")
	patternParts := strings.Split(pattern, "/")
	nameParts := strings.Split(name, "/")

	var match func(int, int) (bool, error)
	match = func(patternIndex, nameIndex int) (bool, error) {
		if patternIndex == len(patternParts) {
			return nameIndex == len(nameParts), nil
		}
		if patternParts[patternIndex] == "**" {
			for nextNameIndex := nameIndex; nextNameIndex <= len(nameParts); nextNameIndex++ {
				matched, err := match(patternIndex+1, nextNameIndex)
				if err != nil || matched {
					return matched, err
				}
			}
			return false, nil
		}
		if nameIndex == len(nameParts) {
			return false, nil
		}
		matched, err := path.Match(patternParts[patternIndex], nameParts[nameIndex])
		if err != nil || !matched {
			return matched, err
		}
		return match(patternIndex+1, nameIndex+1)
	}

	return match(0, 0)
}
