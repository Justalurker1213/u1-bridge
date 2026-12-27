"use strict";
/**
 * Runs one Assistant job (lib/assistant.js) in a worker thread, so checking a
 * big model never holds up a print or the Device tab. Bundled next to server.js
 * for releases (build.js).
 *
 * In:  workerData { kind, args, snapshot, outputDir }, message "cancel"
 * Out: { step }, { row }, { detail } for the log, then { result, pictures } or { error }
 */
const fs = require("fs");
const path = require("path");
const { parentPort, workerData } = require("worker_threads");
const { UserError, load3mf, applyTransform, placeTransform } = require("./slicer/mesh");
const { analyze, faces, checkOverhangs } = require("./slicer/analyze");
const { orientations } = require("./slicer/orient");
const { renderSheet, renderRow } = require("./slicer/render");
const { findings, suggestions, lineWidth } = require("./slicer/advice");
const { DEFS, num } = require("./slicer/settings");
const { buildProject } = require("./slicer/project");
const { withTemp, sliceProject, stopStudio, isStopped, openInStudio } = require("./slicer/studio");

const r1 = (v) => Math.round(v * 10) / 10;
const step = (text) => parentPort.postMessage({ step: text });

function loadObject(file, index) {
  const model = load3mf(file);
  if (!model.project) throw new UserError("BambuStudio's autosave has no printer settings in it. Select a printer in BambuStudio and try again.");
  const it = model.items.find((i) => i.index === index);
  if (!it) throw new UserError("That object isn't on the plate any more. Check the model again.");
  return { it, cfg: { ...model.project, ...it.objectSettings } };
}

const analysisOptions = (cfg) => ({ layerHeight: num(cfg.layer_height) || 0.2, lineWidth: lineWidth(cfg) || 0.42, threshold: num(cfg.support_threshold_angle) || 30 });

/** A setting value as BambuStudio shows it. */
function pretty(key, value) {
  const def = DEFS[key] || {};
  if (value === null || value === undefined) return "";
  if (/^Bool/.test(def.type || "")) return String(value) === "1" ? "on" : "off";
  return def.unit && !String(value).endsWith("%") ? `${value} ${def.unit}` : String(value);
}

function check({ object, faceDown, goal }) {
  step("Checking the model");
  const { it, cfg } = loadObject(workerData.snapshot, object);
  const placed = applyTransform(it.tris, placeTransform(it.tris, faceDown, 0));
  const a = analyze(placed, analysisOptions(cfg));
  step("Drawing the pictures");
  return {
    result: {
      name: it.name,
      size: a.size.map(r1),
      findings: findings(a, cfg, it.insideOut),
      suggestions: suggestions(a, cfg, goal).map((s) => ({ key: s.key, value: s.value, label: (DEFS[s.key] || {}).label || s.key, from: pretty(s.key, s.now), to: pretty(s.key, s.value), why: s.why })),
      needsSupport: a.layers.islands.length > 0 || a.overhang.area > 25,
    },
    pictures: [renderSheet(placed, a.faces, { support: a.overhang.need, thin: a.thin.flagged }, 420)],
  };
}

function orient({ object }) {
  step("Trying the model on every side");
  const { it, cfg } = loadObject(workerData.snapshot, object);
  const o = analysisOptions(cfg);
  const area = (cfg.printable_area || []).map((p) => p.split("x").map(Number));
  const span = (k) => Math.max(...area.map((p) => p[k])) - Math.min(...area.map((p) => p[k]));
  const bed = area.length ? [span(0), span(1), num(cfg.printable_height) || 250] : undefined;
  const list = orientations(it.tris, { bed, threshold: o.threshold, layerHeight: o.layerHeight, top: 4 });
  step("Drawing the pictures");
  const pictures = list.map((m) => {
    const tris = applyTransform(it.tris, placeTransform(it.tris, m.faceDown, 0));
    const f = faces(tris);
    return renderRow([{ tris, f, support: checkOverhangs(tris, f, null, o.threshold).need }], 320);
  });
  return {
    result: {
      name: it.name,
      orientations: list.map((m) => ({
        faceDown: m.current ? null : m.faceDown.map((v) => +v.toFixed(5) || 0),
        current: m.current,
        fits: m.fits,
        size: m.size.map(r1),
        overhang: r1(m.support),
        contact: r1(m.bedContact),
        slopes: r1(m.stairs),
        midAir: m.islands,
        needsSupport: m.islands > 0 || m.support > 25,
      })),
    },
    pictures,
  };
}

async function compare({ object, plate, variants }) {
  const rows = [];
  for (const [i, v] of variants.entries()) {
    step(`Slicing ${i + 1} of ${variants.length}: ${v.label}`);
    const row = await withTemp(async (dir) => {
      try {
        const file = path.join(dir, "variant.3mf");
        const notes = buildProject(workerData.snapshot, file, { object, faceDown: v.faceDown, settings: v.settings });
        const s = await sliceProject(file, dir, plate);
        return { label: v.label, seconds: Math.round(s.seconds), grams: r1(s.grams), supportGrams: r1(s.supportGrams), layers: s.layers, changes: s.changes, notes: [...notes, ...s.warnings] };
      } catch (e) {
        if (!(e instanceof UserError) || isStopped()) throw e;
        if (e.detail) parentPort.postMessage({ detail: e.detail });
        return { label: v.label, failed: e.message };
      }
    });
    rows.push(row);
    parentPort.postMessage({ row });
  }
  return { result: { rows } };
}

async function project({ object, faceDown, settings, title }) {
  step("Saving the project");
  const { outputDir } = workerData;
  fs.mkdirSync(outputDir, { recursive: true });
  const base = String(title || "Project").replace(/\.(stl|obj|3mf|step|stp)$/i, "").replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/^[. ]+|[. ]+$/g, "").slice(0, 80) || "Project";
  let file;
  for (let i = 1; !file || fs.existsSync(file); i++) file = path.join(outputDir, `${base} - Assistant${i > 1 ? ` (${i})` : ""}.3mf`);
  const notes = buildProject(workerData.snapshot, file, { object, faceDown, settings });
  step("Opening BambuStudio");
  await openInStudio(file);
  return { result: { file, notes } };
}

parentPort.on("message", (m) => { if (m === "cancel") stopStudio(); });

(async () => {
  try {
    const { result, pictures = [] } = await { check, orient, compare, project }[workerData.kind](workerData.args);
    parentPort.postMessage({ result, pictures });
  } catch (e) {
    parentPort.postMessage({ error: e instanceof UserError ? e.message : `Something went wrong: ${e.message}`, bug: e instanceof UserError ? "" : e.stack });
  }
  parentPort.close();
})();
