package config

import (
	"os"
	"path/filepath"
	"testing"
)

func TestNormalizePrefix(t *testing.T) {
	tests := map[string]string{
		"":        "",
		"/":       "",
		"files":   "/files",
		"/files/": "/files",
	}
	for input, want := range tests {
		if got := NormalizePrefix(input); got != want {
			t.Errorf("NormalizePrefix(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestParseCLIOverridesYAML(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.yml")
	if err := os.WriteFile(path, []byte("port: 4000\ntheme: green\nupload: true\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	cfg, err := Parse([]string{"--conf", path, "--port", "5000"}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Port != 5000 || cfg.Theme != "green" || !cfg.Upload {
		t.Fatalf("unexpected config: %+v", cfg)
	}
}
