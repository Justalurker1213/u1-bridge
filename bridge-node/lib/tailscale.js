"use strict";
/** Tailscale detection for remote access. */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");

// ── Tailscale detection (v5.44.0) ──
// Two layers: `tailscale status --json` (authoritative: MagicDNS name + online
// state) with a fallback to interface scanning for the 100.64.0.0/10 CGNAT
// range (covers machines where the CLI is not on PATH).

function detectTailscaleIP() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        const parts = iface.address.split(".").map(Number);
        if (parts.length === 4 && parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) {
          return iface.address;
        }
      }
    }
  }
  return null;
}

function findTailscaleBinary() {
  if (process.platform === "win32") {
    const candidates = [
      "tailscale.exe",
      path.join(process.env.ProgramFiles || "C:\\Program Files", "Tailscale", "tailscale.exe"),
    ];
    for (const c of candidates) {
      try {
        if (fs.existsSync(c)) return c;
      } catch (_) {}
    }
    return null;
  }
  return "tailscale";
}

/**
 * Run `tailscale status --json` and extract the self node info.
 * Returns { ip, dns_name, online } or null when the CLI is unavailable.
 */
function queryTailscaleSelf() {
  const bin = findTailscaleBinary();
  if (!bin) return null;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, ["status", "--json"], { windowsHide: true });
    } catch (_) {
      resolve(null);
      return;
    }
    let out = "";
    let timer = setTimeout(() => {
      try { child.kill(); } catch (_) {}
      resolve(null);
    }, 3000);
    child.on("error", () => {
      clearTimeout(timer);
      resolve(null); // binary not found / not executable
    });
    child.stdout.on("data", (d) => { out += d.toString(); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || !out.trim()) { resolve(null); return; }
      try {
        const j = JSON.parse(out);
        const self = j.Self || {};
        let ip = null;
        for (const a of self.TailscaleIPs || []) {
          if (a && !a.includes(":")) { ip = a; break; }
        }
        resolve({
          ip,
          dns_name: (self.DNSName || "").replace(/\.+$/, "") || null,
          online: self.Online === true,
        });
      } catch (_) {
        resolve(null);
      }
    });
  });
}

// 10s cache — tailscale_status.js is polled by the WebUI; spawning the CLI on
// every JSONP request would be wasteful.
let tailscaleInfoCache = { data: null, ts: 0 };
const TAILSCALE_CACHE_MS = 10000;

async function getTailscaleInfo() {
  const now = Date.now();
  if (tailscaleInfoCache.data && now - tailscaleInfoCache.ts < TAILSCALE_CACHE_MS) {
    return tailscaleInfoCache.data;
  }
  let info = null;
  try {
    info = await queryTailscaleSelf();
  } catch (_) {}
  if (info) {
    if (!info.ip) info.ip = detectTailscaleIP();
  } else {
    // CLI unavailable → fall back to interface scan
    const ip = detectTailscaleIP();
    if (ip) info = { ip, dns_name: null, online: true };
  }
  if (info && !info.ip) info = null; // DNS name without an IP is not usable
  tailscaleInfoCache = { data: info, ts: now };
  return info;
}

module.exports = { detectTailscaleIP, findTailscaleBinary, queryTailscaleSelf, getTailscaleInfo };
