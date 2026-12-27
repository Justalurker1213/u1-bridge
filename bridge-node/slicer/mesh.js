"use strict";
/**
 * Read a 3MF (BambuStudio project) into plain triangles, and the matrix maths
 * for turning a model. Triangles are flat Float32Arrays, 9 numbers each, in mm.
 * Transforms are 3MF style: 12 numbers, row vectors, translation last.
 */
const fs = require("fs");
const path = require("path");
const { unzipSync, strFromU8 } = require("fflate");

const MAX_FILE = 500 * 1024 * 1024;
const MAX_UNZIPPED = 1500 * 1024 * 1024;
const MAX_TRIS = 5e6;
const IDENTITY = [1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0];

/** A problem to show to the person as it is; anything else is a bug. */
class UserError extends Error {}

function readFileChecked(file) {
  const size = fs.statSync(file).size;
  if (size > MAX_FILE) throw new UserError(`${path.basename(file)} is ${(size / 1e6).toFixed(0)} MB; the limit is 500 MB`);
  return fs.readFileSync(file);
}

function readZip(file, filter = () => true) {
  let total = 0;
  try {
    return unzipSync(new Uint8Array(readFileChecked(file)), {
      filter: (f) => {
        if (!filter(f.name)) return false;
        total += f.originalSize;
        if (total > MAX_UNZIPPED) throw new UserError("This 3MF unpacks to more than 1.5 GB; not opening it");
        return true;
      }
    });
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`${path.basename(file)} isn't a readable 3MF file (${e.message})`);
  }
}

function checkCount(n) {
  if (n > MAX_TRIS) throw new UserError(`The model has ${n.toLocaleString("en-US")} triangles; the limit is 5 million. Simplify it in BambuStudio first (right-click > Simplify Model).`);
  if (!n) throw new UserError("No triangles found in the file");
}

function attrs(tag) {
  const a = {};
  const re = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  for (let m; (m = re.exec(tag)); ) a[m[1]] = m[2] !== undefined ? m[2] : m[3];
  return a;
}
const unxml = (s) => String(s || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function parseTransform(s) {
  if (!s) return IDENTITY.slice();
  const t = s.trim().split(/\s+/).map(Number);
  if (t.length !== 12 || t.some((x) => !Number.isFinite(x))) throw new UserError("The 3MF has a damaged placement matrix");
  return t;
}

function mulTransform(a, b) {
  const r = new Array(12);
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 3; j++) {
      r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j] + (i === 3 ? b[9 + j] : 0);
    }
  }
  return r;
}

function signedVolume(t) {
  let v = 0;
  for (let o = 0; o < t.length; o += 9) v += t[o] * (t[o + 4] * t[o + 8] - t[o + 5] * t[o + 7]) - t[o + 1] * (t[o + 3] * t[o + 8] - t[o + 5] * t[o + 6]) + t[o + 2] * (t[o + 3] * t[o + 7] - t[o + 4] * t[o + 6]);
  return v / 6;
}

function flipFaces(t) {
  for (let o = 0; o < t.length; o += 9) for (let a = 3; a < 6; a++) {
    const w = t[o + a];
    t[o + a] = t[o + a + 3];
    t[o + a + 3] = w;
  }
}

/** Models exported inside out would be analysed upside down (every top is a bottom). */
function fixInsideOut(it) {
  if (it.tris.length && signedVolume(it.tris) < 0) {
    flipFaces(it.tris);
    it.insideOut = true;
  }
  return it;
}

function applyTransform(tris, t) {
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i += 3) {
    const x = tris[i], y = tris[i + 1], z = tris[i + 2];
    out[i] = x * t[0] + y * t[3] + z * t[6] + t[9];
    out[i + 1] = x * t[1] + y * t[4] + z * t[7] + t[10];
    out[i + 2] = x * t[2] + y * t[5] + z * t[8] + t[11];
  }
  if (t[0] * (t[4] * t[8] - t[5] * t[7]) - t[1] * (t[3] * t[8] - t[5] * t[6]) + t[2] * (t[3] * t[7] - t[4] * t[6]) < 0) flipFaces(out);
  return out;
}
const UNIT_MM = { micron: 1e-3, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1e3 };

function parseModelXml(xml) {
  const head = /<model\b[^>]*>/.exec(xml);
  const scale = UNIT_MM[head && attrs(head[0]).unit || "millimeter"] || 1;
  const objects = new Map();
  const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  for (let m; (m = objRe.exec(xml)); ) {
    const a = attrs(m[1]);
    const o = { id: a.id, name: unxml(a.name), mesh: null, components: [], painted: false };
    if (m[2].includes("<mesh")) {
      const verts = [];
      const vRe = /<vertex\b([^>]*?)\/?>/g;
      const simple = /x="([^"]+)"\s+y="([^"]+)"\s+z="([^"]+)"/;
      for (let v; (v = vRe.exec(m[2])); ) {
        const s = simple.exec(v[1]);
        if (s) verts.push(+s[1], +s[2], +s[3]);
        else {
          const b = attrs(v[1]);
          verts.push(+b.x, +b.y, +b.z);
        }
      }
      const idx = [];
      const tRe = /<triangle\b([^>]*?)\/?>/g;
      const simpleT = /v1="(\d+)"\s+v2="(\d+)"\s+v3="(\d+)"/;
      for (let t; (t = tRe.exec(m[2])); ) {
        const s = simpleT.exec(t[1]);
        if (s) idx.push(+s[1], +s[2], +s[3]);
        else {
          const b = attrs(t[1]);
          idx.push(+b.v1, +b.v2, +b.v3);
        }
      }
      checkCount(Math.max(1, idx.length / 3));
      const tris = new Float32Array(idx.length * 3);
      for (let i = 0; i < idx.length; i++) {
        for (let j = 0; j < 3; j++) tris[i * 3 + j] = verts[idx[i] * 3 + j] * scale;
      }
      o.mesh = tris;
      o.paintedSupports = /paint_supports=/.test(m[2]);
      o.paintedColors = /paint_color=/.test(m[2]);
      o.maxPaint = maxPaint(m[2]);
    }
    const cRe = /<component\b([^>]*?)\/?>/g;
    for (let c; (c = cRe.exec(m[2])); ) {
      const b = attrs(c[1]);
      const t = parseTransform(b.transform);
      for (const k of [9, 10, 11]) t[k] *= scale;
      o.components.push({ id: b.objectid, path: b["p:path"] || "", t });
    }
    objects.set(o.id, o);
  }
  const items = [];
  const itRe = /<item\b([^>]*?)\/?>/g;
  for (let m; (m = itRe.exec(xml)); ) {
    const a = attrs(m[1]);
    const t = parseTransform(a.transform);
    for (const k of [9, 10, 11]) t[k] *= scale;
    items.push({ objectId: a.objectid, t, printable: a.printable !== "0" });
  }
  return { objects, items, scale };
}

/** Highest filament number used in painted colours (BambuStudio's nested triangle code, read from the end). */
function maxPaint(xml) {
  let max = 1;
  for (const v of new Set([...xml.matchAll(/paint_color="([0-9A-Fa-f]*)"/g)].map((m) => m[1]))) {
    let at = v.length - 1;
    const digit = () => at >= 0 ? parseInt(v[at--], 16) : 0;
    const node = (depth) => {
      const c = digit(), split = c & 3;
      if (split && depth < 32) {
        for (let i = 0; i <= split; i++) node(depth + 1);
        return;
      }
      let f = c >> 2;
      if (f === 3) {
        let d;
        do {
          d = digit();
          f += d;
        } while (d === 15 && at >= 0);
      }
      if (f > max) max = f;
    };
    node(0);
  }
  return max;
}

function parseModelSettings(xml) {
  const out = new Map();
  const oRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/g;
  for (let m; (m = oRe.exec(xml)); ) {
    const o = { name: "", settings: {}, roles: new Map(), maxFilament: 1 };
    for (const t of m[2].match(/<metadata\b[^>]*key="extruder"[^>]*>/g) || []) o.maxFilament = Math.max(o.maxFilament, +attrs(t).value || 1);
    const own = m[2].replace(/<part\b[\s\S]*?<\/part>/g, "");
    for (const t of own.match(/<metadata\b[^>]*>/g) || []) {
      const a = attrs(t);
      if (a.key === "name") o.name = unxml(a.value);
      else if (a.key && a.key !== "extruder") o.settings[a.key] = unxml(a.value);
    }
    for (const t of m[2].match(/<part\b[^>]*>/g) || []) {
      const a = attrs(t);
      o.roles.set(a.id, a.subtype || "normal_part");
    }
    out.set(attrs(m[1]).id, o);
  }
  return out;
}

function load3mf(file) {
  const zip = readZip(file, (n) => /\.model$/i.test(n) || /^Metadata\/(project_settings|model_settings)\.config$/i.test(n));
  const models = new Map();
  for (const [name, data] of Object.entries(zip)) {
    if (/\.model$/i.test(name)) models.set(`/${name}`.toLowerCase(), parseModelXml(strFromU8(data)));
  }
  const rootKey = models.has("/3d/3dmodel.model") ? "/3d/3dmodel.model" : [...models.keys()][0];
  const root = models.get(rootKey);
  if (!root) throw new UserError("This 3MF has no model in it");
  const find = (n) => Object.entries(zip).find(([k]) => k.toLowerCase() === n);
  const ms = find("metadata/model_settings.config");
  const settings = ms ? parseModelSettings(strFromU8(ms[1])) : new Map();
  const ps = find("metadata/project_settings.config");
  let project = null;
  if (ps) {
    try {
      project = JSON.parse(strFromU8(ps[1]));
    } catch (_) {}
  }
  function collect(key, id, t, depth, roles, acc) {
    if (depth > 8) throw new UserError("The 3MF nests parts too deeply");
    const o = models.get(key) && models.get(key).objects.get(id);
    if (!o) throw new UserError("The 3MF refers to a part that isn't in the file");
    if (roles && roles.has(id) && roles.get(id) !== "normal_part") return acc;
    if (o.mesh) {
      acc.meshes.push(applyTransform(o.mesh, t));
      acc.paintedSupports = acc.paintedSupports || o.paintedSupports;
      acc.paintedColors = acc.paintedColors || o.paintedColors;
      acc.maxPaint = Math.max(acc.maxPaint || 1, o.maxPaint);
      if (!acc.name) acc.name = o.name;
    }
    for (const c of o.components) collect((c.path || key).toLowerCase(), c.id, mulTransform(c.t, t), depth + 1, depth === 0 ? roles : null, acc);
    return acc;
  }
  const items = root.items.map((it, i) => {
    const s = settings.get(it.objectId);
    const acc = collect(rootKey, it.objectId, it.t, 0, s && s.roles, { meshes: [], name: "" });
    const obj = root.objects.get(it.objectId);
    return {
      index: i + 1,
      name: s && s.name || obj && obj.name || acc.name || `Object ${i + 1}`,
      tris: concat(acc.meshes),
      parts: acc.meshes.length,
      printable: it.printable,
      objectSettings: s && s.settings || {},
      paintedSupports: !!acc.paintedSupports,
      paintedColors: !!acc.paintedColors,
      maxFilament: Math.max(s && s.maxFilament || 1, acc.maxPaint || 1)
    };
  });
  const isStudio = !!(project && project.printer_settings_id);
  if (!items.some((it) => it.tris.length)) {
    throw new UserError("This 3MF has no models in it. If it's a sliced .gcode.3mf, use the project or STL it was sliced from.");
  }
  const plates = ms ? (strFromU8(ms[1]).match(/<plate>/g) || []).length : 1;
  return { kind: isStudio ? "project" : "3mf", file, plates, itemCount: root.items.length, items: items.filter((it) => it.tris.length).map(fixInsideOut), project: isStudio ? project : null };
}

function concat(list) {
  if (list.length === 1) return list[0];
  const out = new Float32Array(list.reduce((n, a) => n + a.length, 0));
  let o = 0;
  for (const a of list) {
    out.set(a, o);
    o += a.length;
  }
  return out;
}

function bounds(tris) {
  const b = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (let i = 0; i < tris.length; i++) {
    const a = i % 3;
    if (tris[i] < b.min[a]) b.min[a] = tris[i];
    if (tris[i] > b.max[a]) b.max[a] = tris[i];
  }
  b.size = b.max.map((m, i) => m - b.min[i]);
  return b;
}

/** Rotation that points direction `d` of the model at the bed, then spins it around the vertical axis. */
function faceDownMatrix(d, spinDeg = 0) {
  const len = Math.hypot(...d);
  if (!(len > 0) || !d.every(Number.isFinite)) throw new UserError("face_down needs a direction, e.g. [0, 0, -1]");
  const [x, y, z] = d.map((v) => v / len);
  let r;
  const c = -z;
  if (c < -0.999999) r = [1, 0, 0, 0, -1, 0, 0, 0, -1];
  else {
    const vx = -y, vy = x, k = 1 / (1 + c);
    r = [1 - k * vy * vy, k * vx * vy, vy, k * vx * vy, 1 - k * vx * vx, -vx, -vy, vx, 1 - k * (vx * vx + vy * vy)];
  }
  const a = spinDeg * Math.PI / 180, ca = Math.cos(a), sa = Math.sin(a);
  const s = [ca, -sa, 0, sa, ca, 0, 0, 0, 1];
  const m = new Array(9);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i * 3 + j] = s[i * 3] * r[j] + s[i * 3 + 1] * r[3 + j] + s[i * 3 + 2] * r[6 + j];
  const t = [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]].map((v) => Math.abs(v) < 1e-12 ? 0 : v);
  return [...t, 0, 0, 0];
}

/** Turn a model, keep its centre where it was and put it on the bed. */
function placeTransform(tris, faceDown, spin) {
  const b0 = bounds(tris);
  const r = faceDown || spin ? faceDownMatrix(faceDown || [0, 0, -1], spin) : IDENTITY.slice();
  const b1 = bounds(applyTransform(tris, r));
  for (const a of [0, 1]) r[9 + a] = (b0.min[a] + b0.max[a]) / 2 - (b1.min[a] + b1.max[a]) / 2;
  r[11] = -b1.min[2];
  return r;
}

module.exports = { UserError, load3mf, readZip, bounds, concat, applyTransform, mulTransform, parseTransform, faceDownMatrix, placeTransform, attrs, unxml, IDENTITY };
