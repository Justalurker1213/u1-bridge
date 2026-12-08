"use strict";
/** Camera snapshots and the U1 camera monitor. */
const express = require("express");
const { log } = require("../lib/log");
const { getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("../lib/config");
const { fetchWithTimeout, callMoonrakerJsonRpc } = require("../lib/printer");

const { sendJsonp } = require("../lib/http");

const router = express.Router();

let camMonitorActive = false;
let camMonitorLastCall = 0;
const CAM_MONITOR_INTERVAL = 30000;
async function ensureCamMonitor() {
  const now = Date.now();
  if (camMonitorActive && now - camMonitorLastCall < CAM_MONITOR_INTERVAL) return;
  camMonitorLastCall = now;
  try {
    const result = await callMoonrakerJsonRpc("camera.start_monitor", { domain: "lan", interval: 0, expect_pw: true });
    camMonitorActive = true;
    log("INFO", `camera.start_monitor response: ${JSON.stringify(result)}`);
  } catch (e) {
    log("WARN", `camera.start_monitor failed: ${e.message}`);
  }
}

let camLastSize = 0;
let camStaleCount = 0;

router.get("/api/bridge/cam_snapshot", async (req, res) => {
  if (!hasUpstreamTarget()) return res.status(400).json({ error: "no_printer_configured" });
  await ensureCamMonitor();
  const baseUrl = getBaseUrl();
  const url = `${baseUrl}/server/files/camera/monitor.jpg?_t=${Date.now()}`;
  try {
    const r = await fetchWithTimeout(url, {
      method: "GET",
      headers: moonrakerHeaders(),
    });
    if (!r.ok) {
      log("DEBUG", `cam_snapshot: Moonraker returned ${r.status}`);
      return res.status(r.status).json({ error: `moonraker_${r.status}` });
    }
    const body = Buffer.from(await r.arrayBuffer());
    if (body.length === camLastSize) {
      camStaleCount++;
    } else {
      camStaleCount = 0;
    }
    camLastSize = body.length;
    res.set({
      "Content-Type": "image/jpeg",
      "Content-Length": body.length,
      "Cache-Control": "no-cache, no-store, must-revalidate",
      "Pragma": "no-cache",
      "Expires": "0",
      "X-Bridge-Cam-Size": body.length,
      "X-Bridge-Cam-Stale": camStaleCount,
    });
    if (camStaleCount > 0 && camStaleCount % 10 === 0) {
      log("WARN", `cam_snapshot: same size ${body.length}b for ${camStaleCount} consecutive requests, monitor may not be active`);
    }
    return res.send(body);
  } catch (e) {
    log("ERROR", `cam_snapshot error: ${e.message}`);
    return res.status(502).json({ error: e.message });
  }
});

router.get("/api/bridge/cam_start_monitor.js", async (req, res) => {
  if (!hasUpstreamTarget()) {
    sendJsonp(req, res, { error: "no_printer_configured" });
    return;
  }
  try {
    const result = await callMoonrakerJsonRpc("camera.start_monitor", { domain: "lan", interval: 0, expect_pw: true });
    camMonitorActive = true;
    camMonitorLastCall = Date.now();
    let camUrl = null;
    if (result && typeof result.url === "string" && /^\/(?!\/)[^\s\\@]*$/.test(result.url)) {
      // Return a Bridge-relative path so requests stay same-origin and carry X-API-Key
      camUrl = `/server${result.url}`;
      log("INFO", `camera.start_monitor got URL: ${camUrl}`);
    } else {
      log("INFO", `camera.start_monitor response: ${JSON.stringify(result)}`);
    }
    sendJsonp(req, res, { ok: true, url: camUrl });
  } catch (e) {
    log("ERROR", `cam_start_monitor error: ${e.message}`);
    sendJsonp(req, res, { error: e.message });
  }
});

router.get("/api/bridge/cam_stop_monitor.js", async (req, res) => {
  if (!hasUpstreamTarget()) {
    sendJsonp(req, res, { error: "no_printer_configured" });
    return;
  }
  try {
    await callMoonrakerJsonRpc("camera.stop_monitor", { domain: "lan" });
    camMonitorActive = false;
    camMonitorLastCall = 0;
    log("INFO", "camera.stop_monitor sent via JSONP endpoint");
    sendJsonp(req, res, { ok: true });
  } catch (e) {
    log("ERROR", `cam_stop_monitor error: ${e.message}`);
    sendJsonp(req, res, { error: e.message });
  }
});

module.exports = router;
