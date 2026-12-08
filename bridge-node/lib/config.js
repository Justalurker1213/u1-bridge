"use strict";
/** bridge_config.json: printer address(es), API keys, allowedHosts, Spoolman settings. */
const crypto = require("crypto");
const fs = require("fs");
const { CONFIG_FILE } = require("./paths");
const { log } = require("./log");

// allowedHosts: extra Host names the Bridge may be addressed by (IPs, localhost,
// *.local, *.lan and this machine's hostname are always allowed);
// ["*"] turns the Host/cross-site guard off. spoolman: see spoolman.js.
const DEFAULTS = {
  host: "",
  port: 80,
  apikey: "",
  mode: "webui",
  allowedHosts: [],
  spoolman: {},
  printers: [],
  activePrinterId: "",
};
// One object for the process lifetime: other modules keep a reference to it.
const printerConfig = { ...DEFAULTS };

function makePrinterId() {
  return `p_${crypto.randomBytes(6).toString("hex")}`;
}

function sanitizeName(name, fallback) {
  const s = String(name || "").trim().slice(0, 48);
  return s || fallback || "U1";
}

function syncActiveFields() {
  const list = Array.isArray(printerConfig.printers) ? printerConfig.printers : [];
  const active = list.find((p) => p.id === printerConfig.activePrinterId);
  if (active) {
    printerConfig.host = active.host;
    printerConfig.port = active.port;
    printerConfig.apikey = active.apikey || "";
  }
}

/**
 * Keep `printers[]`, `activePrinterId`, and the top-level `host`/`port`/`apikey`
 * fields consistent (auto-migrates single-printer configs cleanly).
 */
function normalizePrinters() {
  const rawList = Array.isArray(printerConfig.printers) ? printerConfig.printers : [];
  const seen = new Set();
  const list = [];
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const host = String(item.host || "").trim();
    if (!host) continue;
    let id = typeof item.id === "string" && item.id.trim() ? item.id.trim().slice(0, 40) : makePrinterId();
    while (seen.has(id)) id = makePrinterId();
    seen.add(id);
    const port = parseInt(item.port, 10) || 80;
    list.push({
      id,
      name: sanitizeName(item.name, list.length === 0 ? "U1" : host),
      host,
      port,
      apikey: typeof item.apikey === "string" ? item.apikey : "",
    });
  }
  printerConfig.printers = list;

  // If top-level host is set (e.g. legacy config or auto-detect) and doesn't match activePrinterId, sync it.
  const topHost = String(printerConfig.host || "").trim();
  const topPort = parseInt(printerConfig.port, 10) || 80;
  let active = list.find((p) => p.id === printerConfig.activePrinterId);
  if (!active && topHost) {
    active = list.find((p) => p.host.toLowerCase() === topHost.toLowerCase() && p.port === topPort);
    if (!active) {
      active = {
        id: makePrinterId(),
        name: list.length === 0 ? "U1" : topHost,
        host: topHost,
        port: topPort,
        apikey: typeof printerConfig.apikey === "string" ? printerConfig.apikey : "",
      };
      list.push(active);
    }
    printerConfig.activePrinterId = active.id;
  } else if (!active && list.length > 0) {
    printerConfig.activePrinterId = list[0].id;
  } else if (!active) {
    printerConfig.activePrinterId = "";
  }
  syncActiveFields();
}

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
  normalizePrinters();
}

function saveConfig() {
  normalizePrinters();
  // Holds Moonraker API keys: owner-only on Linux (no effect on Windows,
  // where %APPDATA% is already per-user)
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(printerConfig, null, 2), { encoding: "utf-8", mode: 0o600 });
  try { fs.chmodSync(CONFIG_FILE, 0o600); } catch (_) {}
}

/** Public list of saved printers (never includes API keys). */
function listPrinters() {
  normalizePrinters();
  return printerConfig.printers.map((p) => ({
    id: p.id,
    name: p.name,
    host: p.host,
    port: p.port,
    has_apikey: !!p.apikey,
    active: p.id === printerConfig.activePrinterId,
  }));
}

function activePrinterName() {
  normalizePrinters();
  const active = printerConfig.printers.find((p) => p.id === printerConfig.activePrinterId);
  return active ? active.name : "U1";
}

/** Create or update a saved printer and optionally make it active. */
function upsertPrinter({ id = "", name = "", host, port = 80, apikey = "", clearApikey = false, activate = true }) {
  normalizePrinters();
  const cleanHost = String(host || "").trim();
  const cleanPort = parseInt(port, 10) || 80;
  let entry = id ? printerConfig.printers.find((p) => p.id === id) : null;
  if (entry) {
    const hostChanged = entry.host.toLowerCase() !== cleanHost.toLowerCase();
    entry.host = cleanHost;
    entry.port = cleanPort;
    if (name !== undefined && String(name).trim()) entry.name = sanitizeName(name, entry.name);
    if (clearApikey) entry.apikey = "";
    else if (apikey) entry.apikey = apikey;
    else if (hostChanged) entry.apikey = ""; // Never leak previous printer's API key to a different host
  } else {
    entry = {
      id: makePrinterId(),
      name: sanitizeName(name, printerConfig.printers.length === 0 ? "U1" : cleanHost),
      host: cleanHost,
      port: cleanPort,
      apikey: clearApikey ? "" : (apikey || ""),
    };
    printerConfig.printers.push(entry);
  }
  if (activate || !printerConfig.activePrinterId) {
    printerConfig.activePrinterId = entry.id;
  }
  syncActiveFields();
  return entry;
}

function selectPrinter(id) {
  normalizePrinters();
  const entry = printerConfig.printers.find((p) => p.id === id);
  if (!entry) return null;
  printerConfig.activePrinterId = entry.id;
  syncActiveFields();
  return entry;
}

function deletePrinter(id) {
  normalizePrinters();
  const idx = printerConfig.printers.findIndex((p) => p.id === id);
  if (idx === -1) return false;
  printerConfig.printers.splice(idx, 1);
  if (printerConfig.activePrinterId === id) {
    if (printerConfig.printers.length > 0) {
      printerConfig.activePrinterId = printerConfig.printers[0].id;
      syncActiveFields();
    } else {
      printerConfig.activePrinterId = "";
      printerConfig.host = "";
      printerConfig.port = 80;
      printerConfig.apikey = "";
    }
  }
  return true;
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

module.exports = {
  printerConfig,
  loadConfig,
  saveConfig,
  normalizePrinters,
  listPrinters,
  activePrinterName,
  upsertPrinter,
  selectPrinter,
  deletePrinter,
  getBaseUrl,
  getWsUrl,
  hasUpstreamTarget,
  moonrakerHeaders,
};
