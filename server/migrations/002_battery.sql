-- Battery Monitoring Schema (MVP, Fase 2, Fase 3 Health Score)
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS device_type TEXT NOT NULL DEFAULT 'inverter';

ALTER TABLE devices ADD COLUMN IF NOT EXISTS device_type TEXT NOT NULL DEFAULT 'inverter';
ALTER TABLE devices ADD COLUMN IF NOT EXISTS parent_device_id TEXT REFERENCES devices(id) ON DELETE SET NULL;
ALTER TABLE devices ADD COLUMN IF NOT EXISTS expected_modules INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_devices_parent ON devices (parent_device_id);
CREATE INDEX IF NOT EXISTS idx_devices_type ON devices (device_type);

CREATE TABLE IF NOT EXISTS battery_gateway (
  device_id          TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  current_sign       INTEGER NOT NULL DEFAULT 1,
  calibrated         BOOLEAN NOT NULL DEFAULT FALSE,
  sign_samples       INTEGER NOT NULL DEFAULT 0,
  sign_pos_votes     INTEGER NOT NULL DEFAULT 0,
  sign_neg_votes     INTEGER NOT NULL DEFAULT 0,
  last_found         JSONB NOT NULL DEFAULT '[]',
  scan_stable        BOOLEAN NOT NULL DEFAULT FALSE,
  consecutive_misses JSONB NOT NULL DEFAULT '{}',
  mismatch_since     TIMESTAMPTZ,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS battery_modules (
  id             TEXT PRIMARY KEY,
  device_id      TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  addr           INTEGER NOT NULL,
  generation     INTEGER NOT NULL DEFAULT 1,
  label          TEXT NOT NULL DEFAULT '',
  capacity_ah    DOUBLE PRECISION NOT NULL DEFAULT 100,
  serial         TEXT,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  replaced_at    TIMESTAMPTZ,
  replace_reason TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id, addr, generation)
);
CREATE INDEX IF NOT EXISTS idx_bat_modules_dev ON battery_modules (device_id, is_active, addr);

CREATE TABLE IF NOT EXISTS battery_latest (
  module_id           TEXT PRIMARY KEY REFERENCES battery_modules(id) ON DELETE CASCADE,
  device_id           TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  addr                INTEGER NOT NULL,
  online              BOOLEAN NOT NULL DEFAULT FALSE,
  status_code         INTEGER,
  status_text         TEXT,
  pack_v              DOUBLE PRECISION,
  bus_v               DOUBLE PRECISION,
  current_a           DOUBLE PRECISION,
  current_signed_a    DOUBLE PRECISION,
  power_w             DOUBLE PRECISION,
  soc                 DOUBLE PRECISION,
  soh                 DOUBLE PRECISION,
  cycles              INTEGER,
  discharge_kwh_total DOUBLE PRECISION,
  cells_mv            JSONB NOT NULL DEFAULT '[]',
  cell_min_mv         DOUBLE PRECISION,
  cell_max_mv         DOUBLE PRECISION,
  cell_diff_mv        DOUBLE PRECISION,
  temps_c             JSONB NOT NULL DEFAULT '[]',
  env_temp_c          DOUBLE PRECISION,
  temp_min_c          DOUBLE PRECISION,
  temp_max_c          DOUBLE PRECISION,
  alarm_words         JSONB NOT NULL DEFAULT '[]',
  alarms              TEXT[] NOT NULL DEFAULT '{}',
  last_seen_at        TIMESTAMPTZ,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_bat_latest_dev ON battery_latest (device_id);

CREATE TABLE IF NOT EXISTS battery_samples (
  id                  TEXT PRIMARY KEY,
  module_id           TEXT NOT NULL REFERENCES battery_modules(id) ON DELETE CASCADE,
  device_id           TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  ts                  TIMESTAMPTZ NOT NULL,
  pack_v              DOUBLE PRECISION,
  current_a           DOUBLE PRECISION,
  current_signed_a    DOUBLE PRECISION,
  power_w             DOUBLE PRECISION,
  soc                 DOUBLE PRECISION,
  soh                 DOUBLE PRECISION,
  cell_diff_mv        DOUBLE PRECISION,
  temp_max_c          DOUBLE PRECISION,
  discharge_kwh_total DOUBLE PRECISION,
  UNIQUE (module_id, ts)
);
CREATE INDEX IF NOT EXISTS idx_bat_samples_mod_ts ON battery_samples (module_id, ts DESC);
CREATE INDEX IF NOT EXISTS idx_bat_samples_dev_ts ON battery_samples (device_id, ts DESC);

CREATE TABLE IF NOT EXISTS battery_alarm_events (
  id         TEXT PRIMARY KEY,
  module_id  TEXT NOT NULL REFERENCES battery_modules(id) ON DELETE CASCADE,
  device_id  TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  alarm_code TEXT NOT NULL,
  alarm_name TEXT NOT NULL,
  severity   TEXT NOT NULL,
  kind       TEXT NOT NULL DEFAULT 'alarm',
  raised_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  cleared_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_bat_alarm_ev_dev ON battery_alarm_events (device_id, raised_at DESC);
CREATE INDEX IF NOT EXISTS idx_bat_alarm_ev_mod ON battery_alarm_events (module_id, cleared_at, raised_at DESC);

CREATE TABLE IF NOT EXISTS battery_daily (
  module_id        TEXT NOT NULL REFERENCES battery_modules(id) ON DELETE CASCADE,
  device_id        TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  day              DATE NOT NULL,
  soc_min          DOUBLE PRECISION,
  soc_max          DOUBLE PRECISION,
  soh_avg          DOUBLE PRECISION,
  cell_diff_p95    DOUBLE PRECISION,
  temp_over_45_pct DOUBLE PRECISION,
  cycles_max       INTEGER,
  discharge_kwh    DOUBLE PRECISION NOT NULL DEFAULT 0,
  charge_kwh_est   DOUBLE PRECISION NOT NULL DEFAULT 0,
  alarm_count      INTEGER NOT NULL DEFAULT 0,
  offline_minutes  INTEGER NOT NULL DEFAULT 0,
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (module_id, day)
);
CREATE INDEX IF NOT EXISTS idx_bat_daily_dev_day ON battery_daily (device_id, day DESC);

CREATE TABLE IF NOT EXISTS battery_health (
  module_id          TEXT NOT NULL REFERENCES battery_modules(id) ON DELETE CASCADE,
  device_id          TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  day                DATE NOT NULL,
  score              INTEGER NOT NULL,
  grade              TEXT NOT NULL,
  components         JSONB NOT NULL,
  soh_slope_per_year DOUBLE PRECISION,
  soh_r2             DOUBLE PRECISION,
  eol_date           DATE,
  confidence         TEXT,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (module_id, day)
);
CREATE INDEX IF NOT EXISTS idx_bat_health_mod_day ON battery_health (module_id, day DESC);
