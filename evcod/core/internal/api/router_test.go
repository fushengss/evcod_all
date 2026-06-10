package api

import (
	"net/http/httptest"
	"testing"
)

func TestLocalCoreURLUsesLoopbackForWildcardBind(t *testing.T) {
	cases := map[string]string{
		"0.0.0.0:4865": "http://127.0.0.1:4865",
		":4865":        "http://127.0.0.1:4865",
		"[::]:4865":    "http://127.0.0.1:4865",
		"127.0.0.1:9":  "http://127.0.0.1:9",
	}
	for bind, want := range cases {
		if got := localCoreURL(bind); got != want {
			t.Fatalf("localCoreURL(%q) = %q, want %q", bind, got, want)
		}
	}
}

func TestRequestTokenFallsBackToQueryToken(t *testing.T) {
	req := httptest.NewRequest("GET", "/ws/rpc?token=query-token", nil)
	if got := requestToken(req); got != "query-token" {
		t.Fatalf("requestToken query fallback = %q", got)
	}

	req = httptest.NewRequest("GET", "/api/system?token=query-token", nil)
	req.Header.Set("Authorization", "Bearer header-token")
	if got := requestToken(req); got != "header-token" {
		t.Fatalf("requestToken header precedence = %q", got)
	}
}
