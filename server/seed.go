// Migrasi otomatis & seed master (3 profil inverter + admin awal jika users kosong).
package main

import (
	"context"
	"crypto/sha512"
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed migrations/*.sql
var migrationsFS embed.FS

func runMigrations(ctx context.Context, pool *pgxpool.Pool) {
	_, err := pool.Exec(ctx, `CREATE TABLE IF NOT EXISTS _sqlx_migrations (
		version BIGINT PRIMARY KEY,
		description TEXT NOT NULL,
		installed_on TIMESTAMPTZ NOT NULL DEFAULT now(),
		success BOOLEAN NOT NULL,
		checksum BYTEA NOT NULL,
		execution_time BIGINT NOT NULL DEFAULT 0
	)`)
	if err != nil {
		log.Fatalf("MIGRASI GAGAL: %v", err)
	}
	applied := map[int64]bool{}
	if rows, err := pool.Query(ctx, "SELECT version FROM _sqlx_migrations WHERE success = true"); err == nil {
		for rows.Next() {
			var v int64
			if rows.Scan(&v) == nil {
				applied[v] = true
			}
		}
		rows.Close()
	}
	entries, err := fs.ReadDir(migrationsFS, "migrations")
	if err != nil {
		log.Fatalf("ReadDir migrations gagal: %v", err)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Name() < entries[j].Name() })
	for _, ent := range entries {
		if !strings.HasSuffix(ent.Name(), ".sql") {
			continue
		}
		verS, desc, ok := strings.Cut(strings.TrimSuffix(ent.Name(), ".sql"), "_")
		if !ok {
			continue
		}
		ver, err := strconv.ParseInt(verS, 10, 64)
		if err != nil || applied[ver] {
			continue
		}
		raw, _ := fs.ReadFile(migrationsFS, "migrations/"+ent.Name())
		sum := sha512.Sum384(raw)
		if _, err := pool.Exec(ctx, string(raw)); err != nil {
			log.Fatalf("migrasi %s gagal: %v", ent.Name(), err)
		}
		_, _ = pool.Exec(ctx,
			"INSERT INTO _sqlx_migrations (version, description, success, checksum) VALUES ($1,$2,true,$3)",
			ver, strings.ReplaceAll(desc, "_", " "), sum[:])
		log.Printf("migrasi %s OK", ent.Name())
	}
}

func seedMaster(ctx context.Context, pool *pgxpool.Pool) {
	// 1. Seed profil inverter bawaan dari folder profiles/
	type profMeta struct {
		key, vendor, model, desc, file, devType string
	}
	items := []profMeta{
		{"growatt-spf-5000-es", "Growatt", "SPF 5000 ES", "Growatt off-grid hybrid 5 kW", "profiles/growatt-spf-5000-es.json", "inverter"},
		{"growatt-spf-6000-plus", "Growatt", "SPF 6000 Plus", "Growatt 6 kW dual MPPT", "profiles/growatt-spf-6000-plus.json", "inverter"},
		{"deye-sun-6k-og03", "Deye", "SUN-6.6K-OG03LP1-EU-AM2", "Deye single-phase 6.6 kW hybrid", "profiles/deye-sun-6k-og03.json", "inverter"},
		{"zte-r311-bus", "ZTE", "ZXESM R311", "ZTE ZXESM R311 LFP 48V 15S Battery Bus (Read-Only)", "profiles/zte-r311-bus.json", "battery"},
	}
	exeDir := "."
	if exe, err := os.Executable(); err == nil {
		exeDir = filepath.Dir(exe)
	}
	for _, it := range items {
		var raw []byte
		var err error
		for _, p := range []string{it.file, filepath.Join(exeDir, it.file)} {
			if raw, err = os.ReadFile(p); err == nil {
				break
			}
		}
		if len(raw) == 0 {
			continue
		}
		var doc map[string]any
		if json.Unmarshal(raw, &doc) != nil {
			continue
		}
		wB, _ := json.Marshal(doc["writable"])
		mB, _ := json.Marshal(doc["metrics"])
		dB, _ := json.Marshal(doc["decoder"])
		_, _ = pool.Exec(ctx,
			`INSERT INTO profiles (key, vendor, model, device_type, protocol, baudrate, description, writable_json, metrics_json, decoder_json)
			 VALUES ($1,$2,$3,$4,'modbus-rtu',9600,$5,$6,$7,$8)
			 ON CONFLICT (key) DO UPDATE SET
			   vendor = EXCLUDED.vendor, model = EXCLUDED.model, device_type = EXCLUDED.device_type, description = EXCLUDED.description,
			   writable_json = EXCLUDED.writable_json, metrics_json = EXCLUDED.metrics_json, decoder_json = EXCLUDED.decoder_json`,
			it.key, it.vendor, it.model, it.devType, it.desc, string(wB), string(mB), string(dB))
	}

	// 2. Pastikan ada 1 user admin awal jika tabel users masih kosong
	cnt, err := queryCount(ctx, pool, "SELECT COUNT(1) FROM users")
	if err == nil && cnt == 0 {
		adminEmail := strings.TrimSpace(os.Getenv("ADMIN_EMAIL"))
		if adminEmail == "" {
			adminEmail = "owner@polarbear.id"
		}
		adminPass := os.Getenv("ADMIN_PASSWORD")
		if adminPass == "" {
			adminPass = "polarbear123"
		}
		if _, err := pool.Exec(ctx,
			"INSERT INTO users (id, name, email, password_hash, role, locale, rate_rp_per_kwh) VALUES ($1,'Owner BeruangKutub',$2,$3,'admin','id',1444.7)",
			genID(), adminEmail, hashPassword(adminPass)); err == nil {
			log.Printf("[seed] admin awal dibuat: %s", adminEmail)
		}
	}
}
