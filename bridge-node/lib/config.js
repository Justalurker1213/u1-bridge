"use strict";
/** bridge_config.json: printer address or upstream Bridge, API key, remote access, Spoolman settings. */
const fs = require("fs");
const { CONFIG_FILE } = require("./paths");
const { log } = require("./log");

// allowedHosts: extra Host names the Bridge may be addressed by (IPs, localhost,
// *.ts.net, *.local, *.lan and this machine's hostname are always allowed);
// ["*"] turns the Host/cross-site guard off. spoolman: see spoolman.js.
const DEFAULTS = { host: "", port: 80, apikey: "", mode: "webui", bind: "127.0.0.1", upstream: "", allowedHosts: [], spoolman: {} };
// One object for the process lifetime: other modules keep a reference to it.
const printerConfig = { ...DEFAULTS };

function loadConfig() {
  if (fs.existsSync(CONFIG_FILE)) {
    try {
      // Strip UTF-8 BOM: Windows PowerShell 5.1 / Notepad "UTF-8" saves add it
      // and JSON.parse chokes on the leading \uFEFF (traps.md #152)
      const raw = fs.readFileSync(CONFIG_FILE, "utf-8").replace(/^\uFEFF/, "");
      const data = JSON.parse(raw);
      delete data.aiConfig; // left over from the removed AI Lab (held an API key); dropped on next save
      Object.assign(printerConfig, data);
    } catch (e) {
      log("ERROR", `Failed to load config: ${e.message}`);
    }
  }
}

function saveConfig() {
  // Holds the Moonraker API key: owner-only on Linux (no effect on Windows,
  // where %APPDATA% is already per-user)
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(printerConfig, null, 2), { encoding: "utf-8", mode: 0o600 });
  try { fs.chmodSync(CONFIG_FILE, 0o600); } catch (_) {}
}

// ── Upstream target (v5.46.0 cascade mode) ──
// printerConfig.upstream, when set, is the base URL of another Bridge
// (e.g. "https://home-pc.tailxxxx.ts.net") that this Bridge treats exactly
// like a local Moonraker: all HTTP + WS traffic goes there instead. Empty
// string = direct printer connection (host/port), the default.

function getBaseUrl() {
  if (printerConfig.upstream) {
    return printerConfig.upstream.replace(/\/+$/, ""); // tolerate trailing slash
  }
  if (!hasUpstreamTarget()) return "";
  return `http://${printerConfig.host}:${printerConfig.port}`;
}

function getWsUrl() {
  const base = getBaseUrl();
  if (!base) return "";
  return `${base.replace(/^http/, "ws")}/websocket`; // http→ws, https→wss
}

function hasUpstreamTarget() {
  return !!(printerConfig.upstream || printerConfig.host);
}

function moonrakerHeaders() {
  const h = {};
  if (printerConfig.apikey) h["X-API-Key"] = printerConfig.apikey;
  return h;
}

module.exports = { printerConfig, loadConfig, saveConfig, getBaseUrl, getWsUrl, hasUpstreamTarget, moonrakerHeaders };
