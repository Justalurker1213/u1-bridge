"use strict";
/**
 * Tries the model's flat faces and sides on the bed and ranks them.
 */
const { applyTransform, bounds, placeTransform } = require("./mesh");
const { faces, checkOverhangs, stairArea, Bvh, checkLayers } = require("./analyze");

const AXES = [[0, 0, -1], [0, 0, 1], [0, -1, 0], [0, 1, 0], [-1, 0, 0], [1, 0, 0]];
/** Directions worth trying: as it is now (first), the other sides, and the largest flat faces. */

function candidates(tris, max = 26) {
  const f = faces(tris);
  const bins = new Map();
  for (let i = 0; i < f.n; i++) {
    const n = [f.normal[i * 3], f.normal[i * 3 + 1], f.normal[i * 3 + 2]];
    if (!(f.area[i] > 0)) continue;
    const key = n.map((v) => Math.round(v * 40)).join();
    const b = bins.get(key) || { n: [0, 0, 0], area: 0 };
    for (let a = 0; a < 3; a++) b.n[a] += n[a] * f.area[i];
    b.area += f.area[i];
    bins.set(key, b);
  }
  const list = AXES.map((d) => ({ d }));
  const near = (p, q) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2] > 0.9995;
  for (const b of [...bins.values()].sort((p, q) => q.area - p.area).slice(0, 200)) {
    const l = Math.hypot(...b.n);
    if (l < b.area * 0.5) continue;
    const d = b.n.map((v) => v / l);
    const same = list.findIndex((c) => near(c.d, d));
    if (same >= 0) {
      if (same > 0) list[same].d = d;
      continue;
    }
    if (list.length < max) list.push({ d });
  }
  return list.map((c) => c.d);
}
/** Every k-th triangle: enough for a first ranking of big models. */

function decimate(tris, limit) {
  const n = tris.length / 9;
  if (n <= limit) return { tris, k: 1 };
  const step = Math.ceil(n / limit), out = new Float32Array(Math.ceil(n / step) * 9);
  for (let i = 0, o = 0; i < n; i += step, o += 9) out.set(tris.subarray(i * 9, i * 9 + 9), o);
  return { tris: out, k: step };
}
/** Lower is better, in mm² of trouble. */

function score(m) {
  const grip = Math.max(0, 1 - m.bedContact / Math.max(25, 0.08 * m.footprint)) * 0.35 * m.area;
  const slender = Math.max(0, m.height / Math.max(1, Math.min(...m.base)) - 4) * 0.04 * m.area;
  return m.support * 1 + m.supportOnModel * 0.6 + m.supportVolume * 0.02 + m.stairs * 0.25 + grip + slender + 0.02 * m.area * (m.height / m.longest) + m.islands * 5;
}

function orientations(tris, { bed = [270, 270, 270], threshold = 30, layerHeight = 0.2, top = 4 } = {}) {
  const quick = decimate(tris, 15e4);
  const first = candidates(tris).map((d, i) => {
    const t = placeTransform(tris, d, 0);
    const placed = applyTransform(quick.tris, t);
    const f = faces(placed);
    for (let k = 0; k < f.n; k++) f.area[k] *= quick.k;
    const o = checkOverhangs(placed, f, null, threshold);
    const b = bounds(applyTransform(tris, t));
    let area = 0;
    for (const a of f.area) area += a;
    const m = { faceDown: d, current: i === 0, size: b.size, height: b.size[2], longest: Math.max(...b.size), footprint: b.size[0] * b.size[1], base: [b.size[0], b.size[1]], area, support: o.area, supportOnModel: 0, supportVolume: 0, stairs: stairArea(f), bedContact: o.bed, islands: 0 };
    const [w, h] = [b.size[0], b.size[1]];
    m.fits = b.size[2] <= bed[2] && (w <= bed[0] && h <= bed[1] || h <= bed[0] && w <= bed[1]);
    m.score = score(m);
    return m;
  });
  const current = first[0];
  first.sort((a, b) => b.fits - a.fits || a.score - b.score);
  const pool = first.slice(0, 7);
  if (!pool.includes(current)) pool.push(current);
  for (const m of pool) {
    const placed = applyTransform(tris, placeTransform(tris, m.faceDown, 0));
    const f = faces(placed);
    const o = checkOverhangs(placed, f, m.support > 0 ? new Bvh(placed) : null, threshold);
    const l = checkLayers(placed, layerHeight, 150);
    m.support = o.area;
    m.supportOnModel = o.onModel;
    m.supportVolume = o.supportVolume;
    m.bedContact = l.firstLayerArea;
    m.base = l.base;
    m.islands = l.islands.length;
    m.score = score(m);
  }
  pool.sort((a, b) => b.fits - a.fits || a.score - b.score);
  const uniq = [];
  const close = (a, b) => Math.abs(a - b) <= 0.02 * Math.max(1, Math.abs(a), Math.abs(b));
  for (const m of pool) {
    const twin = uniq.findIndex((u) => close(u.height, m.height) && close(u.support, m.support) && close(u.stairs, m.stairs) && Math.abs(u.bedContact - m.bedContact) <= 0.2 * u.bedContact);
    if (twin < 0) uniq.push(m);
    else if (m.current) uniq[twin] = m;
  }
  const out = uniq.slice(0, top);
  if (!out.includes(current)) out.push(uniq.find((m) => m.current) || current);
  return out;
}

module.exports = { orientations, candidates };
