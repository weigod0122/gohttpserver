package server

import (
	"archive/zip"
	"bytes"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	goplist "github.com/fork2fix/go-plist"
)

const (
	maxIPAPlistSize = 4 << 20
	maxIPAIconSize  = 16 << 20
)

func readZipEntryAtMost(file *zip.File, limit uint64) ([]byte, error) {
	if file.UncompressedSize64 > limit {
		return nil, fmt.Errorf("zip entry %q exceeds %d bytes", file.Name, limit)
	}
	reader, err := file.Open()
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	data, err := io.ReadAll(io.LimitReader(reader, int64(limit)+1))
	if err != nil {
		return nil, err
	}
	if uint64(len(data)) > limit {
		return nil, fmt.Errorf("zip entry %q exceeds %d bytes", file.Name, limit)
	}
	return data, nil
}

var ipaPlistEntry = regexp.MustCompile(`^Payload/[^/]+/Info\.plist$`)

func parseIPA(name string) (*plistBundle, error) {
	f, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	bundle, _, err := readIPA(f)
	return bundle, err
}

func readIPA(f *os.File) (*plistBundle, []byte, error) {
	info, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}
	r, err := zip.NewReader(f, info.Size())
	if err != nil {
		return nil, nil, err
	}
	for _, entry := range r.File {
		if !ipaPlistEntry.MatchString(entry.Name) {
			continue
		}
		buf, err := readZipEntryAtMost(entry, maxIPAPlistSize)
		if err != nil {
			return nil, nil, err
		}
		bundle := new(plistBundle)
		if err := goplist.NewDecoder(bytes.NewReader(buf)).Decode(bundle); err != nil {
			return nil, nil, err
		}
		return bundle, readIPAIcon(r, path.Dir(entry.Name), bundle), nil
	}
	return nil, nil, errors.New("Info.plist file not found")
}

// Offer an icon only if it is a readable image from the app's own bundle.
// Device-specific variants may add a scale or platform suffix to the name.
func readIPAIcon(r *zip.Reader, folder string, b *plistBundle) []byte {
	names := append([]string{b.CFBundleIconFile, "icon"}, b.CFBundleIcons.CFBundlePrimaryIcon.CFBundleIconFiles...)
	for _, entry := range r.File {
		base := path.Base(entry.Name)
		if path.Dir(entry.Name) != folder || !strings.EqualFold(path.Ext(base), ".png") {
			continue
		}
		base, _, _ = strings.Cut(base[:len(base)-4], "@")
		base, _, _ = strings.Cut(base, "~")
		for _, name := range names {
			if name != "" && strings.EqualFold(strings.TrimSuffix(name, ".png"), base) {
				image, err := readZipEntryAtMost(entry, maxIPAIconSize)
				if err == nil && bytes.HasPrefix(image, []byte("\x89PNG\r\n\x1a\n")) {
					return image
				}
				return nil
			}
		}
	}
	return nil
}

type plistBundle struct {
	CFBundleIdentifier  string `plist:"CFBundleIdentifier"`
	CFBundleVersion     string `plist:"CFBundleVersion"`
	CFBundleDisplayName string `plist:"CFBundleDisplayName"`
	CFBundleName        string `plist:"CFBundleName"`
	CFBundleIconFile    string `plist:"CFBundleIconFile"`
	CFBundleIcons       struct {
		CFBundlePrimaryIcon struct {
			CFBundleIconFiles []string `plist:"CFBundleIconFiles"`
		} `plist:"CFBundlePrimaryIcon"`
	} `plist:"CFBundleIcons"`
}

// ref: https://gist.github.com/frischmilch/b15d81eabb67925642bd#file_manifest.plist
type plAsset struct {
	Kind string `plist:"kind"`
	URL  string `plist:"url"`
}

type plItem struct {
	Assets   []*plAsset `plist:"assets"`
	Metadata struct {
		BundleIdentifier string `plist:"bundle-identifier"`
		BundleVersion    string `plist:"bundle-version"`
		Kind             string `plist:"kind"`
		Title            string `plist:"title"`
	} `plist:"metadata"`
}

type downloadPlist struct {
	Items []*plItem `plist:"items"`
}

func generateDownloadPlist(baseURL *url.URL, ipaPath string, plinfo *plistBundle, hasIcon bool) ([]byte, error) {
	dp := new(downloadPlist)
	item := new(plItem)
	target := *baseURL
	target.Path = baseURL.Path + "/" + ipaPath
	item.Assets = append(item.Assets, &plAsset{Kind: "software-package", URL: target.String()})
	if hasIcon {
		target.Path = baseURL.Path + "/-/ipa/icon/" + ipaPath
		item.Assets = append(item.Assets, &plAsset{Kind: "display-image", URL: target.String()})
	}

	item.Metadata.Kind = "software"

	item.Metadata.BundleIdentifier = plinfo.CFBundleIdentifier
	item.Metadata.BundleVersion = plinfo.CFBundleVersion
	item.Metadata.Title = plinfo.CFBundleName
	if item.Metadata.Title == "" {
		item.Metadata.Title = filepath.Base(ipaPath)
	}

	dp.Items = append(dp.Items, item)
	data, err := goplist.MarshalIndent(dp, goplist.XMLFormat, "    ")
	return data, err
}
