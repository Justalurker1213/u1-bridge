"use strict";
/**
 * BambuStudio's presets (built-in and the user's own) with inheritance resolved.
 */
const fs = require("fs");
const path = require("path");
const { UserError } = require("./mesh");
const { findStudio, configDir, readSelection, profileDirs } = require("./studio");

const TYPES = ["machine", "process", "filament"];
const META = new Set(["type", "name", "inherits", "include", "from", "setting_id", "instantiation", "description", "filament_id", "base_id", "user_id", "updated_time", "version", "is_custom_defined"]);
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, ""));

class Presets {
  static async load() {
    const p = new Presets();
    p.selection = readSelection();
    p.vendors = new Map();
    for (const dir of profileDirs(await findStudio())) {
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith(".json")) continue;
        const vendor = f.slice(0, -5);
        if (p.vendors.has(vendor)) continue;
        try {
          const j = readJson(path.join(dir, f));
          const v = { machine: new Map(), process: new Map(), filament: new Map() };
          for (const t of TYPES) for (const e of j[`${t}_list`] || []) v[t].set(e.name, path.join(dir, vendor, e.sub_path));
          if (v.machine.size) p.vendors.set(vendor, v);
        } catch (_) {}
      }
    }
    p.user = { machine: new Map(), process: new Map(), filament: new Map() };
    const cfg = configDir();
    if (cfg) {
      const root = path.join(cfg, "user");
      const folders = p.selection.userFolder ? [p.selection.userFolder] : ["default"];
      for (const folder of folders) for (const t of TYPES) {
        for (const sub of ["", "base"]) {
          const d = path.join(root, path.basename(folder), t, sub);
          if (!fs.existsSync(d)) continue;
          for (const f of fs.readdirSync(d)) {
            if (!f.endsWith(".json")) continue;
            try {
              const j = readJson(path.join(d, f));
              p.user[t].set(j.name || f.slice(0, -5), path.join(d, f));
            } catch (_) {}
          }
        }
      }
    }
    p.cache = new Map();
    return p;
  }
  _find(type, name, vendor) {
    if (vendor && this.vendors.get(vendor)[type].has(name)) return { file: this.vendors.get(vendor)[type].get(name), vendor };
    if (!vendor && this.user[type].has(name)) return { file: this.user[type].get(name), vendor: null };
    for (const [v, m] of this.vendors) if (m[type].has(name)) return { file: m[type].get(name), vendor: v };
    return null;
  }
  /** { name, system: nearest built-in preset, isUser, values: every setting it ends up with } */
  resolve(type, name, vendor = null, depth = 0) {
    const key = `${type}|${vendor || ""}|${name}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const hit = depth < 20 && this._find(type, name, vendor);
    if (!hit) {
      const label = { machine: "printer", process: "process", filament: "filament" }[type];
      throw new UserError(`No ${label} preset called "${name}"`);
    }
    const own = readJson(hit.file);
    const values = {};
    let system = hit.vendor ? name : "";
    if (own.inherits) {
      const parent = this.resolve(type, own.inherits, hit.vendor, depth + 1);
      Object.assign(values, parent.values);
      if (!hit.vendor) system = parent.system;
    }
    for (const inc of [].concat(own.include || [])) {
      const part = this.resolve(type, inc, hit.vendor, depth + 1);
      Object.assign(values, part.own);
    }
    const ownValues = {};
    for (const [k, v] of Object.entries(own)) if (!META.has(k)) ownValues[k] = v;
    Object.assign(values, ownValues);
    const r = { name, type, system, isUser: !hit.vendor, usable: own.instantiation !== "false", values, own: ownValues, filamentId: own.filament_id || "" };
    if (!r.filamentId && own.inherits) r.filamentId = this.resolve(type, own.inherits, hit.vendor, depth + 1).filamentId;
    this.cache.set(key, r);
    return r;
  }
  names(type) {
    const out = new Set(this.user[type].keys());
    for (const v of this.vendors.values()) for (const n of v[type].keys()) if (!/^fdm_| template /.test(n)) out.add(n);
    return [...out];
  }
  /** Presets of a type that fit a printer. */
  compatible(type, printer) {
    const m = this.resolve("machine", printer);
    const names = [];
    const vendorOf = [...this.vendors.entries()].find(([, v]) => v.machine.has(m.system));
    const pool = new Set([...this.user[type].keys(), ...vendorOf ? vendorOf[1][type].keys() : []]);
    for (const n of pool) {
      try {
        const r = this.resolve(type, n);
        const c = r.values.compatible_printers || [];
        if (r.usable && (c.includes(m.name) || c.includes(m.system))) names.push(n);
      } catch (_) {}
    }
    return names;
  }
}

function changedFromSystem(presets, r) {
  if (!r.isUser || !r.system) return [];
  const base = presets.resolve(r.type, r.system).values;
  return Object.keys(r.values).filter((k) => !["compatible_printers", "print_settings_id", "filament_settings_id", "printer_settings_id"].includes(k) && JSON.stringify(r.values[k]) !== JSON.stringify(base[k]));
}

module.exports = { Presets, changedFromSystem };
