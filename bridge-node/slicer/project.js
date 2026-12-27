"use strict";
/**
 * Writes changed copies of a BambuStudio project. The original is never touched.
 */
const fs = require("fs");
const { zipSync, strFromU8, strToU8 } = require("fflate");
const { UserError, load3mf, readZip, mulTransform, parseTransform, placeTransform, applyTransform, bounds, attrs } = require("./mesh");
const { checkChanges } = require("./settings");

const fmt = (t) => t.map((v) => +v.toFixed(9)).join(" ");
const SETTINGS = "Metadata/project_settings.config";

/** Apply extra transforms to <build> items (numbered from 1). */
function moveItems(xml, moves) {
  const at = xml.lastIndexOf("<build");
  let i = 0;
  return xml.slice(0, at) + xml.slice(at).replace(/<item\b[^>]*>/g, (tag) => {
    const move = moves.get(++i);
    if (!move) return tag;
    const t = fmt(mulTransform(parseTransform(attrs(tag).transform), move));
    return /\btransform="/.test(tag) ? tag.replace(/\btransform="[^"]*"/, `transform="${t}"`) : tag.replace(/<item\b/, `<item transform="${t}"`);
  });
}

function rootModel(zip) {
  return Object.keys(zip).find((n) => n.toLowerCase() === "3d/3dmodel.model") || Object.keys(zip).find((n) => /\.model$/i.test(n));
}

function modelScale(xml) {
  const m = /<model\b[^>]*>/.exec(xml);
  return { micron: 1e-3, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1e3 }[m && attrs(m[0]).unit] || 1;
}
const splitDiff = (s) => String(s || "").split(";").filter(Boolean);

/** Change settings and mark them as changed from the preset, so BambuStudio highlights them. */
function applyChanges(cfg, changes) {
  const checked = checkChanges(changes, cfg);
  Object.assign(cfg, checked.process, checked.filament);
  const n = [].concat(cfg.filament_settings_id || []).length;
  const diff = Array.from({ length: n + 2 }, (_, i) => new Set(splitDiff((cfg.different_settings_to_system || [])[i])));
  for (const k of Object.keys(checked.process)) diff[0].add(k);
  for (const k of Object.keys(checked.filament)) for (let i = 1; i <= n; i++) diff[i].add(k);
  cfg.different_settings_to_system = diff.map((s) => [...s].sort().join(";"));
  return checked;
}

/** Copy a project, moving build items and editing its settings. Sliced results in it are dropped. */
function patch3mf(src, dst, { moves = new Map(), edit = null } = {}) {
  const zip = readZip(src);
  const root = rootModel(zip);
  if (moves.size) {
    const xml = strFromU8(zip[root]);
    const k = modelScale(xml);
    const scaled = new Map([...moves].map(([i, t]) => [i, [...t.slice(0, 9), t[9] / k, t[10] / k, t[11] / k]]));
    zip[root] = strToU8(moveItems(xml, scaled));
  }
  if (edit) {
    const cfg = JSON.parse(strFromU8(zip[SETTINGS]));
    edit(cfg);
    zip[SETTINGS] = strToU8(JSON.stringify(cfg, null, 4));
  }
  for (const n of Object.keys(zip)) if (/^Metadata\/(plate_\d+\.gcode(\.md5)?|_rels\/model_settings\.config\.rels|slice_info\.config|filament_sequence\.json)$/i.test(n)) delete zip[n];
  const ms = "Metadata/model_settings.config";
  if (zip[ms]) zip[ms] = strToU8(strFromU8(zip[ms]).replace(/(<metadata key="gcode_file" value=")[^"]*"/g, '$1"'));
  fs.writeFileSync(dst, zipSync(zip, { level: 6 }));
}

const GAP = 5; // mm between a moved model and its neighbours

/**
 * How far to move a turned model so it stands clear of its neighbours and stays
 * on its plate: [0, 0] when it already does, null when there is no room.
 */
function clearOf(box, others, cfg) {
  const area = (cfg.printable_area || []).map((p) => p.split("x").map(Number));
  if (area.length < 3) return [0, 0];
  const plate = [0, 1].map((k) => {
    const lo = Math.min(...area.map((p) => p[k])), hi = Math.max(...area.map((p) => p[k]));
    // BambuStudio lays plates out side by side, a fifth of a plate apart
    const at = Math.floor(((box.min[k] + box.max[k]) / 2 - lo) / ((hi - lo) * 1.2)) * (hi - lo) * 1.2;
    return [at + lo, at + hi];
  });
  const hits = (x, y, gap) => others.some((o) => box.min[0] + x < o.max[0] + gap && box.max[0] + x > o.min[0] - gap && box.min[1] + y < o.max[1] + gap && box.max[1] + y > o.min[1] - gap);
  if (!hits(0, 0, 0)) return [0, 0];
  const range = [0, 1].map((k) => {
    const steps = [];
    for (let d = Math.ceil(plate[k][0] + GAP - box.min[k]); d <= plate[k][1] - GAP - box.max[k]; d += 2) steps.push(d);
    return steps;
  });
  let best = null;
  for (const x of range[0]) for (const y of range[1]) {
    if ((!best || Math.hypot(x, y) < Math.hypot(...best)) && !hits(x, y, GAP)) best = [x, y];
  }
  return best;
}

/**
 * Write a copy of `src` to `dst` with one object turned and settings changed.
 * opts: { object (number in the file), faceDown, settings }. Returns notes for the person.
 */
function buildProject(src, dst, { object, faceDown, settings = {} }) {
  const model = load3mf(src);
  if (!model.project) throw new UserError("BambuStudio's autosave has no printer settings in it. Select a printer in BambuStudio and try again.");
  const it = model.items.find((i) => i.index === object);
  if (!it) throw new UserError("That object isn't on the plate any more. Check the model again.");
  const moves = new Map();
  const notes = [];
  if (faceDown) {
    const move = placeTransform(it.tris, faceDown, 0);
    const others = model.items.filter((i) => i !== it).map((i) => bounds(i.tris));
    const shift = clearOf(bounds(applyTransform(it.tris, move)), others, model.project);
    if (shift) {
      move[9] += shift[0];
      move[10] += shift[1];
    }
    moves.set(it.index, move);
    if (it.paintedSupports) notes.push(`"${it.name}" has painted supports. They turn with the model, so check they still make sense.`);
    if (!shift) notes.push("There is no free room for the turned model on this plate, so it may overlap its neighbours.");
    else if (shift[0] || shift[1]) notes.push("The turned model was moved to a free spot on the plate.");
  }
  patch3mf(src, dst, { moves, edit: (cfg) => applyChanges(cfg, settings) });
  for (const i of model.items) {
    const hidden = Object.keys(settings).filter((k) => k in i.objectSettings);
    if (hidden.length) notes.push(`"${i.name}" has its own ${hidden.join(", ")}, which wins over the project-wide change.`);
  }
  return notes;
}

module.exports = { buildProject, patch3mf, applyChanges };
