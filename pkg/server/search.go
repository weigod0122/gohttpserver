package server

import (
	"cmp"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/text/unicode/norm"
)

func (s *HTTPStaticServer) findIndex(text, prefix string, limit int) []IndexFileItem {
	return s.searchIndex(text, prefix, limit, 0, "", false, nil)
}

func (s *HTTPStaticServer) searchIndex(text, prefix string, limit, offset int, field string, descending bool, visible func(string) bool) []IndexFileItem {
	if limit <= 0 {
		return nil
	}
	type term struct {
		text    string
		exclude bool
	}
	var terms []term
	for _, word := range strings.Fields(norm.NFC.String(strings.ToLower(text))) {
		key, exclude := strings.CutPrefix(word, "-")
		if key != "" {
			terms = append(terms, term{key, exclude})
		}
	}
	items := s.snapshot()
	if dir := strings.Trim(filepath.ToSlash(prefix), "/"); dir != "" {
		start, end := descendants(items, dir)
		items = items[start:end]
	}
	result := make([]IndexFileItem, 0, limit)
	for _, item := range items {
		lower := norm.NFC.String(strings.ToLower(item.Path))
		matches := true
		for _, t := range terms {
			if strings.Contains(lower, t.text) == t.exclude {
				matches = false
				break
			}
		}
		if !matches || (visible != nil && !visible(item.Path)) {
			continue
		}
		if field == "" && !descending && offset > 0 {
			offset--
			continue
		}
		result = append(result, item)
		if field == "" && !descending && len(result) == limit {
			return result
		}
	}
	if field == "" && !descending {
		return result
	}
	// Keep a deterministic tie-breaker across page requests. The snapshot is
	// shared with other searches and must never be sorted in place.
	slices.SortFunc(result, func(a, b IndexFileItem) int {
		if descending {
			a, b = b, a
		}
		var order int
		switch field {
		case "size":
			order = cmp.Compare(a.Size, b.Size)
		case "mtime":
			order = cmp.Compare(a.ModTime, b.ModTime)
		}
		if order == 0 {
			order = compareFilename(a.Path, b.Path)
		}
		if order == 0 {
			order = strings.Compare(a.Path, b.Path)
		}
		return order
	})
	result = result[min(offset, len(result)):]
	return result[:min(limit, len(result))]
}

// Compare embedded numbers by digit length and then value, without an integer
// conversion that could overflow on a long build number. Equal keys are
// disambiguated using the original path in the caller.
func compareFilename(a, b string) int {
	a, b = strings.ToLower(a), strings.ToLower(b)
	digits := func(s string) (string, string) {
		i := 0
		for i < len(s) && s[i] >= '0' && s[i] <= '9' {
			i++
		}
		return strings.TrimLeft(s[:i], "0"), s[i:]
	}
	for a != "" && b != "" {
		if a[0] >= '0' && a[0] <= '9' && b[0] >= '0' && b[0] <= '9' {
			var left, right string
			left, a = digits(a)
			right, b = digits(b)
			if len(left) != len(right) {
				return cmp.Compare(len(left), len(right))
			}
			if left != right {
				return strings.Compare(left, right)
			}
			continue
		}
		if a[0] != b[0] {
			return cmp.Compare(a[0], b[0])
		}
		a, b = a[1:], b[1:]
	}
	return strings.Compare(a, b)
}
