"use strict";
/** Convert tab: BambuStudio G-code to OrcaSlicer layout (gcode_convert.js). */
const express = require("express");
const fs = require("fs");
const fetch = require("node-fetch");
const gcodeConvert = require("../gcode_convert");
const { log } = require("../lib/log");
const { getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("../lib/config");
const { agentFor } = require("../lib/printer");
const { openPathExternally } = require("../lib/system");
const { errMsg, sendJsonp, requireLocal } = require("../lib/http");

const router = express.Router();

// ─── G-code Convert Endpoints (BambuStudio → OrcaSlicer layout, gcode_convert.js) ───
// JSONP (.js) endpoints are reached through the WebUI's bridgeGET helper.
router.get("/api/gcode/list.js", (req, res) => {
  try {
    sendJsonp(req, res, { ok: true, files: gcodeConvert.listGcodeFiles() });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: errMsg(e) });
  }
});

router.get("/api/gcode/read.js", (req, res) => {
  try {
    const gcodeName = req.query.gcode_name;
    if (!gcodeName) throw new Error("gcode_name parameter required");
    const gcodePath = gcodeConvert.getGcodePath(gcodeName);
    if (!gcodePath) throw new Error("G-code not found: " + gcodeName);
    const maxLines = Math.min(parseInt(req.query.max_lines, 10) || 500, 5000);
    const lines = fs.readFileSync(gcodePath, "utf-8").split("\n");
    sendJsonp(req, res, { ok: true, total_lines: lines.length, shown_lines: Math.min(maxLines, lines.length), content: lines.slice(0, maxLines).join("\n") });
  } catch (e) {
    sendJsonp(req, res, { ok: false, error: errMsg(e) });
  }
});

router.post("/api/gcode/upload", async (req, res) => {
  let file;
  try {
    const formidable = require("formidable");
    const form = new formidable.IncomingForm({ maxFileSize: 500 * 1024 * 1024 });
    const [, files] = await form.parse(req);
    file = files.gcode?.[0] || files.file?.[0];
    if (!file) return res.status(400).json({ error: "no_file" });
    const gcodeName = gcodeConvert.saveGcodeFile(file.originalFilename, fs.readFileSync(file.filepath));
    log("INFO", `G-code convert: uploaded ${gcodeName}`);
    res.json({ ok: true, gcode_name: gcodeName });
  } catch (e) {
    log("ERROR", `G-code convert upload error: ${errMsg(e)}`);
    res.status(500).json({ error: errMsg(e) });
  } finally {
    if (file) try { fs.unlinkSync(file.filepath); } catch (_) {}
  }
});

router.get("/api/gcode/convert.js", (req, res) => {
  try {
    const gcodeName = req.query.gcode_name;
    if (!gcodeName) throw new Error("gcode_name parameter required");
    const result = gcodeConvert.convertGcode(gcodeName);
    log("INFO", `G-code converted: ${gcodeName} → ${result.converted_gcode_name}`);
    sendJsonp(req, res, { ok: true, ...result });
  } catch (e) {
    log("ERROR", `G-code convert error: ${errMsg(e)}`);
    sendJsonp(req, res, { ok: false, error: errMsg(e) });
  }
});

router.get("/api/gcode/download", (req, res) => {
  const gcodeName = req.query.gcode_name;
  if (!gcodeName) return res.status(400).json({ ok: false, error: "gcode_name required" });
  const gcodePath = gcodeConvert.getGcodePath(gcodeName);
  if (!gcodePath) return res.status(404).json({ ok: false, error: "File not found" });
  res.download(gcodePath, gcodeName);
});

router.get("/api/gcode/upload_to_printer.js", async (req, res) => {
  try {
    if (!hasUpstreamTarget()) throw new Error("No printer configured");
    const gcodeName = req.query.gcode_name;
    const gcodePath = gcodeConvert.getGcodePath(gcodeName);
    if (!gcodePath) throw new Error("G-code not found: " + gcodeName);
    const FD = require("form-data");
    const formData = new FD();
    formData.append("file", fs.readFileSync(gcodePath), { filename: gcodeName });
    // No timeout for uploads: file size × network speed is uncontrollable (traps.md #148).
    const uploadUrl = `${getBaseUrl()}/server/files/upload`;
    const uploadResp = await fetch(uploadUrl, {
      method: "POST",
      headers: { ...moonrakerHeaders(), ...formData.getHeaders() },
      body: formData,
      agent: agentFor(uploadUrl),
    });
    const respText = await uploadResp.text();
    let respData;
    try { respData = respText ? JSON.parse(respText) : {}; } catch (_) { respData = { error: respText.slice(0, 200) }; }
    if (uploadResp.status !== 200 && uploadResp.status !== 201) {
      throw new Error(`Upload failed: ${uploadResp.status} ${JSON.stringify(respData)}`);
    }
    const uploadedPath = respData?.result?.item?.path || gcodeName;
    log("INFO", `G-code convert: uploaded to printer: ${uploadedPath}`);
    sendJsonp(req, res, { ok: true, path: uploadedPath });
  } catch (e) {
    log("ERROR", `G-code upload_to_printer error: ${errMsg(e)}`);
    sendJsonp(req, res, { ok: false, error: errMsg(e) });
  }
});

router.get("/api/gcode/open_folder.js", async (req, res) => {
  if (!requireLocal(req, res, "Opening the G-code folder")) return;
  const gcodeDir = gcodeConvert.GCODE_DIR();
  fs.mkdirSync(gcodeDir, { recursive: true });
  const err = await openPathExternally(gcodeDir);
  // Windows explorer returns a non-zero exit code even on success
  if (err && process.platform !== "win32") {
    log("WARN", `open_folder failed: ${err.message}`);
    return sendJsonp(req, res, { ok: false, error: err.message });
  }
  sendJsonp(req, res, { ok: true, path: gcodeDir });
});

module.exports = router;
