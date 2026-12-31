// Package config owns command-line and YAML configuration parsing.
package config

import (
	"fmt"
	"net/url"
	"os"
	"path"
	"strings"

	"github.com/alecthomas/kingpin"
	"github.com/go-yaml/yaml"
)

// Auth contains settings for the selected authentication mode.
type Auth struct {
	SessionKeys string `yaml:"session_keys"`
	Type        string `yaml:"type"` // openid|http|oauth2-proxy
	OpenID      string `yaml:"openid"`
	HTTP        string `yaml:"http"`
	ID          string `yaml:"id"`
	Secret      string `yaml:"secret"`
}

// Config contains all runtime settings for the HTTP file server.
type Config struct {
	MaxUploadBytes  int64  `yaml:"max_upload_bytes"`
	MaxArchiveBytes int64  `yaml:"max_archive_bytes"`
	MaxExtractBytes int64  `yaml:"max_extract_bytes"`
	MaxArchiveFiles int    `yaml:"max_archive_files"`
	MaxUploads      int    `yaml:"max_uploads"`
	MaxArchives     int    `yaml:"max_archives"`
	MaxExtracts     int    `yaml:"max_extracts"`
	Addr            string `yaml:"addr"`
	Port            int    `yaml:"port"`
	Root            string `yaml:"root"`
	Prefix          string `yaml:"prefix"`
	HTTPAuth        string `yaml:"httpauth"`
	Cert            string `yaml:"cert"`
	Key             string `yaml:"key"`
	CORS            bool   `yaml:"cors"`
	Theme           string `yaml:"theme"`
	XHeaders        bool   `yaml:"xheaders"`
	Upload          bool   `yaml:"upload"`
	Delete          bool   `yaml:"delete"`
	PlistProxy      string `yaml:"plistproxy"`
	Title           string `yaml:"title"`
	Debug           bool   `yaml:"debug"`
	Auth            Auth   `yaml:"auth"`
}

// Default returns the configuration used when neither YAML nor flags override it.
func Default() Config {
	return Config{
		MaxUploadBytes:  8 << 30,
		MaxArchiveBytes: 32 << 30,
		MaxExtractBytes: 16 << 30,
		MaxArchiveFiles: 100_000,
		MaxUploads:      8,
		MaxArchives:     4,
		MaxExtracts:     2,
		Port:            8000,
		Root:            "./",
		Theme:           "black",
		Title:           "Go HTTP File Server",
	}
}

// Parse loads defaults, an optional YAML file, and command-line flags in that order.
func Parse(args []string, version string) (Config, error) {
	cfg := Default()
	confPath := ""

	app := newApplication(&cfg, &confPath, version)
	if _, err := app.Parse(args); err != nil {
		return Config{}, err
	}

	if confPath != "" {
		data, err := os.ReadFile(confPath)
		if err != nil {
			return Config{}, err
		}
		if err := yaml.UnmarshalStrict(data, &cfg); err != nil {
			return Config{}, err
		}

		// Reparse so explicit CLI values take priority over values from YAML.
		app = newApplication(&cfg, &confPath, version)
		if _, err := app.Parse(args); err != nil {
			return Config{}, err
		}
	}

	if keys, ok := os.LookupEnv("GHS_SESSION_KEYS"); ok {
		cfg.Auth.SessionKeys = keys
	}
	return cfg, cfg.Validate()
}

func newApplication(cfg *Config, confPath *string, version string) *kingpin.Application {
	app := kingpin.New("gohttpserver", "A human-friendly HTTP file server.")
	app.HelpFlag.Short('h')
	app.Version(version)
	app.Flag("conf", "config file path, yaml format").StringVar(confPath)
	app.Flag("root", "root directory, default ./").Short('r').StringVar(&cfg.Root)
	app.Flag("prefix", "url prefix, eg /foo").StringVar(&cfg.Prefix)
	app.Flag("port", "listen port, default 8000").IntVar(&cfg.Port)
	app.Flag("addr", "listen address, eg 127.0.0.1:8000").Short('a').StringVar(&cfg.Addr)
	app.Flag("cert", "tls cert.pem path").StringVar(&cfg.Cert)
	app.Flag("key", "tls key.pem path").StringVar(&cfg.Key)
	app.Flag("auth-type", "Auth type <http|openid|oauth2-proxy>").StringVar(&cfg.Auth.Type)
	app.Flag("auth-http", "HTTP basic auth (ex: user:pass)").StringVar(&cfg.Auth.HTTP)
	app.Flag("auth-openid", "OpenID auth identity url").StringVar(&cfg.Auth.OpenID)
	app.Flag("theme", "web theme, one of <black|green|cyan>").StringVar(&cfg.Theme)
	app.Flag("upload", "enable upload support").BoolVar(&cfg.Upload)
	app.Flag("delete", "enable delete support").BoolVar(&cfg.Delete)
	app.Flag("xheaders", "used when behind nginx").BoolVar(&cfg.XHeaders)
	app.Flag("cors", "enable cross-site HTTP request").BoolVar(&cfg.CORS)
	app.Flag("debug", "enable debug mode").BoolVar(&cfg.Debug)
	app.Flag("plistproxy", "plist proxy when server is not https").Short('p').StringVar(&cfg.PlistProxy)
	app.Flag("title", "server title").StringVar(&cfg.Title)
	app.Flag("max-upload-bytes", "Maximum bytes per uploaded file (default 8 GiB)").Int64Var(&cfg.MaxUploadBytes)
	app.Flag("max-archive-bytes", "Maximum input bytes per ZIP download (default 32 GiB)").Int64Var(&cfg.MaxArchiveBytes)
	app.Flag("max-extract-bytes", "Maximum uncompressed bytes per ZIP upload (default 16 GiB)").Int64Var(&cfg.MaxExtractBytes)
	app.Flag("max-archive-files", "Maximum entries per ZIP (default 100000)").IntVar(&cfg.MaxArchiveFiles)
	app.Flag("max-uploads", "Concurrent uploads (default 8)").IntVar(&cfg.MaxUploads)
	app.Flag("max-archives", "Concurrent ZIP downloads (default 4)").IntVar(&cfg.MaxArchives)
	app.Flag("max-extracts", "Concurrent ZIP extractions (default 2)").IntVar(&cfg.MaxExtracts)
	return app
}

// NormalizePrefix converts a configured URL prefix to either empty or /path form.
func NormalizePrefix(prefix string) string {
	prefix = strings.Trim(prefix, "/")
	if prefix == "" {
		return ""
	}
	return "/" + prefix
}

// Validate checks the final configuration after YAML and CLI overrides.
// Errors must not include credentials or raw configuration values.
func (cfg Config) Validate() error {
	if cfg.Port < 0 || cfg.Port > 65535 {
		return fmt.Errorf("port must be between 0 and 65535")
	}
	if cfg.Root == "" {
		return fmt.Errorf("root directory is required")
	}
	p := NormalizePrefix(cfg.Prefix)
	if p != "" && (path.Clean(p) != p || strings.ContainsAny(p, "?#%\\\r\n")) {
		return fmt.Errorf("prefix must be a clean URL path")
	}
	switch cfg.Theme {
	case "black", "green", "cyan":
	default:
		return fmt.Errorf("theme must be black, green or cyan")
	}
	if (cfg.Cert == "") != (cfg.Key == "") {
		return fmt.Errorf("TLS requires both --cert and --key")
	}
	if cfg.HTTPAuth != "" {
		return fmt.Errorf("obsolete httpauth setting, use auth.type and auth.http")
	}
	switch cfg.Auth.Type {
	case "http":
		user, pass, ok := strings.Cut(cfg.Auth.HTTP, ":")
		if !ok || strings.TrimSpace(user) == "" || pass == "" {
			return fmt.Errorf("HTTP authentication requires --auth-http user:password")
		}
	case "openid":
		if !validEndpoint(cfg.Auth.OpenID, false) {
			return fmt.Errorf("OpenID authentication requires a valid --auth-openid HTTP(S) URL")
		}
	case "", "oauth2-proxy":
	default:
		return fmt.Errorf("auth type must be http, openid or oauth2-proxy")
	}
	if (cfg.Auth.Type != "http" && cfg.Auth.HTTP != "") || (cfg.Auth.Type != "openid" && cfg.Auth.OpenID != "") {
		return fmt.Errorf("authentication settings do not match --auth-type")
	}
	if cfg.Auth.SessionKeys != "" {
		for _, key := range strings.Split(cfg.Auth.SessionKeys, ",") {
			if len(strings.TrimSpace(key)) < 32 {
				return fmt.Errorf("session keys must each contain at least 32 bytes")
			}
		}
	}
	if cfg.PlistProxy != "" && !validEndpoint(cfg.PlistProxy, true) {
		return fmt.Errorf("plistproxy must be an HTTPS endpoint")
	}
	if cfg.MaxUploads <= 0 || cfg.MaxArchives <= 0 || cfg.MaxExtracts <= 0 ||
		cfg.MaxUploadBytes <= 0 || cfg.MaxArchiveBytes <= 0 || cfg.MaxExtractBytes <= 0 || cfg.MaxArchiveFiles <= 0 {
		return fmt.Errorf("transfer concurrency, byte and file limits must be positive")
	}
	return nil
}

func validEndpoint(value string, httpsOnly bool) bool {
	u, err := url.Parse(value)
	return err == nil && u.Hostname() != "" && u.User == nil && u.Fragment == "" &&
		(u.Scheme == "https" || (!httpsOnly && u.Scheme == "http"))
}
