"use strict";
/**
 * Assistant page (lib/assistant.js, files/web/js/assistant.js). Everything here
 * reads files or starts programs on this computer, so all of it is local-only.
 */
const express = require("express");
const { isLocalRequest } = require("../netUtils");
const { log } = require("../lib/log");
const { errMsg, sendJsonp, requireLocal } = require("../lib/http");
const assistant = require("../lib/assistant");
const { UserError } = require("../slicer/mesh");
const { Presets } = require("../slicer/presets");
const { createFilament } = require("../slicer/filament");

const router = express.Router();

/** A local-only JSONP endpoint; problems come back as { ok: false, error }. */
function endpoint(name, fn) {
  router.get(`/api/bridge/assistant/${name}.js`, async (req, res) => {
    if (!requireLocal(req, res, "The Assistant")) return;
    try {
      sendJsonp(req, res, { ok: true, ...await fn(req.query) });
    } catch (e) {
      if (!(e instanceof UserError)) log("ERROR", `Assistant ${name}: ${e.stack || errMsg(e)}`);
      sendJsonp(req, res, { ok: false, error: errMsg(e) });
    }
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch (_) { throw new UserError("Bad request"); }
}

endpoint("status", () => assistant.status());
endpoint("job", () => ({ job: assistant.publicJob() }));
endpoint("start", (q) => ({ job: assistant.start(String(q.kind), parseJson(q.args), q.stamp ? String(q.stamp) : "") }));
endpoint("cancel", () => { assistant.cancel(); return { job: assistant.publicJob() }; });

router.get("/api/bridge/assistant/picture", (req, res) => {
  if (!isLocalRequest(req)) return res.status(403).end();
  const png = assistant.picture(parseInt(req.query.id, 10), parseInt(req.query.n, 10));
  if (!png) return res.status(404).end();
  res.type("png").send(png);
});

// ─── Filament profiles ───
const FILAMENT_FIELDS = {
  nozzle: ["nozzle_temperature"],
  nozzle_first: ["nozzle_temperature_initial_layer"],
  // The textured and smooth PEI plates; Confirm Print picks between them
  bed: ["textured_plate_temp", "textured_plate_temp_initial_layer", "hot_plate_temp", "hot_plate_temp_initial_layer"],
  flow: ["filament_flow_ratio"],
  max_flow: ["filament_max_volumetric_speed"],
};

/** The printer selected in BambuStudio: the open plate knows it best, the settings file lags behind. */
function currentPrinter(presets) {
  let plate = null;
  try { plate = assistant.plateStatus(); } catch (_) {}
  const name = (plate && plate.printer) || presets.selection.machine;
  if (!name) throw new UserError("Select a printer in BambuStudio first.");
  return name;
}

endpoint("filaments", async () => {
  const presets = await Presets.load();
  const printer = currentPrinter(presets);
  return {
    printer,
    filaments: presets.compatible("filament", printer).map((name) => {
      const { values, isUser } = presets.resolve("filament", name);
      const now = Object.fromEntries(Object.entries(FILAMENT_FIELDS).map(([f, [k]]) => [f, String([].concat(values[k] ?? "")[0])]));
      return { name, yours: isUser, type: String([].concat(values.filament_type ?? "")[0]), now };
    }),
  };
});

endpoint("make_filament", async (q) => {
  const presets = await Presets.load();
  const base = String(q.base || "");
  if (!presets.compatible("filament", currentPrinter(presets)).includes(base)) throw new UserError("Pick a profile to start from.");
  const settings = {};
  for (const [field, keys] of Object.entries(FILAMENT_FIELDS)) {
    if (typeof q[field] === "string" && q[field].trim()) for (const k of keys) settings[k] = q[field].trim();
  }
  const made = createFilament(presets, { name: String(q.name || ""), basedOn: base, settings, vendor: String(q.vendor || "").trim().slice(0, 60) });
  log("INFO", `Assistant: new filament profile ${made.file}`);
  return { name: made.name, basedOn: made.basedOn };
});

module.exports = router;
