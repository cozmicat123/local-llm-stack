import fs from "node:fs";

const ZONES = {
  batt: "/sys/class/thermal/thermal_zone107/temp",
  skin: "/sys/class/thermal/thermal_zone63/temp",
  npu0: "/sys/class/thermal/thermal_zone30/temp",
};

function readZoneC(p) {
  try {
    const raw = fs.readFileSync(p, "utf8").trim();
    const n = Number(raw);
    if (!Number.isFinite(n)) return null;
    return Math.abs(n) > 200 ? n / 1000 : n;
  } catch {
    return null;
  }
}

export function readThermals() {
  return {
    batt: readZoneC(ZONES.batt),
    skin: readZoneC(ZONES.skin),
    npu0: readZoneC(ZONES.npu0),
  };
}

export function checkThermalGate(cfg) {
  const t = readThermals();
  if (!cfg.enabled) return { ok: true, temps: t, reason: null };
  const breaches = [];
  if (t.batt !== null && t.batt >= cfg.battMaxC) {
    breaches.push(`batt=${t.batt.toFixed(1)}C>=${cfg.battMaxC}C`);
  }
  if (t.skin !== null && t.skin >= cfg.skinMaxC) {
    breaches.push(`skin=${t.skin.toFixed(1)}C>=${cfg.skinMaxC}C`);
  }
  if (t.npu0 !== null && t.npu0 >= cfg.npuMaxC) {
    breaches.push(`npu0=${t.npu0.toFixed(1)}C>=${cfg.npuMaxC}C`);
  }
  return {
    ok: breaches.length === 0,
    temps: t,
    reason: breaches.length ? breaches.join(", ") : null,
  };
}
