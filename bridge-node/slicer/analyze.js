"use strict";
/**
 * Finds printing problems in a mesh: holes and bad edges, overhangs, thin walls,
 * layers that start in mid-air, and how much touches the bed.
 */
const { bounds } = require("./mesh");

const EPS_BED = 0.101;

/** Give corners that share a position (0.1 µm) the same number. */
function weld(tris) {
  const n = tris.length / 3;
  const ids = new Uint32Array(n);
  let cap = 1;
  while (cap < n * 2) cap *= 2;
  const table = new Int32Array(cap).fill(-1);
  const rep = [];
  const q = (v) => Math.round(v * 1e4);
  for (let i = 0; i < n; i++) {
    const x = q(tris[i * 3]), y = q(tris[i * 3 + 1]), z = q(tris[i * 3 + 2]);
    let h = (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0;
    h = (h ^ h >>> 15) & cap - 1;
    for (; ; ) {
      const r = table[h];
      if (r < 0) {
        table[h] = rep.length;
        ids[i] = rep.length;
        rep.push(i);
        break;
      }
      const k = rep[r];
      if (q(tris[k * 3]) === x && q(tris[k * 3 + 1]) === y && q(tris[k * 3 + 2]) === z) {
        ids[i] = r;
        break;
      }
      h = h + 1 & cap - 1;
    }
  }
  return { ids, count: rep.length };
}

function faces(tris) {
  const n = tris.length / 9;
  const f = { n, normal: new Float32Array(n * 3), area: new Float32Array(n), zmin: new Float32Array(n), zmax: new Float32Array(n) };
  for (let i = 0; i < n; i++) {
    const o = i * 9;
    const ux = tris[o + 3] - tris[o], uy = tris[o + 4] - tris[o + 1], uz = tris[o + 5] - tris[o + 2];
    const vx = tris[o + 6] - tris[o], vy = tris[o + 7] - tris[o + 1], vz = tris[o + 8] - tris[o + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    const l = Math.hypot(x, y, z);
    f.area[i] = l / 2;
    if (l > 0) {
      f.normal[i * 3] = x / l;
      f.normal[i * 3 + 1] = y / l;
      f.normal[i * 3 + 2] = z / l;
    }
    f.zmin[i] = Math.min(tris[o + 2], tris[o + 5], tris[o + 8]);
    f.zmax[i] = Math.max(tris[o + 2], tris[o + 5], tris[o + 8]);
  }
  return f;
}

function checkTopology(tris) {
  const { ids, count } = weld(tris);
  const n = ids.length / 3;
  const parent = new Int32Array(count).map((_, i) => i);
  const find = (a) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const edges = new Map();
  let degenerate = 0, open = 0, multi = 0, flipped = 0, volume = 0;
  const used = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const a = ids[i * 3], b = ids[i * 3 + 1], c = ids[i * 3 + 2];
    if (a === b || b === c || a === c) {
      degenerate++;
      continue;
    }
    used[i] = 1;
    parent[find(a)] = find(b);
    parent[find(b)] = find(c);
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const key = p < q ? p * count + q : q * count + p;
      const e = edges.get(key) || 0;
      edges.set(key, e + (p < q ? 1 : 65536));
    }
    const o = i * 9;
    volume += (tris[o] * (tris[o + 4] * tris[o + 8] - tris[o + 5] * tris[o + 7]) - tris[o + 1] * (tris[o + 3] * tris[o + 8] - tris[o + 5] * tris[o + 6]) + tris[o + 2] * (tris[o + 3] * tris[o + 7] - tris[o + 4] * tris[o + 6])) / 6;
  }
  for (const e of edges.values()) {
    const fwd = e & 65535, back = e >> 16;
    if (fwd + back === 1) open++;
    else if (fwd + back > 2) multi++;
    else if (fwd !== back) flipped++;
  }
  const shells = new Set();
  for (let i = 0; i < n; i++) if (used[i]) shells.add(find(ids[i * 3]));
  return { triangles: n, degenerate, openEdges: open, nonManifoldEdges: multi, flippedEdges: flipped, shells: shells.size, volume };
}

/** Box tree for fast ray casts against the mesh. */
class Bvh {
  constructor(tris) {
    this.t = tris;
    const n = tris.length / 9;
    this.idx = new Uint32Array(n).map((_, i) => i);
    this.c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) this.c[i * 3 + a] = (tris[i * 9 + a] + tris[i * 9 + 3 + a] + tris[i * 9 + 6 + a]) / 3;
    this.box = new Float32Array(Math.max(1, 2 * n) * 6);
    this.kids = new Int32Array(Math.max(1, 2 * n) * 2);
    this.nodes = 1;
    const stack = [[0, 0, n]];
    while (stack.length) {
      const [node, s, e] = stack.pop();
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      const cl = [Infinity, Infinity, Infinity], ch = [-Infinity, -Infinity, -Infinity];
      for (let n = s; n < e; n++) {
        const k = this.idx[n];
        for (let a = 0; a < 3; a++) {
          for (let v = 0; v < 3; v++) {
            const p = tris[k * 9 + v * 3 + a];
            if (p < lo[a]) lo[a] = p;
            if (p > hi[a]) hi[a] = p;
          }
          const x = this.c[k * 3 + a];
          if (x < cl[a]) cl[a] = x;
          if (x > ch[a]) ch[a] = x;
        }
      }
      this.box.set([...lo, ...hi], node * 6);
      let ax = 0;
      for (const a of [1, 2]) if (ch[a] - cl[a] > ch[ax] - cl[ax]) ax = a;
      if (e - s <= 4 || ch[ax] - cl[ax] < 1e-9) {
        this.kids[node * 2] = -s - 1;
        this.kids[node * 2 + 1] = e;
        continue;
      }
      const mid = (cl[ax] + ch[ax]) / 2;
      let i = s, j = e - 1;
      while (i <= j) {
        if (this.c[this.idx[i] * 3 + ax] < mid) i++;
        else {
          const w = this.idx[i];
          this.idx[i] = this.idx[j];
          this.idx[j--] = w;
        }
      }
      if (i === s || i === e) i = s + e >> 1;
      const l = this.nodes;
      this.nodes += 2;
      this.kids[node * 2] = l;
      this.kids[node * 2 + 1] = l + 1;
      stack.push([l, s, i], [l + 1, i, e]);
    }
    this.stack = new Int32Array(4096);
  }
  /** Nearest hit past `tmin`; returns { d, tri } or null. */
  cast(ox, oy, oz, dx, dy, dz, tmin = 1e-3, tmax = Infinity) {
    const { t, box, kids, stack, idx } = this;
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    let best = tmax, hit = -1, sp = 0;
    stack[sp++] = 0;
    while (sp) {
      const nd = stack[--sp], b = nd * 6;
      let a0 = (box[b] - ox) * ix, a1 = (box[b + 3] - ox) * ix;
      let lo = Math.min(a0, a1), hi = Math.max(a0, a1);
      if (dx === 0) {
        if (ox < box[b] || ox > box[b + 3]) continue;
        lo = -Infinity;
        hi = Infinity;
      }
      if (dy === 0) {
        if (oy < box[b + 1] || oy > box[b + 4]) continue;
      } else {
        a0 = (box[b + 1] - oy) * iy;
        a1 = (box[b + 4] - oy) * iy;
        lo = Math.max(lo, Math.min(a0, a1));
        hi = Math.min(hi, Math.max(a0, a1));
      }
      if (dz === 0) {
        if (oz < box[b + 2] || oz > box[b + 5]) continue;
      } else {
        a0 = (box[b + 2] - oz) * iz;
        a1 = (box[b + 5] - oz) * iz;
        lo = Math.max(lo, Math.min(a0, a1));
        hi = Math.min(hi, Math.max(a0, a1));
      }
      if (lo > hi + 1e-6 || hi < tmin || lo > best) continue;
      if (kids[nd * 2] >= 0) {
        stack[sp++] = kids[nd * 2];
        stack[sp++] = kids[nd * 2 + 1];
        continue;
      }
      for (let i = -kids[nd * 2] - 1; i < kids[nd * 2 + 1]; i++) {
        const o = idx[i] * 9;
        const e1x = t[o + 3] - t[o], e1y = t[o + 4] - t[o + 1], e1z = t[o + 5] - t[o + 2];
        const e2x = t[o + 6] - t[o], e2y = t[o + 7] - t[o + 1], e2z = t[o + 8] - t[o + 2];
        const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
        const det = e1x * px + e1y * py + e1z * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det;
        const sx = ox - t[o], sy = oy - t[o + 1], sz = oz - t[o + 2];
        const u = (sx * px + sy * py + sz * pz) * inv;
        if (u < -1e-6 || u > 1 + 1e-6) continue;
        const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
        const v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < -1e-6 || u + v > 1 + 1e-6) continue;
        const d = (e2x * qx + e2y * qy + e2z * qz) * inv;
        if (d > tmin && d < best) {
          best = d;
          hit = idx[i];
        }
      }
    }
    return hit < 0 ? null : { d: best, tri: hit };
  }
}

/** About `want` points spread evenly over the surface; each stands for `each` mm². Repeatable. */
function sampleSurface(tris, f, want) {
  let total = 0;
  for (let i = 0; i < f.n; i++) total += f.area[i];
  const step = total / want;
  const out = [];
  let acc = step / 2, seed = 12345;
  const rnd = () => {
    seed = Math.imul(seed, 1103515245) + 12345 & 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < f.n; i++) {
    acc -= f.area[i];
    while (acc < 0) {
      let u = rnd(), v = rnd();
      if (u + v > 1) {
        u = 1 - u;
        v = 1 - v;
      }
      const o = i * 9, w = 1 - u - v;
      out.push({ tri: i, x: tris[o] * w + tris[o + 3] * u + tris[o + 6] * v, y: tris[o + 1] * w + tris[o + 4] * u + tris[o + 7] * v, z: tris[o + 2] * w + tris[o + 5] * u + tris[o + 8] * v });
      acc += step;
    }
  }
  return { points: out, each: step };
}

/** Shoot inwards from side walls: hitting the opposite wall within two line widths is a thin wall. */
function checkThinWalls(tris, f, bvh, lineWidth) {
  const { points, each } = sampleSurface(tris, f, 12e3);
  const limit = lineWidth * 2;
  const r = { total: points.length * each, thin: 0, single: 0, min: Infinity, seen: [], flagged: new Uint8Array(f.n), z: [Infinity, -Infinity] };
  for (const p of points) {
    const k = p.tri * 3;
    const nx = f.normal[k], ny = f.normal[k + 1], nz = f.normal[k + 2];
    if (Math.abs(nz) > 0.5) continue;
    const h = bvh.cast(p.x, p.y, p.z, -nx, -ny, -nz, 0.01, limit);
    if (!h) continue;
    const m = h.tri * 3;
    if (nx * f.normal[m] + ny * f.normal[m + 1] + nz * f.normal[m + 2] > -0.9) continue;
    r.thin += each;
    if (h.d < lineWidth * 0.95) r.single += each;
    r.seen.push(h.d);
    r.flagged[p.tri] = 1;
    r.z[0] = Math.min(r.z[0], p.z);
    r.z[1] = Math.max(r.z[1], p.z);
  }
  r.seen.sort((p, q) => p - q);
  if (r.seen.length) r.min = r.seen[Math.floor(r.seen.length / 10)];
  return r;
}

/** Faces that point down more steeply than the support threshold, except those on the bed. */
function checkOverhangs(tris, f, bvh, thresholdDeg) {
  const lim = -Math.cos(thresholdDeg * Math.PI / 180);
  const need = new Uint8Array(f.n);
  let area = 0, flat = 0, steep = 0, bed = 0;
  for (let i = 0; i < f.n; i++) {
    const nz = f.normal[i * 3 + 2];
    if (nz < -0.98 && f.zmax[i] < EPS_BED) {
      bed += f.area[i];
      continue;
    }
    if (nz < lim) {
      need[i] = 1;
      area += f.area[i];
      if (nz < -0.996) flat += f.area[i];
    } else if (nz < -0.5) steep += f.area[i];
  }
  let volume = 0, onModel = 0;
  if (bvh && area > 0) {
    const sub = { n: f.n, area: f.area.map((a, i) => need[i] ? a : 0) };
    const { points, each } = sampleSurface(tris, sub, 3e3);
    for (const p of points) {
      const nz = Math.abs(f.normal[p.tri * 3 + 2]);
      const h = bvh.cast(p.x, p.y, p.z, 0, 0, -1, 0.05, p.z);
      volume += each * nz * (h ? h.d : p.z);
      if (h) onModel += each;
    }
  }
  return { need, area, flat, steep, bed, supportVolume: volume, onModel };
}

/** Fill grid of one horizontal cut (non-zero winding, so overlapping shells count once). */
function rasterLayer(tris, order, zmin, zmax, z, g, cross) {
  const { w, h, res, x0, y0 } = g;
  const grid = new Uint8Array(w * h);
  const rows = cross;
  for (const r of rows) r.length = 0;
  for (const i of order) {
    if (zmin[i] > z) break;
    if (zmax[i] <= z) continue;
    const o = i * 9;
    let ax = 0, ay = 0, bx = 0, by = 0, up = 0;
    for (let e = 0; e < 3; e++) {
      const p = o + e * 3, q = o + (e + 1) % 3 * 3;
      const za = tris[p + 2], zb = tris[q + 2];
      if (za > z === zb > z) continue;
      const t = (z - za) / (zb - za);
      const x = tris[p] + (tris[q] - tris[p]) * t, y = tris[p + 1] + (tris[q + 1] - tris[p + 1]) * t;
      if (za > z) {
        ax = x;
        ay = y;
      } else {
        bx = x;
        by = y;
      }
      up++;
    }
    if (up !== 2) continue;
    const dir = ay < by ? 1 : -1;
    const lo = Math.min(ay, by), hi = Math.max(ay, by);
    if (hi === lo) continue;
    for (let r = Math.max(0, Math.ceil((lo - y0) / res - 0.5)); r < h; r++) {
      const y = y0 + (r + 0.5) * res;
      if (y >= hi) break;
      if (y < lo) continue;
      rows[r].push([ax + (bx - ax) * (y - ay) / (by - ay), dir]);
    }
  }
  for (let r = 0; r < h; r++) {
    const c = rows[r];
    if (c.length < 2) continue;
    c.sort((a, b) => a[0] - b[0]);
    let wind = 0;
    for (let i = 0; i < c.length - 1; i++) {
      wind += c[i][1];
      if (!wind) continue;
      const s = Math.max(0, Math.ceil((c[i][0] - x0) / res - 0.5)), e = Math.min(w - 1, Math.floor((c[i + 1][0] - x0) / res - 0.5));
      for (let x = s; x <= e; x++) grid[r * w + x] = 1;
    }
  }
  return grid;
}

/** Walk up the layers; an area with nothing under it or beside it starts in mid-air. */
function checkLayers(tris, layerHeight, maxLayers = 300) {
  const b = bounds(tris);
  const res = Math.max(0.2, Math.max(b.size[0], b.size[1]) / 400);
  const g = { res, w: Math.ceil(b.size[0] / res) + 2, h: Math.ceil(b.size[1] / res) + 2, x0: b.min[0] - res, y0: b.min[1] - res };
  const n = tris.length / 9;
  const zmin = new Float32Array(n), zmax = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    zmin[i] = Math.min(tris[i * 9 + 2], tris[i * 9 + 5], tris[i * 9 + 8]);
    zmax[i] = Math.max(tris[i * 9 + 2], tris[i * 9 + 5], tris[i * 9 + 8]);
  }
  const all = Array.from({ length: n }, (_, i) => i).sort((p, q) => zmin[p] - zmin[q]);
  const step = Math.max(layerHeight, b.size[2] / maxLayers);
  const cross = Array.from({ length: g.h }, () => []);
  const islands = [], mine = [];
  let prev = null, firstArea = 0, active = [], next = 0, footprint = null;
  for (let z = layerHeight / 2; z < b.size[2]; z += step) {
    active = active.filter((i) => zmax[i] > z);
    while (next < n && zmin[all[next]] <= z) {
      if (zmax[all[next]] > z) active.push(all[next]);
      next++;
    }
    const cur = rasterLayer(tris, active, zmin, zmax, z, g, cross);
    if (!prev) {
      for (const v of cur) firstArea += v;
      footprint = cur;
    } else {
      const seen = new Uint8Array(cur.length), stack = [];
      for (let s = 0; s < cur.length; s++) {
        if (!cur[s] || prev[s] || seen[s]) continue;
        let size = 0, held = false, sx = 0, sy = 0;
        stack.length = 0;
        stack.push(s);
        seen[s] = 1;
        while (stack.length && !held) {
          const c = stack.pop(), x = c % g.w, y = c / g.w | 0;
          size++;
          sx += x;
          sy += y;
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const X = x + dx, Y = y + dy;
            if (X < 0 || Y < 0 || X >= g.w || Y >= g.h) continue;
            const k = Y * g.w + X;
            if (prev[k] || seen[k] === 2) held = true;
            if ((dx === 0 || dy === 0) && cur[k] && !seen[k]) {
              seen[k] = 1;
              mine.push(k);
              stack.push(k);
            }
          }
        }
        if (held) {
          seen[s] = 2;
          for (const k of mine) seen[k] = 2;
        } else if (size > 1) islands.push({ z: +z.toFixed(2), x: +(g.x0 + sx / size * res).toFixed(1), y: +(g.y0 + sy / size * res).toFixed(1), area: +(size * res * res).toFixed(1) });
        mine.length = 0;
      }
    }
    prev = cur;
  }
  let fx = [Infinity, -Infinity], fy = [Infinity, -Infinity];
  if (footprint) {
    for (let i = 0; i < footprint.length; i++) if (footprint[i]) {
      const x = g.x0 + (i % g.w + 0.5) * res, y = g.y0 + ((i / g.w | 0) + 0.5) * res;
      fx = [Math.min(fx[0], x), Math.max(fx[1], x)];
      fy = [Math.min(fy[0], y), Math.max(fy[1], y)];
    }
  }
  return { islands, firstLayerArea: firstArea * res * res, base: firstArea ? [fx[1] - fx[0] + res, fy[1] - fy[0] + res] : [0, 0], baseBox: firstArea ? [fx, fy] : null };
}

function centerOfMass(tris) {
  let v = 0;
  const c = [0, 0, 0];
  for (let o = 0; o < tris.length; o += 9) {
    const d = tris[o] * (tris[o + 4] * tris[o + 8] - tris[o + 5] * tris[o + 7]) - tris[o + 1] * (tris[o + 3] * tris[o + 8] - tris[o + 5] * tris[o + 6]) + tris[o + 2] * (tris[o + 3] * tris[o + 7] - tris[o + 4] * tris[o + 6]);
    v += d;
    for (let a = 0; a < 3; a++) c[a] += d * (tris[o + a] + tris[o + 3 + a] + tris[o + 6 + a]);
  }
  return Math.abs(v) < 1e-9 ? null : c.map((x) => x / (4 * v));
}

/** Gently sloping top surfaces, where layer steps show most. */
function stairArea(f) {
  let a = 0;
  for (let i = 0; i < f.n; i++) {
    const nz = f.normal[i * 3 + 2];
    if (nz > 0.819 && nz < 0.9994) a += f.area[i];
  }
  return a;
}

function analyze(tris, { layerHeight = 0.2, lineWidth = 0.42, threshold = 30 } = {}) {
  const f = faces(tris);
  const bvh = new Bvh(tris);
  const b = bounds(tris);
  const topology = checkTopology(tris);
  const overhang = checkOverhangs(tris, f, bvh, threshold);
  const thin = checkThinWalls(tris, f, bvh, lineWidth);
  const layers = checkLayers(tris, layerHeight);
  let area = 0;
  for (const a of f.area) area += a;
  return { size: b.size, area, topology, overhang, thin, layers, stairs: stairArea(f), com: centerOfMass(tris), faces: f };
}

module.exports = { analyze, faces, checkOverhangs, stairArea, Bvh, weld, checkTopology, checkLayers };
