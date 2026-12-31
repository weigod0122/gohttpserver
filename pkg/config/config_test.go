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

func TestDefaultsDoNotUseExternalServices(t *testing.T) {
	cfg := Default()
	if cfg.Auth.OpenID != "" {
		t.Fatalf("default OpenID provider must be empty, got %q", cfg.Auth.OpenID)
	}
	if cfg.PlistProxy != "" {
		t.Fatalf("default plist proxy must be empty, got %q", cfg.PlistProxy)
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

func TestInvalidConfigurationRejected(t *testing.T) {
	t.Setenv("GHS_SESSION_KEYS", "")
	for _, args := range [][]string{
		{"--auth-type", "http"}, {"--auth-type", "http", "--auth-http", ":pw"},
		{"--auth-type", "http", "--auth-http", "user:"}, {"--auth-type", "unknown"},
		{"--auth-type", "openid"}, {"--auth-type", "openid", "--auth-openid", "invalid"},
		{"--auth-http", "user:pw"}, {"--cert", "a.pem"}, {"--key", "a.pem"},
		{"--prefix", "/bad/../path"}, {"--theme", "orange"}, {"--port", "99999"},
		{"--max-upload-bytes", "0"}, {"--max-extracts", "-1"}, {"--plistproxy", "http://invalid.test"},
	} {
		if _, err := Parse(args, "test"); err == nil {
			t.Errorf("accepted invalid configuration: %v", args)
		}
	}
	t.Setenv("GHS_SESSION_KEYS", "too-short")
	if _, err := Parse(nil, "test"); err == nil {
		t.Fatal("accepted short session key")
	}
}

func TestOverridesTransferLimitsAndSessionKeys(t *testing.T) {
	const keys = "12345678901234567890123456789012,01234567890123456789012345678901"
	t.Setenv("GHS_SESSION_KEYS", keys)
	name := filepath.Join(t.TempDir(), "test.yml")
	if err := os.WriteFile(name, []byte("auth:\n  type: openid\n  openid: https://provider.test/\nmax_archive_bytes: 123456\nmax_uploads: 3\n"), 0600); err != nil {
		t.Fatal(err)
	}
	cfg, err := Parse([]string{"--conf", name, "--max-uploads", "5", "--max-upload-bytes", "8589934592", "--theme", "cyan"}, "test")
	if err != nil {
		t.Fatal(err)
	}
	if cfg.MaxArchiveBytes != 123456 || cfg.MaxUploads != 5 || cfg.MaxUploadBytes != 8<<30 || cfg.Auth.SessionKeys != keys {
		t.Fatal("override precedence failed")
	}
}
