package server

import (
	"html/template"
	"log"
	"net/http"
	"path/filepath"
	"sync"
)

var pageTemplates = sync.OnceValues(func() (*template.Template, error) {
	return template.New("pages").Funcs(template.FuncMap{"urlhash": assetURL}).
		Delims("[[", "]]").ParseFS(assetsFS, "assets/*.html")
})

func renderHTML(w http.ResponseWriter, name string, data any) {
	pages, err := pageTemplates()
	if err != nil {
		log.Printf("Parse templates: %v", err)
		http.Error(w, "Page unavailable", http.StatusInternalServerError)
		return
	}
	if err := pages.ExecuteTemplate(w, filepath.Base(name), data); err != nil {
		log.Printf("Render %s: %v", name, err)
	}
}
