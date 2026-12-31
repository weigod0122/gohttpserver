package server

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/gob"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/mux"
	"github.com/gorilla/sessions"
	"github.com/weigod0122/gohttpserver/pkg/config"
	openid "github.com/yohcop/openid-go"
)

const defaultSessionName = "ghs-session"

type boundedNonceStore struct {
	mu      sync.Mutex
	entries map[[sha256.Size]byte]time.Time
	max     int
	maxAge  time.Duration
}

func newBoundedNonceStore(max int, maxAge time.Duration) *boundedNonceStore {
	return &boundedNonceStore{
		entries: make(map[[sha256.Size]byte]time.Time),
		max:     max,
		maxAge:  maxAge,
	}
}

func (s *boundedNonceStore) Accept(endpoint, nonce string) error {
	if len(nonce) < 20 || len(nonce) > 256 {
		return errors.New("invalid nonce")
	}
	timestamp, err := time.Parse(time.RFC3339, nonce[:20])
	if err != nil {
		return err
	}
	now := time.Now()
	age := now.Sub(timestamp)
	if age > s.maxAge || age < -s.maxAge {
		return fmt.Errorf("nonce timestamp outside allowed window: %s", age)
	}
	key := sha256.Sum256([]byte(endpoint + "\x00" + nonce))
	s.mu.Lock()
	defer s.mu.Unlock()
	for existingKey, acceptedAt := range s.entries {
		if now.Sub(acceptedAt) >= s.maxAge {
			delete(s.entries, existingKey)
		}
	}
	if _, exists := s.entries[key]; exists {
		return errors.New("nonce already used")
	}
	if len(s.entries) >= s.max {
		return errors.New("nonce store capacity reached")
	}
	s.entries[key] = now
	return nil
}

type discoveryCacheEntry struct {
	info      openid.DiscoveredInfo
	createdAt time.Time
}

type boundedDiscoveryCache struct {
	mu      sync.Mutex
	entries map[string]discoveryCacheEntry
	max     int
	ttl     time.Duration
}

func newBoundedDiscoveryCache(max int, ttl time.Duration) *boundedDiscoveryCache {
	return &boundedDiscoveryCache{
		entries: make(map[string]discoveryCacheEntry),
		max:     max,
		ttl:     ttl,
	}
}

func (c *boundedDiscoveryCache) Get(id string) openid.DiscoveredInfo {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[id]
	if !ok {
		return nil
	}
	if time.Since(entry.createdAt) >= c.ttl {
		delete(c.entries, id)
		return nil
	}
	return entry.info
}

func (c *boundedDiscoveryCache) Put(id string, info openid.DiscoveredInfo) {
	c.mu.Lock()
	defer c.mu.Unlock()
	now := time.Now()
	for key, entry := range c.entries {
		if now.Sub(entry.createdAt) >= c.ttl {
			delete(c.entries, key)
		}
	}
	if _, exists := c.entries[id]; !exists && len(c.entries) >= c.max {
		var oldestKey string
		var oldestTime time.Time
		for key, entry := range c.entries {
			if oldestKey == "" || entry.createdAt.Before(oldestTime) {
				oldestKey = key
				oldestTime = entry.createdAt
			}
		}
		delete(c.entries, oldestKey)
	}
	c.entries[id] = discoveryCacheEntry{info: info, createdAt: now}
}

type UserInfo struct {
	Id       string `json:"id"`
	Email    string `json:"email"`
	Name     string `json:"name"`
	NickName string `json:"nickName"`
}

func init() {
	gob.Register(&UserInfo{})
}

func newSessionStore(keys, prefix string) *sessions.CookieStore {
	var pairs [][]byte
	if keys == "" {
		// A deployment without provisioned keys expires sessions on restart.
		key := make([]byte, 64)
		rand.Read(key)
		pairs = append(pairs, key)
	} else {
		// The first pair signs new sessions, the rest allow a rolling rotation.
		for _, key := range strings.Split(keys, ",") {
			pairs = append(pairs, []byte(strings.TrimSpace(key)), nil)
		}
	}
	store := sessions.NewCookieStore(pairs...)
	if prefix != "" {
		store.Options.Path = (&url.URL{Path: prefix}).EscapedPath()
	}
	store.Options.HttpOnly = true
	store.Options.SameSite = http.SameSiteLaxMode
	store.MaxAge(12 * 60 * 60)
	return store
}

// Return only a local path inside this handler's mount point.
func returnPath(r *http.Request, prefix string) string {
	dest := r.URL.Query().Get("next")
	if dest == "" {
		dest = r.Referer()
	}
	u, err := url.Parse(dest)
	if err != nil || u.User != nil || (u.Host != "" && u.Host != r.Host) ||
		!strings.HasPrefix(u.Path, prefix+"/") || strings.HasPrefix(u.Path, "//") ||
		strings.Contains(u.Path, "\\") || strings.Contains("/"+u.Path+"/", "/../") {
		return prefix + "/"
	}
	return u.RequestURI()
}

func openIDHandler(router *mux.Router, auth config.Auth, prefix string) http.Handler {
	store := newSessionStore(auth.SessionKeys, prefix)
	client := openid.NewOpenID(&http.Client{Timeout: 30 * time.Second})
	cache := newBoundedDiscoveryCache(1024, time.Hour)
	nonces := newBoundedNonceStore(10_000, time.Minute)
	router.HandleFunc("/-/login", func(w http.ResponseWriter, r *http.Request) {
		callback := externalURL(r, prefix+"/-/openidcallback")
		state := rand.Text()
		callback.RawQuery = url.Values{"next": {returnPath(r, prefix)}, "state": {state}}.Encode()
		op, localID, claimedID, err := client.Discover(auth.OpenID)
		if err != nil || op == "" {
			http.Error(w, "OpenID provider unavailable", http.StatusBadGateway)
			return
		}
		redirect, err := openid.BuildRedirectURL(op, localID, claimedID, callback.String(), "")
		if err != nil {
			http.Error(w, "Invalid OpenID endpoint", http.StatusBadGateway)
			return
		}
		endpoint, err := url.Parse(redirect)
		if err != nil || endpoint.Host == "" || (endpoint.Scheme != "https" && endpoint.Scheme != "http") {
			http.Error(w, "Invalid OpenID endpoint", http.StatusBadGateway)
			return
		}
		// Bind the provider and return URL to this browser.
		s, _ := store.New(r, defaultSessionName)
		q := endpoint.Query()
		q.Set("openid.ns.sreg", "http://openid.net/extensions/sreg/1.1")
		q.Set("openid.sreg.required", "email")
		q.Set("openid.sreg.optional", "fullname,nickname")
		s.Values["state"] = state
		s.Values["endpoint"] = op
		s.Values["return_to"] = callback.String()
		s.Options.Secure = callback.Scheme == "https"
		if err := s.Save(r, w); err != nil {
			http.Error(w, "Could not save login session", http.StatusInternalServerError)
			return
		}
		endpoint.RawQuery = q.Encode()
		http.Redirect(w, r, endpoint.String(), http.StatusSeeOther)
	}).Methods("GET")

	router.HandleFunc("/-/openidcallback", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		s, err := store.New(r, defaultSessionName)
		if err != nil || q.Get("openid.mode") != "id_res" || q.Get("state") == "" ||
			s.Values["state"] != q.Get("state") || s.Values["endpoint"] != q.Get("openid.op_endpoint") || s.Values["return_to"] != q.Get("openid.return_to") {
			http.Error(w, "Invalid OpenID session", http.StatusUnauthorized)
			return
		}
		callback := externalURL(r, prefix+"/-/openidcallback")
		callback.RawQuery = r.URL.RawQuery
		id, err := client.Verify(callback.String(), cache, nonces)
		if err != nil {
			http.Error(w, "OpenID verification failed", http.StatusUnauthorized)
			return
		}
		signed := "," + q.Get("openid.signed") + ","
		field := func(k string) string {
			if !strings.Contains(signed, ",sreg."+k+",") {
				return ""
			}
			return q.Get("openid.sreg." + k)
		}
		user := &UserInfo{Id: id, Email: field("email"), Name: field("fullname"), NickName: field("nickname")}
		if user.Email == "" {
			http.Error(w, "OpenID provider did not supply a signed email", http.StatusUnauthorized)
			return
		}
		delete(s.Values, "state")
		delete(s.Values, "endpoint")
		delete(s.Values, "return_to")
		s.Values["user"] = user
		s.Options.Secure = callback.Scheme == "https"
		if err := s.Save(r, w); err != nil {
			http.Error(w, "Could not save login session", http.StatusInternalServerError)
			return
		}
		http.Redirect(w, r, returnPath(r, prefix), http.StatusSeeOther)
	}).Methods("GET")

	router.HandleFunc("/-/logout", func(w http.ResponseWriter, r *http.Request) {
		s, _ := store.New(r, defaultSessionName)
		clear(s.Values)
		s.Options.MaxAge = -1
		s.Options.Secure = externalURL(r, "").Scheme == "https"
		if err := s.Save(r, w); err != nil {
			http.Error(w, "Could not remove login session", http.StatusInternalServerError)
			return
		}
		http.Redirect(w, r, returnPath(r, prefix), http.StatusSeeOther)
	}).Methods("GET", "POST")
	return withUser(router, func(r *http.Request) *UserInfo {
		s, err := store.New(r, defaultSessionName)
		if err != nil {
			return nil
		}
		user, _ := s.Values["user"].(*UserInfo)
		return user
	})
}
