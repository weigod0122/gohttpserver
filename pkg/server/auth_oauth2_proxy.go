package server

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"

	"github.com/gorilla/mux"
)

type userKey struct{}

func currentUser(r *http.Request) *UserInfo {
	u, _ := r.Context().Value(userKey{}).(*UserInfo)
	return u
}

// Attach one identity per request. Directory rules and the UI read the same
// value, regardless of whether it came from OpenID or an upstream proxy.
func withUser(router *mux.Router, resolve func(*http.Request) *UserInfo) http.Handler {
	router.HandleFunc("/-/user", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "private, no-store")
		json.NewEncoder(w).Encode(currentUser(r))
	}).Methods("GET", "HEAD")
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if user := resolve(r); user != nil {
			r = r.WithContext(context.WithValue(r.Context(), userKey{}, user))
		}
		router.ServeHTTP(w, r)
	})
}

// Only installed in oauth2-proxy mode. The proxy must authenticate callers
// and overwrite all X-Auth-Request-* headers before forwarding a request.
func proxyUser(r *http.Request) *UserInfo {
	email := strings.TrimSpace(r.Header.Get("X-Auth-Request-Email"))
	if email == "" {
		return nil
	}
	fullName := r.Header.Get("X-Auth-Request-Fullname")
	if decoded, err := url.QueryUnescape(fullName); err == nil {
		fullName = decoded
	}
	return &UserInfo{
		Email:    email,
		Name:     fullName,
		NickName: r.Header.Get("X-Auth-Request-User"),
	}
}
