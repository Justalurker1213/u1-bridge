"use strict";
/**
 * Reads what is on BambuStudio's plate right now, without saving first.
 *
 * BambuStudio autosaves the open project ("Auto-Backup", every 10 seconds while
 * something changed) so it can restore it after a crash: Model::get_backup_path()
 *   <temp>/bamboo_model/<day>/<time>#<pid>#<id>/
 *     lock.txt                  process id of the BambuStudio that has it open
 *     origin.txt                the file it was opened from, if any
 *     .3mf                      placement, settings and names, but no shapes
 *     3D/Objects/object_N.model the shapes, each one a small ZIP of its own
 * The folder is deleted when the project or BambuStudio is closed. Everything
 * here only reads it.
 */
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { zipSync, strFromU8 } = require("fflate");
const { UserError, readZip, attrs, unxml } = require("./mesh");
const { configDir } = require("./studio");

/** BambuStudio uses <settings>/tmp instead when the temp drive is nearly full. */
function backupRoots() {
  const cfg = configDir();
  return [os.tmpdir(), cfg && path.join(cfg, "tmp")].filter(Boolean).map((d) => path.join(d, "bamboo_model"));
}

function isRunning(pid) {
  if (!(pid > 0)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

const list = (d) => {
  try { return fs.readdirSync(d); } catch (_) { return []; }
};

/** The autosave that changed last among the open BambuStudio windows: { dir, savedAt, stamp } or null. */
function findPlate(roots = backupRoots()) {
  let best = null;
  for (const root of roots) for (const day of list(root)) for (const name of list(path.join(root, day))) {
    const dir = path.join(root, day, name);
    try {
      const s = fs.statSync(path.join(dir, ".3mf"));
      if (best && best.savedAt >= s.mtimeMs) continue;
      if (!isRunning(parseInt(fs.readFileSync(path.join(dir, "lock.txt"), "utf8"), 10))) continue;
      const stamp = crypto.createHash("sha1").update(`${dir}|${s.mtimeMs}|${s.size}`).digest("hex").slice(0, 16);
      best = { dir, savedAt: s.mtimeMs, stamp };
    } catch (_) {} // still being created, or just closed
  }
  return best;
}

let cached = null;

/** Names and presets on the plate, without reading any shapes. */
function describePlate(plate) {
  if (cached && cached.stamp === plate.stamp) return cached.info;
  const zip = readZip(path.join(plate.dir, ".3mf"), (n) => /^(3D\/3dmodel\.model|Metadata\/(project|model)_settings\.config)$/i.test(n));
  const text = (n) => (zip[n] ? strFromU8(zip[n]) : "");
  const settings = text("Metadata/model_settings.config");
  const names = new Map();
  for (const [, id, body] of settings.matchAll(/<object id="(\d+)"[^>]*>([\s\S]*?)<\/object>/g)) {
    const m = /<metadata key="name" value="([^"]*)"/.exec(body);
    names.set(id, m ? unxml(m[1]) : "");
  }
  const plateOf = new Map();
  let plates = 0;
  for (const [, body] of settings.matchAll(/<plate>([\s\S]*?)<\/plate>/g)) {
    plates++;
    for (const [, inst] of body.matchAll(/<model_instance>([\s\S]*?)<\/model_instance>/g)) {
      const v = (k) => (new RegExp(`key="${k}" value="(\\d+)"`).exec(inst) || [])[1];
      plateOf.set(`${v("object_id")}/${v("instance_id")}`, plates);
    }
  }
  const model = text("3D/3dmodel.model");
  const copies = new Map();
  const objects = (model.slice(model.lastIndexOf("<build")).match(/<item\b[^>]*>/g) || []).map((tag, i) => {
    const id = attrs(tag).objectid;
    const copy = copies.get(id) || 0;
    copies.set(id, copy + 1);
    return { index: i + 1, name: (names.get(id) || `Object ${i + 1}`) + (copy ? ` (copy ${copy + 1})` : ""), plate: plateOf.get(`${id}/${copy}`) || 0 };
  });
  let cfg = {};
  try { cfg = JSON.parse(text("Metadata/project_settings.config")); } catch (_) {}
  let origin = "";
  try { origin = fs.readFileSync(path.join(plate.dir, "origin.txt"), "utf8").trim(); } catch (_) {}
  const info = {
    title: origin ? path.basename(origin.replace(/\\/g, "/")).replace(/\.3mf$/i, "") : "",
    plates: Math.max(1, plates),
    objects,
    printer: cfg.printer_settings_id || "",
    process: cfg.print_settings_id || "",
    filaments: [].concat(cfg.filament_settings_id || []),
  };
  cached = { stamp: plate.stamp, info };
  return info;
}

/** Put the autosave's pieces together into a normal project file. */
function savePlate(plate, dst) {
  const zip = readZip(path.join(plate.dir, ".3mf"), (n) => !/\.gcode$/i.test(n));
  const rels = zip["3D/_rels/3dmodel.model.rels"] ? strFromU8(zip["3D/_rels/3dmodel.model.rels"]) : "";
  for (const [, target] of rels.matchAll(/Target="\/(3D\/Objects\/[^"/\\]+\.model)"/g)) {
    if (zip[target]) continue;
    const file = path.join(plate.dir, target);
    if (!fs.existsSync(file)) throw new UserError("BambuStudio is still saving the plate. Wait a few seconds and try again.");
    Object.assign(zip, readZip(file, (n) => n === target));
  }
  fs.writeFileSync(dst, zipSync(zip, { level: 1 }));
}

module.exports = { findPlate, describePlate, savePlate, backupRoots };
