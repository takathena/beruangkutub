-- Split daya PV per MPPT (MPPT 1 / MPPT 2) pada tabel readings.
-- pv_w tetap menyimpan total (pv1_w + pv2_w) untuk kompatibilitas agregasi lama.
ALTER TABLE readings ADD COLUMN IF NOT EXISTS pv1_w DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE readings ADD COLUMN IF NOT EXISTS pv2_w DOUBLE PRECISION NOT NULL DEFAULT 0;