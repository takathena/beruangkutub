package main

import (
	"testing"
	"time"
)

func TestIngestRoomTempAndClockSkew(t *testing.T) {
	if v := extractRoomTemp(Obj{"room_temp": 30.26}); v == nil || *v != 30.3 {
		t.Fatalf("extractRoomTemp expected 30.3, got %v", v)
	}
	if v := extractRoomTemp(Obj{"room_temp": 140.0}); v != nil {
		t.Fatalf("out-of-range room_temp expected nil")
	}

	now := time.Date(2026, 12, 17, 7, 30, 0, 0, time.UTC)
	seen, ok := ingestFreshSeenAt(now.Add(45*time.Second), now)
	if !ok || !seen.Equal(now) {
		t.Fatalf("expected +45s skew ok & clamped, got ok=%v seen=%v", ok, seen)
	}
	if _, ok := ingestFreshSeenAt(now.Add(-16*time.Minute), now); ok {
		t.Fatalf("expected -16m reading stale")
	}
}

func TestBmkgSlugAndDeviceAccess(t *testing.T) {
	if got := bmkgSlug("Hujan Petir"); got != "hujan-petir" {
		t.Fatalf("bmkgSlug = %q", got)
	}
	if got := bmkgSlug("Cerah Berawan"); got != "cerah-berawan" {
		t.Fatalf("bmkgSlug = %q", got)
	}

	now := time.Date(2026, 12, 17, 8, 0, 0, 0, time.UTC)
	exp := now.Add(30 * 24 * time.Hour)
	d := &DeviceFull{ID: "d1", IsDisabled: false, ExpiresAt: &exp}
	if !deviceIsActive(d, now) {
		t.Fatalf("expected active device")
	}
	d.IsDisabled = true
	if deviceIsActive(d, now) {
		t.Fatalf("disabled device must not be active")
	}
	past := now.Add(-1 * time.Hour)
	d.IsDisabled = false
	d.ExpiresAt = &past
	if deviceIsActive(d, now) {
		t.Fatalf("expired device must not be active")
	}
}

func TestDecodeRegisters(t *testing.T) {
	tU16, tS16, tU32 := "u16", "s16", "u32"
	s01 := 0.1
	spec := &DecoderSpec{
		Input: []DecoderMapEntry{
			{I: 0, K: "pv1_w", T: &tU16},
			{I: 1, K: "bat_w", T: &tS16},
			{I: 2, K: "out_w", T: &tU32, S: &s01},
		},
	}
	dec := decodeRegisters(spec, []int64{1200, 0xFFCE, 0, 5000}, nil)
	r := deriveReading(dec.Fields)
	if r.PvW != 1200 || r.BattW != -50 || r.LoadW != 500 {
		t.Fatalf("unexpected decoded telemetry: %+v", r)
	}
}
