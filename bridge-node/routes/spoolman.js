"use strict";
/** Spoolman settings, spool assignment and the Spools page. */
const express = require("express");
const fs = require("fs");
const path = require("path");
const spoolman = require("../spoolman");
const { WEB_DIR } = require("../lib/paths");
const { log } = require("../lib/log");
const { saveConfig } = require("../lib/config");
const { spoolTracker } = require("../lib/spool_tracker");

const { sendJsonp } = require("../lib/http");

const router = express.Router();


router.get("/spoolman", (req, res) => {
  const p = path.join(WEB_DIR, "spoolman.html");
  if (fs.existsSync(p)) return res.sendFile(p, { dotfiles: "allow" });
  res.status(404).send("spoolman.html not found — re-run the installer");
});

router.get("/api/bridge/spoolman/status.js", (req, res) => {
  sendJsonp(req, res, spoolTracker.status());
});

// ?url=&enabled=1&autoTrack=1&force=0 (each optional)
router.get("/api/bridge/spoolman/config.js", (req, res) => {
  const q = req.query;
  const cfg = spoolTracker.config();
  if (q.url !== undefined) {
    const url = String(q.url).trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\//i.test(url)) return sendJsonp(req, res, { error: "URL must start with http:// or https://" });
    cfg.url = url;
  }
  const flag = (v) => v === "1" || v === "true";
  if (q.enabled !== undefined) cfg.enabled = flag(q.enabled);
  if (q.autoTrack !== undefined) cfg.autoTrack = flag(q.autoTrack);
  if (q.autoMatch !== undefined) cfg.autoMatch = flag(q.autoMatch);
  if (q.force !== undefined) cfg.force = flag(q.force);
  saveConfig();
  if (cfg.enabled) spoolTracker.start();
  else spoolTracker.stop();
  log("INFO", `Spoolman config saved: enabled=${cfg.enabled} url=${cfg.url}`);
  sendJsonp(req, res, spoolTracker.status());
});

// ?tool=0-15&spool_id=<id or empty to clear>
router.get("/api/bridge/spoolman/assign.js", (req, res) => {
  const tool = Number(req.query.tool);
  if (!Number.isInteger(tool) || tool < 0 || tool > 15) return sendJsonp(req, res, { error: "tool must be 0-15" });
  const raw = req.query.spool_id;
  const id = raw === undefined || raw === "" ? null : Number(raw);
  if (id !== null && !(Number.isInteger(id) && id > 0)) return sendJsonp(req, res, { error: "spool_id must be a positive integer" });
  const cfg = spoolTracker.config();
  cfg.tools = { ...(cfg.tools || {}) };
  if (id === null) delete cfg.tools[tool];
  else cfg.tools[tool] = id;
  delete spoolTracker.state.autoAssigned[tool]; // picked by hand
  spoolTracker._save();
  saveConfig();
  log("INFO", `Spoolman: toolhead ${tool + 1} → ${id === null ? "none" : `spool #${id}`}`);
  sendJsonp(req, res, spoolTracker.status());
});

router.get("/api/bridge/spoolman/spools.js", async (req, res) => {
  try {
    const spools = await spoolTracker.client().listSpools();
    sendJsonp(req, res, { spools: (spools || []).map(spoolman.summarizeSpool) });
  } catch (e) {
    sendJsonp(req, res, { error: e.message });
  }
});

router.get("/api/bridge/spoolman/test.js", async (req, res) => {
  try {
    const url = req.query.url ? String(req.query.url).trim() : spoolTracker.config().url;
    const info = await new spoolman.SpoolmanClient(url).info();
    sendJsonp(req, res, { ok: true, version: info && info.version });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: e.message });
  }
});

// Re-match every toolhead to the spool matching what the printer reports as loaded
router.get("/api/bridge/spoolman/match.js", async (req, res) => {
  try {
    const r = await spoolTracker.syncFromPrinter(true);
    sendJsonp(req, res, { ...spoolTracker.status(), changed: r.changed, loaded: r.loaded });
  } catch (e) {
    sendJsonp(req, res, { error: e.message });
  }
});

router.get("/api/bridge/spoolman/clear_job.js", (req, res) => {
  spoolTracker.state.job = null;
  spoolTracker._save();
  sendJsonp(req, res, spoolTracker.status());
});

module.exports = router;
