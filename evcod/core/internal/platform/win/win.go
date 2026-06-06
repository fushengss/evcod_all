package win

import (
	"os"
	"path/filepath"
	"strings"
)

type Runtime struct{}

func New() Runtime {
	return Runtime{}
}

func (Runtime) Name() string {
	return "windows"
}

func (Runtime) DefaultShell() string {
	if shell := os.Getenv("COMSPEC"); shell != "" {
		return shell
	}
	return "cmd.exe"
}

func (Runtime) DefaultStatePath() string {
	if appData := os.Getenv("APPDATA"); appData != "" {
		return filepath.Join(appData, "evcod", "core", "evcod-state.json")
	}
	return filepath.Join(".", "evcod-state.json")
}

func (Runtime) NormalizePath(path string) string {
	return strings.TrimPrefix(path, `\\?\`)
}
