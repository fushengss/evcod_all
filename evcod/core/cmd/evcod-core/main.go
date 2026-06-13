package main

import (
	"context"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"evcod/core/internal/app"
	"evcod/core/internal/config"
)

func main() {
	if err := run(); err != nil {
		slog.Error("core exited", "error", err)
		os.Exit(1)
	}
}

func run() error {
	cfg := config.Default()
	fs := flag.NewFlagSet("evcod-core", flag.ExitOnError)
	fs.StringVar(&cfg.Bind, "bind", cfg.Bind, "HTTP bind address")
	fs.StringVar(&cfg.DBPath, "db", cfg.DBPath, "state database path")
	fs.StringVar(&cfg.WebUIDir, "webui-dir", cfg.WebUIDir, "built WebUI directory to serve from the core HTTP server")
	if err := fs.Parse(os.Args[1:]); err != nil {
		return err
	}

	args := fs.Args()
	command := "serve"
	if len(args) > 0 {
		command = args[0]
	}

	application, err := app.New(cfg)
	if err != nil {
		return err
	}

	switch command {
	case "serve":
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		return application.Serve(ctx)
	case "key":
		if len(args) < 2 {
			return fmt.Errorf("key command requires print or rotate")
		}
		switch args[1] {
		case "print":
			key, err := application.Keys().EnsureAPIKey()
			if err != nil {
				return err
			}
			fmt.Println(key)
			return nil
		case "rotate":
			key, err := application.Keys().RotateAPIKey()
			if err != nil {
				return err
			}
			fmt.Println(key)
			return nil
		default:
			return fmt.Errorf("unsupported key command: %s", args[1])
		}
	default:
		return fmt.Errorf("unsupported command: %s", command)
	}
}
