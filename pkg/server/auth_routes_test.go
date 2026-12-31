package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/weigod0122/gohttpserver/pkg/config"
)

func TestOpenIDCallbackAndKeyRotation(t *testing.T) {
	// Local stub for discovery and OpenID's direct verification request.
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "POST" {
			if r.FormValue("openid.mode") != "check_authentication" || r.FormValue("openid.sreg.email") != "person@example.test" {
				http.Error(w, "bad verification", 400)
				return
			}
			fmt.Fprint(w, "ns:http://specs.openid.net/auth/2.0\nis_valid:true\n")
			return
		}
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprintf(w, `<html><head><link rel="openid2.provider" href="http://%s/provider"/></head></html>`, r.Host)
	}))
	defer provider.Close()
	cfg := config.Default()
	cfg.Root = t.TempDir()
	cfg.Prefix = "/desk"
	cfg.XHeaders = true
	key1, key2 := strings.Repeat("a", 32), strings.Repeat("b", 32)
	cfg.Auth = config.Auth{Type: "openid", OpenID: provider.URL + "/identity", SessionKeys: key1}
	h := handlerFixture(t, cfg)
	if res := httpRequest(h, "/desk/-/user"); res.Code != 200 || strings.TrimSpace(res.Body.String()) != "null" {
		t.Errorf("anonymous user %d %v", res.Code, res.Body)
	}
	const next = "/desk/files/?search=x&hidden=true"
	login := httpRequest(h, "/desk/-/login?next="+url.QueryEscape(next), "X-Forwarded-Proto", "https")
	if login.Code != http.StatusSeeOther {
		t.Fatalf("login %d %s", login.Code, login.Body)
	}
	loc, err := url.Parse(login.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	cb, err := url.Parse(loc.Query().Get("openid.return_to"))
	if err != nil || cb.Scheme != "https" || cb.Path != "/desk/-/openidcallback" || cb.Query().Get("next") != next {
		t.Fatalf("callback %v", cb)
	}
	cookies := login.Result().Cookies()
	if len(cookies) != 1 || !cookies[0].HttpOnly || !cookies[0].Secure || cookies[0].Path != "/desk" {
		t.Fatal("incorrect login cookie")
	}
	q := cb.Query()
	q.Set("openid.return_to", cb.String())
	q.Set("openid.ns", "http://specs.openid.net/auth/2.0")
	q.Set("openid.mode", "id_res")
	q.Set("openid.op_endpoint", provider.URL+"/provider")
	q.Set("openid.claimed_id", provider.URL+"/identity")
	q.Set("openid.identity", provider.URL+"/identity")
	q.Set("openid.response_nonce", time.Now().UTC().Format(time.RFC3339)+"test-login")
	q.Set("openid.assoc_handle", "fixture")
	q.Set("openid.signed", "op_endpoint,return_to,response_nonce,assoc_handle,claimed_id,identity,sreg.email")
	q.Set("openid.sreg.email", "person@example.test")
	cb.RawQuery = q.Encode()
	returned := httpRequest(h, cb.RequestURI(), "X-Forwarded-Proto", "https", "Cookie", cookies[0].String())
	if returned.Code != http.StatusSeeOther || returned.Header().Get("Location") != next {
		t.Fatalf("callback failed %d %s %v", returned.Code, returned.Body, returned.Header())
	}
	session := returned.Result().Cookies()[0]
	for _, keys := range []string{key1, key2 + "," + key1, key2, ""} {
		cfg.Auth.SessionKeys = keys
		rotated := handlerFixture(t, cfg)
		got := httpRequest(rotated, "/desk/-/user", "Cookie", session.String())
		if got.Code != 200 || strings.Contains(got.Body.String(), "person@example.test") != strings.Contains(keys, key1) {
			t.Errorf("wrong rotated user %d: %s", got.Code, got.Body)
		}
	}
	logout := httpRequest(h, "/desk/-/logout", "Cookie", session.String(), "Referer", "https://elsewhere.test/")
	if logout.Code != http.StatusSeeOther || logout.Header().Get("Location") != "/desk/" || logout.Result().Cookies()[0].MaxAge >= 0 {
		t.Fatalf("logout failed: %v", logout.Header())
	}
}
