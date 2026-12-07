"use strict";
/** Debug tab: recent log lines and the log export. */
const express = require("express");
const { BRIDGE_VERSION, LOG_FILE, BRIDGE_DIR, WEB_DIR } = require("../lib/paths");
const { debugLog } = require("../lib/log");
const { printerConfig } = require("../lib/config");

const { sendJsonp } = require("../lib/http");

const router = express.Router();

router.get("/api/bridge/debug/logs", (req, res) => {
  const lines = parseInt(req.query.lines) || 200;
  const level = req.query.level || "";
  let logs = debugLog;
  if (level) logs = logs.filter((l) => l.includes(`[${level}]`));
  res.json({ version: BRIDGE_VERSION, total: debugLog.length, logs: logs.slice(-lines) });
});

router.get("/api/bridge/debug/export", (req, res) => {
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  res.setHeader("Content-Type", "text/plain");
  res.setHeader("Content-Disposition", `attachment; filename="bridge-debug-${ts}.log"`);
  let content = `=== BambuStudio Bridge Debug Export ===\n`;
  content += `Version: ${BRIDGE_VERSION}\n`;
  content += `Time: ${new Date().toISOString()}\n`;
  content += `Connection: ${printerConfig.upstream ? `upstream bridge ${printerConfig.upstream}` : `printer ${printerConfig.host}:${printerConfig.port}`}\n`;
  // Redact secrets — users attach this export to public GitHub issues.
  content += `Config: ${JSON.stringify({ ...printerConfig, apikey: printerConfig.apikey ? "<redacted>" : "" }, null, 2)}\n`;
  content += `Log file: ${LOG_FILE}\n`;
  content += `Web dir: ${WEB_DIR}\n`;
  content += `Bridge dir: ${BRIDGE_DIR}\n\n`;
  content += `=== Recent Logs ===\n`;
  content += debugLog.join("\n");
  res.send(content);
});

router.get("/api/bridge/debug/logs.js", (req, res) => {
  const lines = parseInt(req.query.lines) || 200;
  const level = req.query.level || "";
  let logs = debugLog;
  if (level) logs = logs.filter((l) => l.includes(`[${level}]`));
  sendJsonp(req, res, { version: BRIDGE_VERSION, total: debugLog.length, logs: logs.slice(-lines) });
});

module.exports = router;
