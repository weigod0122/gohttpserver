package server

import (
	"testing"
	"time"
)

type fakeDiscoveredInfo struct{ id string }

func (f fakeDiscoveredInfo) OpEndpoint() string { return "endpoint" }
func (f fakeDiscoveredInfo) OpLocalID() string  { return f.id }
func (f fakeDiscoveredInfo) ClaimedID() string  { return f.id }

func TestBoundedDiscoveryCacheEvictsEntries(t *testing.T) {
	cache := newBoundedDiscoveryCache(2, time.Hour)
	cache.Put("one", fakeDiscoveredInfo{id: "one"})
	cache.Put("two", fakeDiscoveredInfo{id: "two"})
	cache.Put("three", fakeDiscoveredInfo{id: "three"})
	if len(cache.entries) != 2 {
		t.Fatalf("cache size = %d, want 2", len(cache.entries))
	}
	if cache.Get("three") == nil {
		t.Fatal("newest cache entry was evicted")
	}
}

func TestBoundedNonceStoreRejectsReplayAndCapacityOverflow(t *testing.T) {
	store := newBoundedNonceStore(2, time.Minute)
	timestamp := time.Now().UTC().Format(time.RFC3339)
	first := timestamp + "first"
	if err := store.Accept("endpoint", first); err != nil {
		t.Fatal(err)
	}
	if err := store.Accept("endpoint", first); err == nil {
		t.Fatal("replayed nonce was accepted")
	}
	if err := store.Accept("endpoint", timestamp+"second"); err != nil {
		t.Fatal(err)
	}
	if err := store.Accept("endpoint", timestamp+"third"); err == nil {
		t.Fatal("nonce store exceeded its capacity")
	}
	if got := len(store.entries); got != 2 {
		t.Fatalf("nonce store size = %d, want 2", got)
	}
}

func TestBoundedDiscoveryCacheExpiresEntries(t *testing.T) {
	cache := newBoundedDiscoveryCache(2, time.Nanosecond)
	cache.Put("expired", fakeDiscoveredInfo{id: "expired"})
	time.Sleep(time.Microsecond)
	if cache.Get("expired") != nil {
		t.Fatal("expired cache entry was retained")
	}
}
