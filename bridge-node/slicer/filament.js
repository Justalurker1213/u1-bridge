"use strict";
/**
 * Adds a custom filament preset to the user's BambuStudio presets. Never changes an existing one.
 */
const fs = require("fs");
const path = require("path");
const { UserError } = require("./mesh");
const { DEFS, checkChanges, num } = require("./settings");
const { configDir, appVersion } = require("./studio");
const { changedFromSystem } = require("./presets");

const same = (a, b) => JSON.stringify([].concat(a)) === JSON.stringify([].concat(b));

function profileName(name, base) {
  let n = String(name).trim().replace(/\s+/g, " ");
  if (!n) throw new UserError("Give the new profile a name.");
  if (!n.includes("@") && base.includes("@")) n += ` ${base.slice(base.indexOf("@"))}`;
  if (n.startsWith("@") || n.length > 100 || /[<>:"/\\|?*[\];,]/.test(n) || [...n].some((c) => c < " ") || /^\.|\.$/.test(n)) throw new UserError(`That name can't be used. Leave out < > [ ] : / \\ | ? * " ; and commas, and keep it under 100 characters.`);
  return n;
}

function createFilament(presets, { name, basedOn, settings, vendor }) {
  const dir = configDir();
  if (!dir) throw new UserError("BambuStudio's settings folder wasn't found. Open and close BambuStudio once, then try again.");
  const base = presets.resolve("filament", basedOn);
  if (!base.usable) throw new UserError(`"${basedOn}" is an internal template. Pick another one.`);
  if (!base.system) throw new UserError(`"${basedOn}" isn't based on a built-in profile, so it can't be used as a starting point here. Copy it in BambuStudio instead.`);
  const full = profileName(name, basedOn);
  const taken = presets.names("filament").find((n) => n.toLowerCase() === full.toLowerCase());
  if (taken) throw new UserError(`There's already a filament profile called "${taken}". Existing profiles aren't changed from here. Use another name or edit it in BambuStudio.`);
  for (const k of ["filament_type", "filament_settings_id", "filament_diameter"]) if (settings && k in settings) throw new UserError(`${k} comes from the profile it's based on. Start from one that matches the filament.`);
  const defaults = Object.fromEntries(Object.entries(DEFS).filter(([, d]) => d.scope === "filament" && d.default !== undefined).map(([k, d]) => [k, d.default]));
  const now = { ...defaults, ...base.values, filament_settings_id: [basedOn] };
  const changes = { ...settings || {}, ...vendor ? { filament_vendor: vendor } : {} };
  for (const k of Object.keys(changes)) if (DEFS[k] && DEFS[k].scope !== "filament") throw new UserError(`${k} is a process setting, not part of a filament profile.`);
  const checked = checkChanges(changes, now);
  for (const k of ["nozzle_temperature_range_low", "nozzle_temperature_range_high"]) if (k in changes && num(changes[k]) > 300) throw new UserError(`${k} is limited to 300 °C here`);
  const own = Object.fromEntries(changedFromSystem(presets, base).map((k) => [k, base.values[k]]));
  const system = presets.resolve("filament", base.system).values;
  const diff = Object.fromEntries(Object.entries({ ...own, ...checked.filament }).filter(([k, v]) => !same(v, system[k] ?? defaults[k])));
  if (!Object.keys(diff).length) throw new UserError(`Nothing differs from "${base.system}", so a new profile isn't needed. Use that one.`);
  const version = appVersion();
  const folder = path.join(dir, "user", path.basename(presets.selection.userFolder || "default"), "filament");
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `${full}.json`);
  const j = { type: "filament", name: full, from: "User", inherits: base.system, version, filament_settings_id: [full], ...diff };
  try {
    fs.writeFileSync(file, JSON.stringify(j, null, 4), { flag: "wx" });
  } catch (e) {
    if (e.code === "EEXIST") throw new UserError(`There's already a file for "${full}". Use another name.`);
    throw e;
  }
  return { name: full, basedOn: base.system, file, changed: Object.fromEntries(Object.entries(diff).map(([k, v]) => [k, { from: system[k] ?? defaults[k] ?? null, to: v }])) };
}

module.exports = { createFilament, profileName };
