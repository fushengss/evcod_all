package common

import (
	"os"
	"path/filepath"
)

type Runtime struct {
	name string
}

func New(name string) Runtime {
	return Runtime{name: name}
}

func (r Runtime) Name() string {
	return r.name
}

func (r Runtime) DefaultShell() string {
	if shell := os.Getenv("SHELL"); shell != "" {
		return shell
	}
	return "/bin/sh"
}

func (r Runtime) DefaultStatePath() string {
	return filepath.Join(".", "evcod-state.json")
}

func (r Runtime) NormalizePath(path string) string {
	return path
}
