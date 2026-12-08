"use strict";
/** Sync loaded filaments into BambuStudio (filament_sync.js). */
const express = require("express");
const filamentSync = require("../filament_sync");
const { log } = require("../lib/log");
const { moonrakerFetch } = require("../lib/printer");

const { requireLocal, sendJsonp } = require("../lib/http");

const router = express.Router();

// ─── Sync loaded filaments into BambuStudio (filament_sync.js) ───
const bambuFilamentSync = new filamentSync.FilamentSync((l, m) => log(l, m));

async function loadedFilamentPlan() {
  const r = await moonrakerFetch("/server/files/config/snapmaker/print_task.json");
  if (!r.ok) throw new Error(`Couldn't read the printer's filament info (HTTP ${r.status})`);
  const task = await r.json();
  const presets = filamentSync.listU1FilamentPresets();
  if (!presets.length) throw new Error("No Snapmaker U1 filament presets found — open BambuStudio once after installing");
  return filamentSync.buildPlan(task, presets);
}

router.get("/api/bridge/filament_sync/preview.js", async (req, res) => {
  try {
    const plan = await loadedFilamentPlan();
    sendJsonp(req, res, { ok: true, plan, bambuRunning: await filamentSync.isBambuRunning(), confFound: filamentSync.bambuConfigDirs().length > 0, ...bambuFilamentSync.status() });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: e.message });
  }
});

router.get("/api/bridge/filament_sync/apply.js", async (req, res) => {
  if (!requireLocal(req, res, "Syncing filaments to BambuStudio")) return;
  try {
    const result = await bambuFilamentSync.request(await loadedFilamentPlan());
    sendJsonp(req, res, { ok: true, ...result });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: e.message });
  }
});

router.get("/api/bridge/filament_sync/cancel.js", (req, res) => {
  if (!requireLocal(req, res, "Cancelling filament sync")) return;
  bambuFilamentSync.cancel();
  sendJsonp(req, res, { ok: true });
});

// ─── Spoolman Endpoints ───
// JSONP (GET .js) like the rest of the WebUI API: BambuStudio's WebView blocks
// fetch/XHR but allows <script> loads. Cross-site use is blocked by requestGuard.

module.exports = router;
