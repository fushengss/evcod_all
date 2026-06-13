package app

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"time"

	"evcod/core/internal/api"
	"evcod/core/internal/config"
	"evcod/core/internal/events"
	"evcod/core/internal/platform"
	"evcod/core/internal/services"
	"evcod/core/internal/store"
)

type App struct {
	cfg      config.Config
	services *services.Services
}

func New(cfg config.Config) (*App, error) {
	runtime := platform.NewRuntime()
	if cfg.DBPath == "" {
		cfg.DBPath = runtime.DefaultStatePath()
	}
	st, err := store.Open(cfg.DBPath)
	if err != nil {
		return nil, err
	}
	hub := events.NewHub()
	return &App{cfg: cfg, services: services.New(st, runtime, hub)}, nil
}

func (a *App) Keys() *services.KeyService {
	return a.services.Keys
}

func (a *App) Serve(ctx context.Context) error {
	key, err := a.services.Keys.EnsureAPIKey()
	if err != nil {
		return err
	}
	_ = os.Setenv("EVCOD_CORE_URL", "http://"+a.cfg.Bind)
	_ = os.Setenv("EVCOD_API_KEY", key)
	a.services.Host.Start(ctx)
	a.services.Chat.StartScheduledQueue(ctx)
	server := &http.Server{
		Addr:              a.cfg.Bind,
		Handler:           api.NewRouter(a.services, a.cfg),
		ReadHeaderTimeout: 10 * time.Second,
	}
	errCh := make(chan error, 1)
	go func() {
		slog.Info("evcod go core listening", "addr", a.cfg.Bind, "apiKeyReady", true)
		errCh <- server.ListenAndServe()
	}()

	select {
	case <-ctx.Done():
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		return server.Shutdown(shutdownCtx)
	case err := <-errCh:
		if errors.Is(err, http.ErrServerClosed) {
			return nil
		}
		return err
	}
}
