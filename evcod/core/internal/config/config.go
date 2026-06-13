package config

import (
	"os"
	"path/filepath"
)

type Config struct {
	Bind     string
	DBPath   string
	WebUIDir string
}

func Default() Config {
	return Config{
		Bind:     env("EVCOD_BIND", "127.0.0.1:4865"),
		DBPath:   env("EVCOD_DB", filepath.Join(".", "evcod-state.json")),
		WebUIDir: env("EVCOD_WEBUI_DIR", ""),
	}
}

func env(key, fallback string) string {
	value := os.Getenv(key)
	if value == "" {
		return fallback
	}
	return value
}
