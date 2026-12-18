// BeruangKutub Server (PolarBear Lite) â€” Go + PostgreSQL.
package main

import (
	"context"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

func loadDotEnv(path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(strings.TrimPrefix(line, "export "), "=")
		if !ok {
			continue
		}
		v = strings.Trim(strings.TrimSpace(v), "\"'")
		if _, exists := os.LookupEnv(strings.TrimSpace(k)); !exists {
			os.Setenv(strings.TrimSpace(k), v)
		}
	}
}

func main() {
	if p := os.Getenv("ENV_FILE"); p != "" {
		loadDotEnv(p)
	} else if _, err := os.Stat(".env"); err == nil {
		loadDotEnv(".env")
	}
	cfg, err := configFromEnv()
	if err != nil {
		fmt.Fprintf(os.Stderr, "\n== START DITOLAK ==\n%s\n", err.Error())
		os.Exit(1)
	}

	ctx := context.Background()
	pcfg, err := pgxpool.ParseConfig(cfg.DatabaseURL)
	if err != nil {
		log.Fatalf("DATABASE_URL tidak valid: %v", err)
	}
	pcfg.MaxConns = 12
	pool, err := pgxpool.NewWithConfig(ctx, pcfg)
	if err != nil {
		log.Fatalf("Gagal konek PostgreSQL: %v", err)
	}
	defer pool.Close()

	runMigrations(ctx, pool)
	seedMaster(ctx, pool)

	state := newAppState(cfg, pool)
	if cfg.JobsEnabled {
		runJobs(state)
	}

	srv := &http.Server{
		Addr:              fmt.Sprintf(":%d", cfg.Port),
		Handler:           buildRouter(state),
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		log.Printf("BeruangKutub Server listening on http://0.0.0.0:%d", cfg.Port)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("HTTP server error: %v", err)
		}
	}()

	sig := make(chan os.Signal, 1)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM)
	<-sig
	shCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = srv.Shutdown(shCtx)
}
