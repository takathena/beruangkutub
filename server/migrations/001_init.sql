-- BeruangKutub Lite Schema (PostgreSQL 17 — tanpa TimescaleDB, tanpa fitur yang di-drop)
CREATE TABLE IF NOT EXISTS users (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  email            TEXT NOT NULL UNIQUE,
  password_hash    TEXT NOT NULL,
  role             TEXT NOT NULL DEFAULT 'client',
  locale           TEXT NOT NULL DEFAULT 'id',
  rate_rp_per_kwh  DOUBLE PRECISION NOT NULL DEFAULT 1444.7,
  is_active        BOOLEAN NOT NULL DEFAULT TRUE,
  bot_token        TEXT,
  chat_id          TEXT,
  telegram_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  telegram_events  TEXT NOT NULL DEFAULT 'fault,warning,offline,low_soc',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  id              TEXT PRIMARY KEY,
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  impersonated_by TEXT,
  expires_at      TIMESTAMPTZ NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);

CREATE TABLE IF NOT EXISTS profiles (
  key           TEXT PRIMARY KEY,
  vendor        TEXT NOT NULL,
  model         TEXT NOT NULL,
  protocol      TEXT NOT NULL DEFAULT 'modbus-rtu',
  baudrate      INTEGER NOT NULL DEFAULT 9600,
  description   TEXT,
  writable_json TEXT NOT NULL DEFAULT '[]',
  metrics_json  TEXT NOT NULL DEFAULT '[]',
  decoder_json  TEXT NOT NULL DEFAULT '{}',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS devices (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  serial        TEXT UNIQUE,
  token_hash    TEXT NOT NULL UNIQUE,
  token_enc     TEXT NOT NULL DEFAULT '',
  profile_key   TEXT NOT NULL REFERENCES profiles(key),
  location      TEXT,
  lat           DOUBLE PRECISION,
  lon           DOUBLE PRECISION,
  loc_key       TEXT,
  image_url     TEXT,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'offline',
  is_disabled   BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at    TIMESTAMPTZ,
  last_seen_at  TIMESTAMPTZ,
  alert_config  JSONB,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_devices_owner ON devices (owner_user_id);

CREATE TABLE IF NOT EXISTS readings (
  id                TEXT PRIMARY KEY,
  device_id         TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  ts                TIMESTAMPTZ NOT NULL,
  ts_source         TEXT NOT NULL DEFAULT 'server',
  pv_w              DOUBLE PRECISION NOT NULL DEFAULT 0,
  load_w            DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_w            DOUBLE PRECISION NOT NULL DEFAULT 0,
  soc               DOUBLE PRECISION NOT NULL DEFAULT 0,
  grid_w            DOUBLE PRECISION NOT NULL DEFAULT 0,
  grid_v            DOUBLE PRECISION NOT NULL DEFAULT 0,
  bat_v             DOUBLE PRECISION NOT NULL DEFAULT 0,
  temp_c            DOUBLE PRECISION NOT NULL DEFAULT 28,
  room_temp_c       DOUBLE PRECISION,
  fault             INTEGER NOT NULL DEFAULT 0,
  warning           INTEGER NOT NULL DEFAULT 0,
  pv_wh             DOUBLE PRECISION NOT NULL DEFAULT 0,
  load_wh           DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_charge_wh    DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_discharge_wh DOUBLE PRECISION NOT NULL DEFAULT 0,
  grid_import_wh    DOUBLE PRECISION NOT NULL DEFAULT 0,
  UNIQUE (device_id, ts)
);
CREATE INDEX IF NOT EXISTS idx_readings_dev_ts ON readings (device_id, ts DESC);

CREATE TABLE IF NOT EXISTS daily_energy (
  device_id          TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  day                DATE NOT NULL,
  pv_kwh             DOUBLE PRECISION NOT NULL DEFAULT 0,
  load_kwh           DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_charge_kwh    DOUBLE PRECISION NOT NULL DEFAULT 0,
  batt_discharge_kwh DOUBLE PRECISION NOT NULL DEFAULT 0,
  grid_import_kwh    DOUBLE PRECISION NOT NULL DEFAULT 0,
  hemat_kwh          DOUBLE PRECISION NOT NULL DEFAULT 0,
  weather_condition  TEXT NOT NULL DEFAULT '-',
  cloud_pct          DOUBLE PRECISION NOT NULL DEFAULT 50,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, day)
);
CREATE INDEX IF NOT EXISTS idx_daily_device_day ON daily_energy (device_id, day DESC);

CREATE TABLE IF NOT EXISTS ingest_dedupe (
  device_id  TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  payload_id TEXT NOT NULL,
  ts         TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (device_id, payload_id)
);

CREATE TABLE IF NOT EXISTS device_settings (
  device_id TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  values    TEXT NOT NULL DEFAULT '{}',
  desired   TEXT NOT NULL DEFAULT '{}',
  synced_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS commands (
  id            TEXT PRIMARY KEY,
  device_id     TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  reg           INTEGER NOT NULL,
  value         INTEGER NOT NULL,
  label         TEXT NOT NULL,
  key           TEXT,
  old_shown     TEXT,
  status        TEXT NOT NULL DEFAULT 'pending',
  detail        TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at       TIMESTAMPTZ,
  result_at     TIMESTAMPTZ,
  result_detail TEXT
);
CREATE INDEX IF NOT EXISTS idx_commands_device_status ON commands (device_id, status);
CREATE INDEX IF NOT EXISTS idx_commands_created ON commands (created_at);

CREATE TABLE IF NOT EXISTS alerts (
  id        TEXT PRIMARY KEY,
  device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  type      TEXT NOT NULL,
  severity  TEXT NOT NULL,
  message   TEXT NOT NULL,
  ts        TIMESTAMPTZ NOT NULL DEFAULT now(),
  read_at   TIMESTAMPTZ,
  delivered BOOLEAN NOT NULL DEFAULT FALSE
);
CREATE INDEX IF NOT EXISTS idx_alerts_device_ts ON alerts (device_id, ts DESC);

CREATE TABLE IF NOT EXISTS audits (
  id        TEXT PRIMARY KEY,
  device_id TEXT REFERENCES devices(id) ON DELETE CASCADE,
  user_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  actor     TEXT NOT NULL,
  action    TEXT NOT NULL,
  target    TEXT,
  old_val   TEXT,
  new_val   TEXT,
  status    TEXT NOT NULL DEFAULT 'ok',
  detail    TEXT,
  ts        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_audits_ts ON audits (ts DESC);
CREATE INDEX IF NOT EXISTS idx_audits_action ON audits (action);

CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weather_days (
  id         TEXT PRIMARY KEY,
  loc_key    TEXT NOT NULL DEFAULT 'global',
  day        TEXT NOT NULL,
  cloud_pct  DOUBLE PRECISION NOT NULL DEFAULT 50,
  condition  TEXT NOT NULL DEFAULT 'partly',
  bmkg_desc  TEXT NOT NULL DEFAULT 'Berawan',
  temp_min_c DOUBLE PRECISION NOT NULL DEFAULT 23,
  temp_max_c DOUBLE PRECISION NOT NULL DEFAULT 32,
  humidity   DOUBLE PRECISION NOT NULL DEFAULT 70,
  wind_kph   DOUBLE PRECISION NOT NULL DEFAULT 0,
  precip_mm  DOUBLE PRECISION NOT NULL DEFAULT 0,
  forecast   BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (loc_key, day)
);
CREATE INDEX IF NOT EXISTS idx_weather_loc_day ON weather_days (loc_key, day DESC);

CREATE TABLE IF NOT EXISTS weather_hourly (
  loc_key    TEXT NOT NULL,
  hour_ts    TIMESTAMP NOT NULL,
  temp_c     DOUBLE PRECISION NOT NULL,
  cloud_pct  DOUBLE PRECISION NOT NULL DEFAULT 50,
  precip_mm  DOUBLE PRECISION NOT NULL DEFAULT 0,
  condition  TEXT NOT NULL DEFAULT 'partly',
  bmkg_desc  TEXT NOT NULL DEFAULT 'Berawan',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (loc_key, hour_ts)
);
CREATE INDEX IF NOT EXISTS idx_weather_hourly_loc ON weather_hourly (loc_key, hour_ts);

CREATE TABLE IF NOT EXISTS device_goals (
  device_id   TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
  monthly_kwh DOUBLE PRECISION NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_prefs (
  user_id       TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  morning_on    BOOLEAN NOT NULL DEFAULT FALSE,
  pv_anomaly_on BOOLEAN NOT NULL DEFAULT TRUE,
  night_load_on BOOLEAN NOT NULL DEFAULT TRUE,
  battery_on    BOOLEAN NOT NULL DEFAULT TRUE,
  good_news_on  BOOLEAN NOT NULL DEFAULT TRUE,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_log (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rule    TEXT NOT NULL,
  day     TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, rule)
);

CREATE TABLE IF NOT EXISTS telegram_links (
  user_id   TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  chat_id   TEXT NOT NULL UNIQUE,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telegram_link_codes (
  code       TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at    TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS webhook_endpoints (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url        TEXT NOT NULL,
  secret     TEXT NOT NULL,
  events     TEXT NOT NULL DEFAULT 'device_offline,subscription_expired,daily_goal',
  active     BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_wh_endpoints_user ON webhook_endpoints (user_id);

CREATE TABLE IF NOT EXISTS webhook_deliveries (
  id              TEXT PRIMARY KEY,
  endpoint_id     TEXT NOT NULL REFERENCES webhook_endpoints(id) ON DELETE CASCADE,
  event           TEXT NOT NULL,
  payload         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  attempts        INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_code       INTEGER,
  last_error      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_whd_pending ON webhook_deliveries (status, next_attempt_at);

CREATE TABLE IF NOT EXISTS report_logs (
  id         TEXT PRIMARY KEY,
  device_id  TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  month      TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',
  detail     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (device_id, month)
);
