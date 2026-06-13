package api

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"evcod/core/internal/config"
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

	req = httptest.NewRequest("GET", "/ws/rpc?token=query-token", nil)
	req.Header.Set("Sec-WebSocket-Protocol", "chat, paseo.bearer.protocol-token")
	if got := requestToken(req); got != "protocol-token" {
		t.Fatalf("requestToken subprotocol precedence = %q", got)
	}
	header := websocketResponseHeader(req)
	if got := header.Get("Sec-WebSocket-Protocol"); got != "paseo.bearer.protocol-token" {
		t.Fatalf("websocket response protocol = %q", got)
	}
}

func TestAllowedWebsocketOrigin(t *testing.T) {
	req := httptest.NewRequest("GET", "/ws/rpc", nil)
	req.Host = "127.0.0.1:4865"
	if !allowedWebsocketOrigin(req) {
		t.Fatal("missing origin should be allowed for non-browser clients")
	}

	req.Header.Set("Origin", "http://127.0.0.1:5173")
	if !allowedWebsocketOrigin(req) {
		t.Fatal("loopback dev origin should be allowed")
	}

	req.Host = "workstation.local:4865"
	req.Header.Set("Origin", "http://workstation.local:5173")
	if !allowedWebsocketOrigin(req) {
		t.Fatal("same host origin should be allowed")
	}

	req.Header.Set("Origin", "https://evil.example")
	if allowedWebsocketOrigin(req) {
		t.Fatal("unrelated origin should be rejected")
	}
}

func TestServeWebUIFromConfiguredDirectory(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("evcod shell"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "assets", "app.js"), []byte("console.log('ok')"), 0o600); err != nil {
		t.Fatal(err)
	}
	router := &Router{cfg: config.Config{WebUIDir: dir}}

	req := httptest.NewRequest(http.MethodGet, "/", nil)
	rec := httptest.NewRecorder()
	if !router.serveWebUI(rec, req) {
		t.Fatal("expected root to be served by WebUI handler")
	}
	if rec.Code != http.StatusOK || rec.Body.String() != "evcod shell" {
		t.Fatalf("unexpected root response: %d %q", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/assets/app.js", nil)
	rec = httptest.NewRecorder()
	if !router.serveWebUI(rec, req) {
		t.Fatal("expected asset to be served by WebUI handler")
	}
	if rec.Code != http.StatusOK || rec.Body.String() != "console.log('ok')" {
		t.Fatalf("unexpected asset response: %d %q", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/conversation/abc", nil)
	rec = httptest.NewRecorder()
	if !router.serveWebUI(rec, req) {
		t.Fatal("expected SPA path to be served by WebUI handler")
	}
	if rec.Code != http.StatusOK || rec.Body.String() != "evcod shell" {
		t.Fatalf("unexpected SPA fallback response: %d %q", rec.Code, rec.Body.String())
	}

	req = httptest.NewRequest(http.MethodGet, "/api/system", nil)
	rec = httptest.NewRecorder()
	if router.serveWebUI(rec, req) {
		t.Fatal("api routes must not be served by WebUI handler")
	}

	req = httptest.NewRequest(http.MethodGet, "/../secret.txt", nil)
	rec = httptest.NewRecorder()
	if !router.serveWebUI(rec, req) || rec.Code != http.StatusNotFound {
		t.Fatalf("path traversal should be handled as not found, got served=%t code=%d", rec.Code != 0, rec.Code)
	}
}
