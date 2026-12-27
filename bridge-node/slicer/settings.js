"use strict";
/**
 * Checks setting changes against BambuStudio's own types and limits
 * (settings.json, taken from PrintConfig.cpp of 02.09.02).
 */
const { UserError } = require("./mesh");
const DEFS = require("./settings.json");

const BLOCKED = /gcode|post_process|_host|apikey|inherits|compatible|settings_id|_notes?$|filename_format/;
const first = (v) => Array.isArray(v) ? v[0] : v;
const num = (v) => parseFloat(first(v));

function suggestKeys(key) {
  const words = key.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2);
  return Object.keys(DEFS).map((k) => [k, words.filter((w) => k.includes(w)).length]).filter(([, n]) => n).sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).slice(0, 5).map(([k]) => k);
}

function cleanValue(key, value, def) {
  const one = (v) => {
    const t = def.type.replace(/sNullable$|s$/, "");
    if (t === "Bool") {
      if ([true, 1, "1", "true"].includes(v)) return "1";
      if ([false, 0, "0", "false"].includes(v)) return "0";
      throw new UserError(`${key} is on/off; use true or false`);
    }
    if (def.values) {
      if (!def.values.includes(String(v))) throw new UserError(`${key} can't be "${v}". Allowed: ${def.values.join(", ")}`);
      return String(v);
    }
    if (["Float", "Int", "Percent", "FloatOrPercent"].includes(t)) {
      const m = /^\s*(-?\d+(?:\.\d+)?)\s*(%?)\s*$/.exec(String(v));
      if (!m) throw new UserError(`${key} needs a number${def.unit ? ` (${def.unit})` : ""}, not "${v}"`);
      const n = +m[1];
      if (m[2] && !/Percent/.test(t)) throw new UserError(`${key} is in ${def.unit || "plain numbers"}, not percent`);
      if (t === "Int" && !Number.isInteger(n)) throw new UserError(`${key} needs a whole number`);
      if (def.min !== undefined && n < def.min) throw new UserError(`${key} can't be below ${def.min}`);
      if (def.max !== undefined && n > def.max && !(t === "FloatOrPercent" && m[2])) throw new UserError(`${key} can't be above ${def.max}`);
      return t === "Percent" || t === "FloatOrPercent" && m[2] ? `${n}%` : String(n);
    }
    const s = String(v);
    if (/[\r\n]/.test(s) || s.length > 200) throw new UserError(`${key}: that value isn't accepted`);
    return s;
  };
  return Array.isArray(value) ? value.map(one) : one(value);
}

function checkChanges(changes, config, filamentSlot) {
  const out = { process: {}, filament: {}, before: {} };
  const names = [].concat(config.filament_settings_id || []);
  for (const [key, raw] of Object.entries(changes || {})) {
    const def = DEFS[key];
    if (BLOCKED.test(key)) throw new UserError(`${key} can't be changed from here. Change it in BambuStudio if you need to.`);
    if (!def) throw new UserError(`There's no setting called "${key}". Close matches: ${suggestKeys(key).join(", ") || "none"}`);
    const v = cleanValue(key, raw, def);
    const now = config[key];
    const list = Array.isArray(now) || now === undefined && /s(Nullable)?$/.test(def.type);
    if (def.scope === "filament") {
      if (names.length > 1 && !filamentSlot && new Set(names).size > 1) throw new UserError(`${key} is a filament setting and the project has ${names.length} different filaments`);
      const self = [].concat(config.filament_self_index || []).map(Number);
      const cur = [].concat(now === undefined ? names.map(() => String(first(v))) : now);
      const slotOf = (i) => self.length === cur.length ? self[i] : Math.floor(i / Math.max(1, cur.length / Math.max(1, names.length))) + 1;
      out.filament[key] = cur.map((c, i) => !filamentSlot || slotOf(i) === filamentSlot ? String(first(v)) : c);
    } else {
      if (Array.isArray(v) && !list) throw new UserError(`${key} takes one value`);
      out.process[key] = !list ? v : Array.isArray(v) && now && v.length === now.length ? v : (now || [0]).map(() => first(v));
    }
    out.before[key] = now === undefined ? null : now;
  }
  checkSane({ ...config, ...out.process, ...out.filament }, changes || {});
  return out;
}

function checkSane(c, changed) {
  const nozzle = num(c.nozzle_diameter) || 0.4;
  if ("layer_height" in changed || "initial_layer_print_height" in changed) {
    for (const k of ["layer_height", "initial_layer_print_height"]) {
      const h = num(c[k]);
      const max = num(c.max_layer_height) || nozzle * 0.8, min = num(c.min_layer_height) || 0.04;
      if (k in changed && (h > Math.max(max, nozzle * 0.75) + 1e-6 || h < min - 1e-6)) throw new UserError(`${k} ${h} mm is outside what a ${nozzle} mm nozzle prints here (${min}-${max} mm)`);
    }
  }
  for (const k of ["nozzle_temperature", "nozzle_temperature_initial_layer"]) {
    if (!(k in changed)) continue;
    [].concat(c[k]).forEach((t, i) => {
      const lo = num([].concat(c.nozzle_temperature_range_low || [])[i] ?? c.nozzle_temperature_range_low), hi = num([].concat(c.nozzle_temperature_range_high || [])[i] ?? c.nozzle_temperature_range_high);
      if (+t > hi || +t < lo) throw new UserError(`${k} ${t} °C is outside the filament preset's range (${lo}-${hi} °C)`);
    });
  }
  for (const k of Object.keys(changed)) if (/_plate_temp/.test(k) && num(c[k]) > 120) throw new UserError(`${k} is limited to 120 °C here`);
  for (const k of Object.keys(changed)) if (/line_width$/.test(k) && num(c[k]) > 0 && !/%/.test(String(first(c[k]))) && (num(c[k]) < nozzle * 0.75 || num(c[k]) > nozzle * 2)) throw new UserError(`${k} ${num(c[k])} mm doesn't suit a ${nozzle} mm nozzle`);
}

module.exports = { DEFS, checkChanges, cleanValue, first, num };
