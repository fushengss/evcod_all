package mac

import (
	"os"
	"path/filepath"
)

type Runtime struct{}

func New() Runtime {
	return Runtime{}
}

func (Runtime) Name() string {
	return "darwin"
}

func (Runtime) DefaultShell() string {
	if shell := os.Getenv("SHELL"); shell != "" {
		return shell
	}
	return "/bin/zsh"
}

func (Runtime) DefaultStatePath() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return filepath.Join(".", "evcod-state.json")
	}
	return filepath.Join(home, "Library", "Application Support", "evcod", "core", "evcod-state.json")
}

func (Runtime) NormalizePath(path string) string {
	return path
}
