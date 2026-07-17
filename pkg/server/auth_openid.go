package server

import (
	"crypto/sha256"
	"encoding/gob"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	openid "github.com/codeskyblue/openid-go"
	"github.com/gorilla/sessions"
)

var (
	nonceStore         = newBoundedNonceStore(10_000, time.Minute)
	discoveryCache     = newBoundedDiscoveryCache(1024, time.Hour)
	openidClient       = openid.NewOpenID(&http.Client{Timeout: 30 * time.Second})
	store              = sessions.NewCookieStore([]byte("something-very-secret"))
	defaultSessionName = "ghs-session"
)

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

type M map[string]interface{}

func init() {
	gob.Register(&UserInfo{})
	gob.Register(&M{})
}

func handleOpenID(loginUrl string, secure bool) {
	http.HandleFunc("/-/login", func(w http.ResponseWriter, r *http.Request) {
		nextUrl := r.FormValue("next")
		referer := r.Referer()
		if nextUrl == "" && strings.Contains(referer, "://"+r.Host) {
			nextUrl = referer
		}
		scheme := "http"
		if r.URL.Scheme != "" {
			scheme = r.URL.Scheme
		}
		log.Println("Scheme:", scheme)
		if url, err := openidClient.RedirectURL(loginUrl,
			scheme+"://"+r.Host+"/-/openidcallback?next="+nextUrl, ""); err == nil {
			http.Redirect(w, r, url, 303)
		} else {
			log.Println("Should not got error here:", err)
		}
	})

	http.HandleFunc("/-/openidcallback", func(w http.ResponseWriter, r *http.Request) {
		id, err := openidClient.Verify("http://"+r.Host+r.URL.String(), discoveryCache, nonceStore)
		if err != nil {
			io.WriteString(w, "Authentication check failed.")
			return
		}
		session, err := store.New(r, defaultSessionName)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		user := &UserInfo{
			Id:       id,
			Email:    r.FormValue("openid.sreg.email"),
			Name:     r.FormValue("openid.sreg.fullname"),
			NickName: r.FormValue("openid.sreg.nickname"),
		}
		session.Values["user"] = user
		if err := session.Save(r, w); err != nil {
			log.Println("session save error:", err)
		}

		nextUrl := r.FormValue("next")
		if nextUrl == "" {
			nextUrl = "/"
		}
		http.Redirect(w, r, nextUrl, 302)
	})

	http.HandleFunc("/-/user", func(w http.ResponseWriter, r *http.Request) {
		session, err := store.New(r, defaultSessionName)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		val := session.Values["user"]
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		data, _ := json.Marshal(val)
		w.Write(data)
	})

	http.HandleFunc("/-/logout", func(w http.ResponseWriter, r *http.Request) {
		session, err := store.New(r, defaultSessionName)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		delete(session.Values, "user")
		session.Options.MaxAge = -1
		nextUrl := r.FormValue("next")
		_ = session.Save(r, w)
		if nextUrl == "" {
			nextUrl = r.Referer()
		}
		http.Redirect(w, r, nextUrl, 302)
	})
}
