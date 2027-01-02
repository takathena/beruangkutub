package main

import (
	"testing"
	"time"
)

func TestBatteryAlarmCatalogAndDecode(t *testing.T) {
	cat := loadBatteryAlarms()
	if len(cat) != 104 {
		t.Fatalf("expected 104 alarm codes, got %d", len(cat))
	}
	def, ok := cat["s1b8"]
	if !ok || def.Name != "Proteksi arus charge tinggi" || def.Severity != "critical" || def.Kind != "protection" {
		t.Fatalf("unexpected s1b8 def: %+v ok=%v", def, ok)
	}

	// Status 1: bit 8 (0x0100) + bit 11 (reserved, should be ignored)
	// Status 2: bit 0 (0x0001)
	words := []int64{0x0900, 0x0001, 0, 0, 0, 0, 0, 0, 0}
	codes := decodeAlarmWords(words)
	if len(codes) != 2 || codes[0] != "s1b8" || codes[1] != "s2b0" {
		t.Fatalf("unexpected decoded alarm codes: %v", codes)
	}
}

func TestBatteryHealthScoreAndRegression(t *testing.T) {
	today := time.Date(2026, 12, 25, 0, 0, 0, 0, time.UTC)

	// Case 1: 7 days data -> no eolDate, high score ("baik")
	soh7 := []float64{100, 100, 99.9, 99.9, 99.8, 99.8, 99.7}
	res7 := computeHealthScoreFromInputs(99.7, 15.0, 0.0, 50, 0, soh7, today)
	if res7.Grade != "baik" || res7.Score < 90 {
		t.Fatalf("expected baik >=90, got score=%d grade=%s", res7.Score, res7.Grade)
	}
	if res7.EolDate != nil {
		t.Fatalf("expected nil EolDate for < 90 days data, got %v", *res7.EolDate)
	}
	if res7.Confidence != "rendah" {
		t.Fatalf("expected rendah confidence for 7 days, got %s", res7.Confidence)
	}

	// Case 2: 120 days declining SOH (100 -> 94, ~0.05/day) -> sedang confidence, non-nil eolDate
	soh120 := make([]float64, 120)
	for i := 0; i < 120; i++ {
		soh120[i] = 100.0 - 0.05*float64(i)
	}
	res120 := computeHealthScoreFromInputs(94.0, 40.0, 1.0, 700, 1, soh120, today)
	if res120.Confidence != "sedang" {
		t.Fatalf("expected sedang confidence, got %s (r2=%.3f)", res120.Confidence, res120.SohR2)
	}
	if res120.EolDate == nil {
		t.Fatalf("expected non-nil EolDate for declining 120-day SOH")
	}
	if res120.SohSlopePerYear >= 0 {
		t.Fatalf("expected negative slope, got %.2f", res120.SohSlopePerYear)
	}

	// Case 3: Critical battery
	resCrit := computeHealthScoreFromInputs(62.0, 120.0, 6.0, 3500, 6, soh7, today)
	if resCrit.Grade != "kritis" || resCrit.Score >= 60 {
		t.Fatalf("expected kritis <60, got score=%d grade=%s", resCrit.Score, resCrit.Grade)
	}
}
