"use strict";
/** Connection settings, remote access, Tailscale, the JSONP proxy to the printer, opening links, restart, printer scan. */
const express = require("express");
const { spawn } = require("child_process");
const { isValidPrinterHost, normalizeUpstreamUrl } = require("../security");
const { BRIDGE_VERSION, DEFAULT_PORT } = require("../lib/paths");
const { log } = require("../lib/log");
const { printerConfig, saveConfig, getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("../lib/config");
const { getTailscaleInfo } = require("../lib/tailscale");
const { fetchWithTimeout } = require("../lib/printer");
const { openPathExternally } = require("../lib/system");
const { requireLocal, sendJsonp } = require("../lib/http");

const router = express.Router();

/** What the WebUI and a remote Bridge are told about this Bridge's connection (no API key). */
function connectionInfo() {
  return {
    version: BRIDGE_VERSION,
    printer_host: printerConfig.host,
    printer_port: printerConfig.port,
    has_apikey: !!printerConfig.apikey,
    bind: printerConfig.bind || "127.0.0.1",
    upstream: printerConfig.upstream || "",
  };
}

router.get("/api/bridge/config", (req, res) => res.json(connectionInfo()));

router.get("/api/bridge/config.js", (req, res) => sendJsonp(req, res, connectionInfo()));

// Toggle remote access by changing the listen bind (v5.44.0).
// bind: "127.0.0.1" (local only) | "tailnet" (Tailscale interface only,
// recommended) | "0.0.0.0" (all interfaces). Requires a bridge restart.
// Legacy `enabled` param is still accepted: 1 → tailnet, 0 → 127.0.0.1.
router.get("/api/bridge/set_remote_access.js", (req, res) => {
  if (!requireLocal(req, res, "Changing remote access")) return;
  try {
    let bind = req.query.bind;
    if (!bind && req.query.enabled !== undefined) {
      bind = (req.query.enabled === "1" || req.query.enabled === "true") ? "tailnet" : "127.0.0.1";
    }
    if (!["127.0.0.1", "tailnet", "0.0.0.0"].includes(bind)) {
      throw new Error("bind must be 127.0.0.1, tailnet or 0.0.0.0");
    }
    const changed = bind !== (printerConfig.bind || "127.0.0.1");
    printerConfig.bind = bind;
    saveConfig();
    log("INFO", `Remote access bind=${bind} — ${changed ? "restart bridge to apply" : "no change"}`);
    sendJsonp(req, res, { ok: true, bind, needs_restart: changed });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: e.message });
  }
});

// Tailscale status — reports the tailnet IP, MagicDNS name and the URL the
// remote BambuStudio should use as print_host. 10s cached.
router.get("/api/bridge/tailscale_status.js", async (req, res) => {
  const info = await getTailscaleInfo();
  const bind = printerConfig.bind || "127.0.0.1";
  sendJsonp(req, res, {
    installed: !!info,
    online: info ? info.online : false,
    ip: info ? info.ip : null,
    dns_name: info ? info.dns_name : null,
    remote_url: info ? `http://${info.ip}:${DEFAULT_PORT}` : null,
    magicdns_url: info && info.dns_name ? `http://${info.dns_name}:${DEFAULT_PORT}` : null,
    bind,
    remote_access_ready: !!info && bind !== "127.0.0.1",
  });
});

// Save connection config. Two targets (v5.46.0):
//   target=upstream&url=https://...  → cascade: this Bridge forwards to a
//                                     remote Bridge (two-bridge architecture)
//   target=printer&host=..&port=..   → direct printer (default, legacy
//                                     no-target calls behave the same)
router.get("/api/bridge/save_config.js", (req, res) => {
  // Remote: a changed printer address would receive the saved API key
  if (!requireLocal(req, res, "Changing the connection")) return;
  try {
    const target = req.query.target || (req.query.url ? "upstream" : "printer");
    if (target === "upstream") {
      const url = normalizeUpstreamUrl(req.query.url);
      if (!url) throw new Error("Enter the remote Bridge address as http(s)://host[:port]");
      printerConfig.upstream = url;
      saveConfig();
      log("INFO", `Connection target: upstream bridge ${url}`);
      sendJsonp(req, res, { ok: true, upstream: url });
      return;
    }
    const host = (req.query.host || "").trim();
    if (!host) throw new Error("host is required");
    if (!isValidPrinterHost(host)) throw new Error("Enter the printer's IP address or host name (no http:// or port)");
    printerConfig.host = host;
    printerConfig.port = parseInt(req.query.port) || 80;
    printerConfig.upstream = "";
    if (req.query.apikey !== undefined && req.query.apikey !== "") {
      printerConfig.apikey = req.query.apikey;
    }
    saveConfig();
    log("INFO", `Connection target: printer ${host}:${printerConfig.port}`);
    sendJsonp(req, res, { ok: true });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: e.message });
  }
});

// Probe a remote Bridge before saving it: fetches /server/info through the
// URL (the upstream Bridge proxies /server/* to its Moonraker), 5s timeout.
router.get("/api/bridge/test_upstream.js", async (req, res) => {
  const send = (obj) => sendJsonp(req, res, obj);
  const url = (req.query.url || "").trim().replace(/\/+$/, "");
  if (!url) return send({ ok: false, error: "url is required" });
  if (!/^https?:\/\//i.test(url)) return send({ ok: false, error: "url must start with http:// or https://" });
  try {
    const r = await fetchWithTimeout(`${url}/server/info`, {}, 5000);
    if (!r.ok) return send({ ok: false, error: `HTTP ${r.status}` });
    const j = await r.json().catch(() => ({}));
    const ver = j.result && j.result.moonraker_version ? ` (Moonraker ${j.result.moonraker_version})` : "";
    log("INFO", `test_upstream OK: ${url}${ver}`);
    return send({ ok: true, detail: `reachable${ver}` });
  } catch (e) {
    log("WARN", `test_upstream failed: ${url} — ${e.message}`);
    return send({ ok: false, error: e.message });
  }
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
  // Remote viewers already opened the link in their own browser (window.open)
  if (!requireLocal(req, res, "Opening links on this computer")) return;
  const url = req.query.url;
  if (!url || !/^https?:\/\//i.test(url)) {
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
