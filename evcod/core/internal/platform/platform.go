package platform

import (
	"runtime"

	"evcod/core/internal/platform/common"
	platformmac "evcod/core/internal/platform/mac"
	platformwin "evcod/core/internal/platform/win"
)

type Runtime interface {
	Name() string
	DefaultShell() string
	DefaultStatePath() string
	NormalizePath(path string) string
}

func NewRuntime() Runtime {
	switch runtime.GOOS {
	case "darwin":
		return platformmac.New()
	case "windows":
		return platformwin.New()
	default:
		return common.New(runtime.GOOS)
	}
}
