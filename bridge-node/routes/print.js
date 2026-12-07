"use strict";
/** Printing: slicer uploads, the pending print, Confirm Print, build plates, the filament plan. */
const express = require("express");
const fs = require("fs");
const fetch = require("node-fetch");
const spoolman = require("../spoolman");
const plate = require("../plate");
const filamentTemps = require("../filament_temps");
const { isLocalRequest } = require("../netUtils");
const { progressStream } = require("../upload_status");
const { log } = require("../lib/log");
const { printerConfig, getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("../lib/config");
const { agentFor } = require("../lib/printer");
const { notifyWebui } = require("../lib/events");
const { spoolTracker } = require("../lib/spool_tracker");
const { uploadStatus, startPrintWithOptions, cacheGcode, getPrinterGcode, patchGcodeLayout, pending } = require("../lib/print_jobs");
const { proxyToMoonraker, sendJsonp } = require("../lib/http");

const router = express.Router();

router.get("/api/bridge/pending_print", (req, res) => {
  res.json({ filename: pending.file, upload: uploadStatus.snapshot() });
});

router.get("/api/bridge/pending_print.js", (req, res) => {
  sendJsonp(req, res, { filename: pending.file, upload: uploadStatus.snapshot() });
});

router.get("/api/bridge/confirm_print.js", async (req, res) => {
  if (!pending.file) {
    sendJsonp(req, res, { error: "no_pending_print" });
    return;
  }
  const filename = pending.file;
  pending.file = "";
  try {
    const result = await startPrintWithOptions(filename, req.query, "confirm_print");
    sendJsonp(req, res, { started: true, filename, result });
  } catch (e) {
    log("ERROR", `confirm_print error: ${e.message}`);
    sendJsonp(req, res, { error: e.message });
  }
});

router.get("/api/bridge/start_print.js", async (req, res) => {
  const filePath = req.query.path;
  if (!filePath) {
    sendJsonp(req, res, { error: "path_required" });
    return;
  }
  try {
    const result = await startPrintWithOptions(filePath, req.query, "start_print");
    sendJsonp(req, res, { started: true, path: filePath, result });
  } catch (e) {
    log("ERROR", `start_print error: ${e.message}`);
    sendJsonp(req, res, { error: e.message });
  }
});

router.get("/api/bridge/cancel_pending.js", (req, res) => {
  pending.file = "";
  sendJsonp(req, res, { cancelled: true });
});

async function handleUploadWithConfirm(req, res) {
  if (!hasUpstreamTarget()) return res.status(400).json({ error: "no_printer_configured" });

  const contentType = req.headers["content-type"] || "";
  log("INFO", `Upload request: content_type=${contentType}`);

  if (!contentType.includes("multipart")) {
    return proxyToMoonraker(req, res, "/api/files/local");
  }

  let uploadedFiles = null;
  const upload = uploadStatus.start({ total: parseInt(req.headers["content-length"], 10) || 0 });
  try {
    const formidable = require("formidable");
    const form = new formidable.IncomingForm({ maxFileSize: 500 * 1024 * 1024 });
    form.on("fileBegin", (_name, f) => {
      if (f && f.originalFilename) upload.update({ filename: f.originalFilename });
    });
    form.on("progress", (received, expected) => upload.update({ received, total: expected || 0 }));
    const [fields, files] = await new Promise((resolve, reject) => {
      form.parse(req, (err, fields, files) => {
        if (err) reject(err);
        else resolve([fields, files]);
      });
    });
    uploadedFiles = files;

    const file = files.gcode?.[0] || files.file?.[0];
    if (!file) {
      log("WARN", `Upload has no file field, available keys: ${Object.keys(files).join(",")}`);
      upload.finish("failed", { error: "No file in upload" });
      return res.status(400).json({ error: "no_file_field" });
    }

    const printFlag = String(fields.print?.[0] || "false").toLowerCase() === "true";
    log("INFO", `Upload file: ${file.originalFilename}, print_flag=${printFlag}`);
    upload.update({ stage: "processing", filename: file.originalFilename, print: printFlag });

    let fileContent = fs.readFileSync(file.filepath);
    const isGcode = /\.gcode$/i.test(file.originalFilename);
    if (isGcode) {
      const patched = patchGcodeLayout(fileContent.toString("utf-8"));
      if (patched) {
        fileContent = Buffer.from(patched, "utf-8");
        log("INFO", `G-code layout patched: CONFIG_BLOCK moved to end for ${file.originalFilename}`);
      }
    }
    const FD = require("form-data");
    // No timeout for uploads: file size × network speed is uncontrollable.
    // Moonraker offline → TCP fails fast; Moonraker slow → must wait for large files.
    // Fixed timeout caused regression on large G-code (traps.md #148).
    // v5.47.0: retry once on transient network errors (cross-Tailscale
    // cascade makes ECONNRESET/ETIMEDOUT plausible); a form-data stream can
    // only be consumed once, so the body is rebuilt per attempt. Moonraker
    // upload is idempotent (same filename overwrites), so a retry is safe.
    const uploadUrl = `${getBaseUrl()}/server/files/upload`;
    upload.update({ stage: "uploading", received: 0, total: fileContent.length });
    const buildUpload = () => {
      const formData = new FD();
      const body = progressStream(fileContent, (sent, total) => upload.update({ received: sent, total }));
      formData.append("file", body, { filename: file.originalFilename, knownLength: fileContent.length });
      return { formData, headers: { ...moonrakerHeaders(), ...formData.getHeaders() } };
    };
    let uploadResp;
    for (let attempt = 0; ; attempt++) {
      try {
        const { formData, headers } = buildUpload();
        uploadResp = await fetch(uploadUrl, { method: "POST", headers, body: formData, agent: agentFor(uploadUrl) });
        break;
      } catch (e) {
        const retriable = ["ECONNRESET", "ETIMEDOUT", "EPIPE", "ECONNREFUSED", "EAI_AGAIN"].includes(e.code) || e.type === "system";
        if (attempt >= 1 || !retriable) throw e;
        log("WARN", `Upload attempt 1 failed (${e.code || e.message}), retrying once in 2s...`);
        await new Promise((r) => setTimeout(r, 2000));
      }
    }

    const respData = await uploadResp.json();
    log("INFO", `Moonraker upload: status=${uploadResp.status}`);

    if (uploadResp.status === 200 || uploadResp.status === 201) {
      const uploadedPath = respData?.result?.item?.path || file.originalFilename || "";
      log("INFO", `Uploaded: ${uploadedPath}, print_flag=${printFlag}`);
      upload.finish("done", { path: uploadedPath, received: fileContent.length, total: fileContent.length });
      if (isGcode) cacheGcode(uploadedPath, fileContent);
      // We already hold the G-code in memory — compute per-tool usage now so
      // Spoolman tracking doesn't need to download it back from the printer.
      if (isGcode && spoolTracker.config().enabled) {
        try {
          spoolTracker.rememberUsage(uploadedPath, spoolman.parseToolUsage(fileContent.toString("utf-8")));
        } catch (e) {
          log("WARN", `Spoolman usage parse failed: ${e.message}`);
        }
      }

      if (printFlag && uploadedPath) {
        pending.file = uploadedPath;
        notifyWebui("pending_print", { filename: uploadedPath });

        // Confirmation happens in the Device tab's Confirm Print dialog (this
        // computer's or a remote one's): the pending print is announced to every
        // WebUI client and the first to confirm starts it. Requests proxied by
        // `tailscale serve` carry X-Forwarded-For with the real client (traps.md #155).
        const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
        log("INFO", `Pending print ${uploadedPath} from ${isLocalRequest(req) ? "this computer" : xff || req.socket.remoteAddress}, awaiting confirmation in the Device tab`);
      }

      return res.status(uploadResp.status).json({
        files: [{ name: file.originalFilename, path: uploadedPath, origin: "local" }],
        done: 1,
      });
    }

    upload.finish("failed", { error: `Printer rejected upload (HTTP ${uploadResp.status})` });
    return res.status(uploadResp.status).json(respData);
  } catch (e) {
    log("ERROR", `Upload parse error: ${e.message}`);
    upload.finish("failed", { error: e.message });
    return res.status(500).json({ error: `Upload failed: ${e.message}` });
  } finally {
    // Clean up formidable temp files — iterate all fields (file, gcode, etc.)
    try {
      if (uploadedFiles && typeof uploadedFiles === "object") {
        for (const key of Object.keys(uploadedFiles)) {
          const val = uploadedFiles[key];
          const arr = Array.isArray(val) ? val : [val];
          for (const f of arr) {
            if (f && f.filepath && fs.existsSync(f.filepath)) {
              try { fs.unlinkSync(f.filepath); } catch (_) {}
            }
          }
        }
      }
    } catch (_) {}
  }
}

// ─── Build plate ───
function defaultPlateFor(opts) {
  const ok = (id) => opts.plates.some((p) => p.id === id && p.available);
  if (printerConfig.plateType && ok(printerConfig.plateType)) return printerConfig.plateType;
  return ok(opts.current) ? opts.current : (opts.plates.find((p) => p.available) || {}).id;
}

// ?filename=<path on printer> -> { current, default, plates: [{ id, name, available, bedTemp }] }
router.get("/api/bridge/plate_options.js", async (req, res) => {
  try {
    if (!req.query.filename) throw new Error("filename required");
    const opts = plate.plateOptions((await getPrinterGcode(String(req.query.filename))).toString("utf-8"));
    sendJsonp(req, res, { ok: true, ...opts, default: defaultPlateFor(opts) });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: e.message });
  }
});

// What the print dialog needs: the slicer filaments the G-code really uses
// (from the file itself — Moonraker's metadata may not be parsed yet right
// after an upload, traps.md #168) and each toolhead's Spoolman temperatures.
router.get("/api/bridge/print_plan.js", async (req, res) => {
  try {
    if (!req.query.filename) throw new Error("filename required");
    const text = (await getPrinterGcode(String(req.query.filename))).toString("utf-8");
    const fplan = filamentTemps.filamentPlan(text);
    const sm = spoolTracker.config();
    let temps = {};
    let spoolError = null;
    if (sm.enabled && sm.url) {
      try { temps = await spoolTracker.toolTemps([0, 1, 2, 3]); } catch (e) { spoolError = e.message; }
    }
    sendJsonp(req, res, { ok: true, ...fplan, spoolman: { enabled: !!(sm.enabled && sm.url), tools: temps, error: spoolError } });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: e.message });
  }
});

router.post("/api/files/local", handleUploadWithConfirm);

module.exports = router;
