-- Daya rating perangkat (watt), mis. SPF 6000 Plus = 6000.
-- Dipakai untuk hitungan beban terhadap rating inverter di dashboard.
ALTER TABLE devices ADD COLUMN IF NOT EXISTS rated_w INTEGER NOT NULL DEFAULT 0;