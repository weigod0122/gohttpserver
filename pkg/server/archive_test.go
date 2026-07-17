package server

import (
	"archive/zip"
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestExtractFromZip(t *testing.T) {
	buf := bytes.NewBuffer(nil)
	err := ExtractFromZip(filepath.Join("..", "..", "testdata", "test.zip"), "**/foo.txt", buf)
	assert.Nil(t, err)
	assert.NotEmpty(t, buf.String())
}

func TestMatchArchivePath(t *testing.T) {
	tests := []struct {
		pattern string
		name    string
		want    bool
	}{
		{pattern: "foo.txt", name: "foo.txt", want: true},
		{pattern: "**/foo.txt", name: "foo.txt", want: true},
		{pattern: "**/foo.txt", name: "nested/deep/foo.txt", want: true},
		{pattern: "assets/**/app.js", name: "assets/app.js", want: true},
		{pattern: "assets/**/app.js", name: "assets/js/vendor/app.js", want: true},
		{pattern: "assets/*.js", name: "assets/css/app.css", want: false},
	}

	for _, tt := range tests {
		t.Run(tt.pattern+"_"+tt.name, func(t *testing.T) {
			got, err := matchArchivePath(tt.pattern, tt.name)
			assert.NoError(t, err)
			assert.Equal(t, tt.want, got)
		})
	}

	_, err := matchArchivePath("[invalid", "file.txt")
	assert.Error(t, err)
}

func TestUnzipFile(t *testing.T) {
	zipPath := filepath.Join(t.TempDir(), "files.zip")
	f, err := os.Create(zipPath)
	assert.NoError(t, err)
	zw := zip.NewWriter(f)
	for name, content := range map[string]string{
		"one.txt":        "one",
		"nested/two.txt": "two",
	} {
		w, createErr := zw.Create(name)
		assert.NoError(t, createErr)
		_, writeErr := w.Write([]byte(content))
		assert.NoError(t, writeErr)
	}
	assert.NoError(t, zw.Close())
	assert.NoError(t, f.Close())

	dest := t.TempDir()
	assert.NoError(t, unzipFile(zipPath, dest))
	data, err := os.ReadFile(filepath.Join(dest, "nested", "two.txt"))
	assert.NoError(t, err)
	assert.Equal(t, "two", string(data))
}

//func TestUnzipTo(t *testing.T){
//	err := unzipFile("testdata.zip", "./tmp")
//	assert.Nil(t, err)
//}
