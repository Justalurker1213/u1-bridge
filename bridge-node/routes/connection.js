"use strict";
/** Connection settings, JSONP proxy to the printer, opening links, restart, printer scan. */
const express = require("express");
const { spawn } = require("child_process");
const { isValidPrinterHost } = require("../security");
const { BRIDGE_VERSION } = require("../lib/paths");
const { log } = require("../lib/log");
const {
  printerConfig,
  saveConfig,
  listPrinters,
  activePrinterName,
  upsertPrinter,
  selectPrinter,
  deletePrinter,
  getBaseUrl,
  hasUpstreamTarget,
  moonrakerHeaders,
} = require("../lib/config");
const { fetchWithTimeout, closeRpcSocket } = require("../lib/printer");
const { closeAllClientSockets } = require("../lib/websocket");
const { clearPrinterSession } = require("../lib/print_jobs");
const { currentTheme, themePref, setThemePref } = require("../lib/theme");
const { openPathExternally } = require("../lib/system");
const { requireLocal, sendJsonp } = require("../lib/http");

const router = express.Router();

function resetPrinterConnections(reason) {
  closeRpcSocket(reason);
  closeAllClientSockets(1001, reason);
  clearPrinterSession();
}

/** What the WebUI is told about this Bridge's connection (no API key). */
function connectionInfo() {
  return {
    version: BRIDGE_VERSION,
    printer_host: printerConfig.host,
    printer_port: printerConfig.port,
    printer_name: activePrinterName(),
    active_printer_id: printerConfig.activePrinterId || "",
    printers: listPrinters(),
    has_apikey: !!printerConfig.apikey,
    theme: currentTheme(),
    theme_pref: themePref(),
  };
}

router.get("/api/bridge/config", (req, res) => res.json(connectionInfo()));

router.get("/api/bridge/config.js", (req, res) => sendJsonp(req, res, connectionInfo()));

// Light/dark toggle in the top bar: theme=dark|light|auto (auto follows BambuStudio).
router.get("/api/bridge/set_theme.js", (req, res) => {
  if (!requireLocal(req, res, "Changing the theme")) return;
  try {
    const pref = setThemePref(String(req.query.theme || ""));
    sendJsonp(req, res, { ok: true, theme: currentTheme(), theme_pref: pref });
  } catch (e) {
    sendJsonp(req, res, { error: e.message });
  }
});

// Save printer connection config (host, port, optional name/id/apikey/clear_apikey/new_printer).
router.get("/api/bridge/save_config.js", (req, res) => {
  // Local-only: a changed printer address would otherwise receive the saved API key
  if (!requireLocal(req, res, "Changing the connection")) return;
  try {
    const host = (typeof req.query.host === "string" ? req.query.host : "").trim();
    if (!host) throw new Error("host is required");
    if (!isValidPrinterHost(host)) throw new Error("Enter the printer's IP address or host name (no http:// or port)");
    const port = parseInt(req.query.port, 10) || 80;
    const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
    const clearApikey = req.query.clear_apikey === "1";
    const apikey = typeof req.query.apikey === "string" ? req.query.apikey : "";
    const isNew = req.query.new_printer === "1";
    const targetId = isNew
      ? ""
      : (typeof req.query.id === "string" && req.query.id.trim() ? req.query.id.trim() : (printerConfig.activePrinterId || ""));
    const entry = upsertPrinter({ id: targetId, name, host, port, apikey, clearApikey, activate: true });
    saveConfig();
    resetPrinterConnections("printer_changed");
    log("INFO", `Connection target: ${entry.name} (${entry.host}:${entry.port})`);
    sendJsonp(req, res, { ok: true, ...connectionInfo() });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: e.message });
  }
});

// Switch active printer by saved id.
router.get("/api/bridge/switch_printer.js", (req, res) => {
  if (!requireLocal(req, res, "Switching printers")) return;
  const id = typeof req.query.id === "string" ? req.query.id.trim() : "";
  if (!id) return sendJsonp(req, res, { ok: false, error: "id is required" });
  const entry = selectPrinter(id);
  if (!entry) return sendJsonp(req, res, { ok: false, error: "Printer not found" });
  saveConfig();
  resetPrinterConnections("printer_switched");
  log("INFO", `Switched active printer to ${entry.name} (${entry.host}:${entry.port})`);
  sendJsonp(req, res, { ok: true, ...connectionInfo() });
});

// Delete a saved printer by id.
router.get("/api/bridge/delete_printer.js", (req, res) => {
  if (!requireLocal(req, res, "Deleting a printer")) return;
  const id = typeof req.query.id === "string" ? req.query.id.trim() : "";
  if (!id) return sendJsonp(req, res, { ok: false, error: "id is required" });
  const wasActive = printerConfig.activePrinterId === id;
  if (!deletePrinter(id)) return sendJsonp(req, res, { ok: false, error: "Printer not found" });
  saveConfig();
  if (wasActive) resetPrinterConnections("printer_deleted");
  log("INFO", `Deleted saved printer ${id}`);
  sendJsonp(req, res, { ok: true, ...connectionInfo() });
});

router.get("/api/bridge/proxy.js", async (req, res) => {
  const targetPath = String(req.query.path || "");
  // Must be a path on the printer: "@host/..." or "//host/..." after the base
  // URL would send the request (and the Moonraker API key) to another host.
  if (!/^\/(?!\/)[^\s\\@]*$/.test(targetPath)) {
    return sendJsonp(req, res, null);
  }
  if (!hasUpstreamTarget()) {
    sendJsonp(req, res, null);
    return;
  }
  try {
    const url = `${getBaseUrl()}${targetPath}`;
    const r = await fetchWithTimeout(url, { headers: moonrakerHeaders() });
    const data = await r.json();
    sendJsonp(req, res, data);
    log("DEBUG", `Proxy JS: ${targetPath} → ${r.status} (${JSON.stringify(data).length}b)`);
  } catch (e) {
    log("ERROR", `Proxy JS error: ${targetPath} → ${e.message}`);
    sendJsonp(req, res, null);
  }
});

router.get("/api/bridge/init-data.js", async (req, res) => {
  if (!hasUpstreamTarget()) {
    res.type("application/javascript");
    res.send("console.error('[Bridge] No printer configured');");
    return;
  }
  try {
    const url = `${getBaseUrl()}/printer/objects/query?extruder&extruder1&extruder2&extruder3&heater_bed&filament_feed%20left&filament_feed%20right&filament_parameters&gcode_move&fan&fan_generic%20cavity_fan&led%20cavity_led&print_stats&display_status`;
    const r = await fetchWithTimeout(url, { headers: moonrakerHeaders() });
    const data = await r.json();
    res.type("application/javascript");
    res.send(`onInitData(${JSON.stringify(data)});`);
    log("DEBUG", `Init data JS served (${JSON.stringify(data).length}b)`);
  } catch (e) {
    log("ERROR", `Init data JS error: ${e.message}`);
    res.type("application/javascript");
    res.send(`console.error(${JSON.stringify(`[Bridge] Init data failed: ${e.message}`)});`);
  }
});

router.get("/api/bridge/open_external.js", async (req, res) => {
  if (!requireLocal(req, res, "Opening links on this computer")) return;
  const url = req.query.url;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) {
    sendJsonp(req, res, { error: "Invalid URL" });
    return;
  }
  const err = await openPathExternally(url);
  if (err) {
    log("WARN", `open_external failed: ${err.message}`);
    sendJsonp(req, res, { error: err.message });
  } else {
    log("INFO", `Opened external URL: ${url}`);
    sendJsonp(req, res, { success: true });
  }
});

router.get("/api/bridge/restart.js", (req, res) => {
  if (!requireLocal(req, res, "Restarting the Bridge")) return;
  log("INFO", "Bridge restart requested via WebUI");
  sendJsonp(req, res, { ok: true });
  setTimeout(() => {
    // Under systemd (Restart=always) the service manager restarts us; spawning
    // our own child too would race it for the port (and get killed with the cgroup).
    if (!process.env.INVOCATION_ID) {
      const child = spawn(
        process.execPath,
        [process.argv[1]],
        { detached: true, stdio: "ignore", cwd: process.cwd() }
      );
      child.unref();
    }
    process.exit(0);
  }, 500);
});

router.get("/api/bridge/scan", async (req, res) => {
  try {
    const { Bonjour } = require("bonjour-service");
    const bonjour = new Bonjour();
    const timeout = Math.min(Math.max(parseInt(req.query.timeout, 10) || 5, 1), 30);
    const found = [];

    const browser = bonjour.find({ type: "snapmaker" }, (service) => {
      const ip = service.addresses?.[0] || service.referer?.address || "";
      const props = {};
      if (service.txt) {
        for (const [k, v] of Object.entries(service.txt)) {
          props[k] = typeof v === "string" ? v : String(v);
        }
      }
      found.push({ name: service.name, ip, port: 80, mdns_port: service.port || 80, properties: props });
    });

    setTimeout(() => {
      browser.stop();
      bonjour.destroy();
      res.json({ printers: found });
    }, timeout * 1000);
  } catch (e) {
    log("ERROR", `mDNS scan error: ${e.message}`);
    res.status(500).json({ error: e.message, printers: [] });
  }
});

module.exports = router;
