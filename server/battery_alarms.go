package main

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"sync"
)

//go:embed battery_alarms.json
var batteryAlarmsJSON []byte

//go:embed firmware_r311.py
var firmwareR311Py []byte

type BatteryAlarmDef struct {
	Name     string `json:"name"`
	Severity string `json:"severity"`
	Kind     string `json:"kind"`
	Status   int    `json:"status"`
	Bit      int    `json:"bit"`
}

var (
	batteryAlarmsOnce sync.Once
	batteryAlarmsMap  map[string]BatteryAlarmDef
)

func loadBatteryAlarms() map[string]BatteryAlarmDef {
	batteryAlarmsOnce.Do(func() {
		batteryAlarmsMap = map[string]BatteryAlarmDef{}
		_ = json.Unmarshal(batteryAlarmsJSON, &batteryAlarmsMap)
	})
	return batteryAlarmsMap
}

func decodeAlarmWords(words []int64) []string {
	catalog := loadBatteryAlarms()
	var active []string
	for idx, w := range words {
		statusNum := idx + 1
		if statusNum > 9 {
			break
		}
		for bit := 0; bit < 16; bit++ {
			if (w & (1 << bit)) != 0 {
				code := fmt.Sprintf("s%db%d", statusNum, bit)
				if _, ok := catalog[code]; ok {
					active = append(active, code)
				}
			}
		}
	}
	if active == nil {
		return []string{}
	}
	return active
}

type BatteryAlertCfg struct {
	PackVLow       float64
	PackVHigh      float64
	CellDiffWarnMv float64
	CellDiffCritMv float64
	TempWarnC      float64
	TempCritC      float64
	LowSocPct      float64
}

func defaultBatteryAlertCfg() BatteryAlertCfg {
	return BatteryAlertCfg{
		PackVLow:       46.0,
		PackVHigh:      54.5,
		CellDiffWarnMv: 50.0,
		CellDiffCritMv: 100.0,
		TempWarnC:      45.0,
		TempCritC:      55.0,
		LowSocPct:      20.0,
	}
}

func resolveBatteryAlertCfg(alertConfigJSON *string) BatteryAlertCfg {
	cfg := defaultBatteryAlertCfg()
	if alertConfigJSON == nil || *alertConfigJSON == "" {
		return cfg
	}
	m := parseObjText(*alertConfigJSON)
	if m == nil {
		return cfg
	}
	if v, ok := jFloat(m, "pack_v_low"); ok {
		cfg.PackVLow = v
	}
	if v, ok := jFloat(m, "pack_v_high"); ok {
		cfg.PackVHigh = v
	}
	if v, ok := jFloat(m, "cell_diff_warn_mv"); ok {
		cfg.CellDiffWarnMv = v
	}
	if v, ok := jFloat(m, "cell_diff_crit_mv"); ok {
		cfg.CellDiffCritMv = v
	}
	if v, ok := jFloat(m, "temp_warn_c"); ok {
		cfg.TempWarnC = v
	}
	if v, ok := jFloat(m, "temp_crit_c"); ok {
		cfg.TempCritC = v
	}
	if v, ok := jFloat(m, "low_soc_pct"); ok {
		cfg.LowSocPct = v
	}
	return cfg
}
