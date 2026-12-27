"use strict";
/**
 * Small software renderer: PNG pictures of a model with problem areas coloured.
 * Red needs support, orange is a thin wall, blue touches the bed.
 */
const zlib = require("zlib");

const COLORS = { base: [176, 184, 194], support: [226, 61, 61], thin: [245, 158, 11], bed: [59, 130, 246] };

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = c & 1 ? c >>> 1 ^ 3988292384 : c >>> 1;
  }
  return ~c >>> 0;
}

function png(rgb, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * w * 3, w * 3).copy(raw, y * (w * 3 + 1) + 1);
  const chunk = (type, data) => {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(type, 4, "latin1");
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length);
    return b;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]);
}
const deg = Math.PI / 180;

function camera(az, el) {
  const a = az * deg, e = el * deg;
  const to = [Math.sin(a) * Math.cos(e), -Math.cos(a) * Math.cos(e), Math.sin(e)];
  const right = [Math.cos(a), Math.sin(a), 0];
  const up = [to[1] * right[2] - to[2] * right[1], to[2] * right[0] - to[0] * right[2], to[0] * right[1] - to[1] * right[0]];
  return { right, up, to };
}
const dot = (a, x, y, z) => a[0] * x + a[1] * y + a[2] * z;

function drawView(rgb, W, ox, oy, S, tris, f, paint, cam) {
  const lo = [Infinity, Infinity], hi = [-Infinity, -Infinity];
  for (let i = 0; i < tris.length; i += 3) {
    const u = dot(cam.right, tris[i], tris[i + 1], tris[i + 2]), v = dot(cam.up, tris[i], tris[i + 1], tris[i + 2]);
    if (u < lo[0]) lo[0] = u;
    if (u > hi[0]) hi[0] = u;
    if (v < lo[1]) lo[1] = v;
    if (v > hi[1]) hi[1] = v;
  }
  const A = 2, N = S * A;
  const k = N * 0.88 / Math.max(hi[0] - lo[0], hi[1] - lo[1], 1e-6);
  const cx = (lo[0] + hi[0]) / 2, cy = (lo[1] + hi[1]) / 2;
  const depth = new Float32Array(N * N).fill(-Infinity);
  const col = new Uint8Array(N * N * 3);
  for (let i = 0; i < N * N; i++) {
    col[i * 3] = 250;
    col[i * 3 + 1] = 250;
    col[i * 3 + 2] = 251;
  }
  const light = [cam.to[0] * 0.75 + cam.right[0] * 0.3 + cam.up[0] * 0.55, cam.to[1] * 0.75 + cam.right[1] * 0.3 + cam.up[1] * 0.55, cam.to[2] * 0.75 + cam.right[2] * 0.3 + cam.up[2] * 0.55];
  const X = [0, 0, 0], Y = [0, 0, 0], Z = [0, 0, 0];
  for (let i = 0; i < f.n; i++) {
    const n = i * 3;
    const facing = dot(cam.to, f.normal[n], f.normal[n + 1], f.normal[n + 2]);
    if (facing <= 0) continue;
    for (let v = 0; v < 3; v++) {
      const o = i * 9 + v * 3;
      X[v] = N / 2 + (dot(cam.right, tris[o], tris[o + 1], tris[o + 2]) - cx) * k;
      Y[v] = N / 2 - (dot(cam.up, tris[o], tris[o + 1], tris[o + 2]) - cy) * k;
      Z[v] = dot(cam.to, tris[o], tris[o + 1], tris[o + 2]);
    }
    const D = (X[1] - X[0]) * (Y[2] - Y[0]) - (X[2] - X[0]) * (Y[1] - Y[0]);
    if (Math.abs(D) < 1e-9) continue;
    const s = 0.5 + 0.5 * Math.max(0, dot(light, f.normal[n], f.normal[n + 1], f.normal[n + 2]));
    const c = paint(i);
    const r = Math.min(255, c[0] * s), g = Math.min(255, c[1] * s), b = Math.min(255, c[2] * s);
    const x0 = Math.max(0, Math.ceil(Math.min(X[0], X[1], X[2]) - 0.5)), x1 = Math.min(N - 1, Math.floor(Math.max(X[0], X[1], X[2]) - 0.5));
    const y0 = Math.max(0, Math.ceil(Math.min(Y[0], Y[1], Y[2]) - 0.5)), y1 = Math.min(N - 1, Math.floor(Math.max(Y[0], Y[1], Y[2]) - 0.5));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const px = x + 0.5 - X[0], py = y + 0.5 - Y[0];
      const u = (px * (Y[2] - Y[0]) - (X[2] - X[0]) * py) / D, v = ((X[1] - X[0]) * py - px * (Y[1] - Y[0])) / D;
      if (u < -1e-4 || v < -1e-4 || u + v > 1.0001) continue;
      const z = Z[0] + u * (Z[1] - Z[0]) + v * (Z[2] - Z[0]), p = y * N + x;
      if (z <= depth[p]) continue;
      depth[p] = z;
      col[p * 3] = r;
      col[p * 3 + 1] = g;
      col[p * 3 + 2] = b;
    }
  }
  const jump = 0.012 * N / k;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const sum = [0, 0, 0];
    for (let j = 0; j < A; j++) for (let i = 0; i < A; i++) {
      const p = (y * A + j) * N + x * A + i;
      const q = x * A + i + 1 < N ? p + 1 : p, r = y * A + j + 1 < N ? p + N : p;
      const edge = Math.abs(depth[p] - depth[q]) > jump || Math.abs(depth[p] - depth[r]) > jump;
      for (let c = 0; c < 3; c++) sum[c] += edge ? 60 : col[p * 3 + c];
    }
    const o = ((oy + y) * W + ox + x) * 3;
    for (let c = 0; c < 3; c++) rgb[o + c] = sum[c] / (A * A);
  }
}
const VIEWS = [camera(-35, 28), camera(145, 28), camera(0, 4), camera(-35, -48)];

function renderSheet(tris, f, marks = {}, cell = 420) {
  const W = cell * 2 + 6, rgb = new Uint8Array(W * W * 3).fill(205);
  const paint = (i) => marks.support && marks.support[i] ? COLORS.support : marks.thin && marks.thin[i] ? COLORS.thin : f.normal[i * 3 + 2] < -0.98 && f.zmax[i] < 0.101 ? COLORS.bed : COLORS.base;
  VIEWS.forEach((v, i) => drawView(rgb, W, i % 2 * (cell + 6), (i >> 1) * (cell + 6), cell, tris, f, paint, v));
  return png(rgb, W, W);
}

/** Models side by side, seen slightly from below so the areas that need support show. */
function renderRow(list, cell = 360) {
  const W = list.length * (cell + 6) - 6, H = cell, SQ = W;
  const rgb = new Uint8Array(SQ * H * 3).fill(205);
  list.forEach(({ tris, f, support }, i) => drawView(rgb, W, i * (cell + 6), 0, cell, tris, f, (t) => support[t] ? COLORS.support : COLORS.base, camera(-35, -12)));
  return png(rgb, W, H);
}

module.exports = { renderSheet, renderRow, png };
