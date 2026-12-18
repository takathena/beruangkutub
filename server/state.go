package main

import (
	"net/http"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type LockEntry struct {
	Count         uint32
	FirstMs       int64
	LockedUntilMs int64
}

type AppState struct {
	Cfg  *Config
	Pool *pgxpool.Pool
	HTTP *http.Client

	mu            sync.Mutex
	ingestRL      map[string]rlEntry
	LoginFails    map[string]*LockEntry
	CmdRL         map[string]int64
	TgDedup       map[string]int64
	LastJobTickMs int64
	LastWeatherAt time.Time
	LastCleanAt   time.Time
}

type rlEntry struct {
	Count  uint32
	Window uint64
}

func newAppState(cfg *Config, pool *pgxpool.Pool) *AppState {
	return &AppState{
		Cfg:        cfg,
		Pool:       pool,
		HTTP:       &http.Client{Timeout: 12 * time.Second},
		ingestRL:   map[string]rlEntry{},
		LoginFails: map[string]*LockEntry{},
		CmdRL:      map[string]int64{},
		TgDedup:    map[string]int64{},
	}
}
