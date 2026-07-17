// Package config owns command-line and YAML configuration parsing.
package config

import (
	"os"
	"regexp"
	"strings"

	"github.com/alecthomas/kingpin"
	"github.com/go-yaml/yaml"
)

const (
	defaultOpenID     = "https://login.netease.com/openid"
	defaultPlistProxy = "https://plistproxy.herokuapp.com/plist"
)

// Auth contains settings for the selected authentication mode.
type Auth struct {
	Type   string `yaml:"type"` // openid|http|oauth2-proxy
	OpenID string `yaml:"openid"`
	HTTP   string `yaml:"http"`
	ID     string `yaml:"id"`
	Secret string `yaml:"secret"`
}

// Config contains all runtime settings for the HTTP file server.
type Config struct {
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
	GoogleTrackerID string `yaml:"google-tracker-id"`
	Auth            Auth   `yaml:"auth"`
}

// Default returns the configuration used when neither YAML nor flags override it.
func Default() Config {
	return Config{
		Port:            8000,
		Root:            "./",
		Theme:           "black",
		PlistProxy:      defaultPlistProxy,
		Title:           "Go HTTP File Server",
		GoogleTrackerID: "UA-81205425-2",
		Auth:            Auth{OpenID: defaultOpenID},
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
		if err := yaml.Unmarshal(data, &cfg); err != nil {
			return Config{}, err
		}

		// Reparse so explicit CLI values take priority over values from YAML.
		app = newApplication(&cfg, &confPath, version)
		if _, err := app.Parse(args); err != nil {
			return Config{}, err
		}
	}

	return cfg, nil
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
	app.Flag("theme", "web theme, one of <black|green>").StringVar(&cfg.Theme)
	app.Flag("upload", "enable upload support").BoolVar(&cfg.Upload)
	app.Flag("delete", "enable delete support").BoolVar(&cfg.Delete)
	app.Flag("xheaders", "used when behind nginx").BoolVar(&cfg.XHeaders)
	app.Flag("cors", "enable cross-site HTTP request").BoolVar(&cfg.CORS)
	app.Flag("debug", "enable debug mode").BoolVar(&cfg.Debug)
	app.Flag("plistproxy", "plist proxy when server is not https").Short('p').StringVar(&cfg.PlistProxy)
	app.Flag("title", "server title").StringVar(&cfg.Title)
	app.Flag("google-tracker-id", "set to empty to disable it").StringVar(&cfg.GoogleTrackerID)
	return app
}

// NormalizePrefix converts a configured URL prefix to either empty or /path form.
func NormalizePrefix(prefix string) string {
	prefix = regexp.MustCompile(`/*$`).ReplaceAllString(prefix, "")
	if !strings.HasPrefix(prefix, "/") {
		prefix = "/" + prefix
	}
	if prefix == "/" {
		return ""
	}
	return prefix
}
