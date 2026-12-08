"use strict";
/** bridge_config.json: printer address, API key, allowedHosts, Spoolman settings. */
const fs = require("fs");
const { CONFIG_FILE } = require("./paths");
const { log } = require("./log");

// allowedHosts: extra Host names the Bridge may be addressed by (IPs, localhost,
// *.local, *.lan and this machine's hostname are always allowed);
// ["*"] turns the Host/cross-site guard off. spoolman: see spoolman.js.
const DEFAULTS = { host: "", port: 80, apikey: "", mode: "webui", allowedHosts: [], spoolman: {} };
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
      delete data.upstream; // left over from removed Tailscale cascade mode
      delete data.bind;     // always binds to 127.0.0.1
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

function getBaseUrl() {
  if (!hasUpstreamTarget()) return "";
  return `http://${printerConfig.host}:${printerConfig.port}`;
}

function getWsUrl() {
  const base = getBaseUrl();
  if (!base) return "";
  return `${base.replace(/^http/, "ws")}/websocket`;
}

function hasUpstreamTarget() {
  return !!printerConfig.host;
}

function moonrakerHeaders() {
  const h = {};
  if (printerConfig.apikey) h["X-API-Key"] = printerConfig.apikey;
  return h;
}

module.exports = { printerConfig, loadConfig, saveConfig, getBaseUrl, getWsUrl, hasUpstreamTarget, moonrakerHeaders };
