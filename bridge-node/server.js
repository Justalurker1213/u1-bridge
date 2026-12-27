"use strict";
/**
 * U1 Bridge: lets BambuStudio print to a Snapmaker U1 and serves the Device
 * tab. This file only starts things; see lib/ (shared pieces) and routes/
 * (HTTP endpoints, one file per area). docs/DEVELOPMENT.md has the overview.
 */
const express = require("express");
const http = require("http");
const path = require("path");
const compression = require("compression");
const { requestGuard, isSafeJsonpCallback } = require("./security");
const gcodeConvert = require("./gcode_convert");
const { BRIDGE_VERSION, DEFAULT_PORT, APPDATA_DIR, CONFIG_FILE, WEB_DIR } = require("./lib/paths");
const { log, closeLog } = require("./lib/log");
const { printerConfig, loadConfig, saveConfig, hasUpstreamTarget } = require("./lib/config");
const { closeRpcSocket } = require("./lib/printer");
const { spoolTracker } = require("./lib/spool_tracker");
const { attachWebSocket, closeAllClientSockets } = require("./lib/websocket");
const { startQueueHelper, stopQueueHelper } = require("./lib/queue_helper");
const updateRoutes = require("./routes/update");

process.on("exit", () => closeLog());

const app = express();
app.set("etag", false);
// Block cross-site browser requests and DNS-rebinding Host names (security.js).
// Runs before body parsing and every route: state-changing endpoints are plain
// GETs (JSONP), so method-based CSRF protection would not cover them.
app.use(requestGuard(() => printerConfig.allowedHosts, log));
// JSONP callback names are echoed into JavaScript; only plain identifiers.
app.use((req, res, next) => {
  if (req.query.cb !== undefined && !isSafeJsonpCallback(req.query.cb)) {
    return res.status(400).type("text/plain").send("Bad callback name");
  }
  next();
});
// Gzip responses >=1KB for clients that send accept-encoding. Already-compressed
// payloads (JPEG snapshots, zips) are skipped by the content-type filter. JSONP
// requests (cb= param, loaded via <script> tag) are excluded — some legacy
// WebViews don't gunzip script responses.
app.use(compression({
  threshold: 1024,
  filter: (req, res) => {
    if (req.query && req.query.cb !== undefined) return false;
    return compression.filter(req, res);
  },
}));
app.use(express.raw({ type: ["application/octet-stream", "application/x-gcode"], limit: "500mb" }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.text({ type: "text/plain" }));

app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
  res.setHeader("Pragma", "no-cache");
  log("INFO", `>>> ${req.method} ${req.path} from ${req.ip}`);
  next();
});


// Routes, in order: the printer catch-all (routes/moonraker) must stay last.
app.use(require("./routes/pages"));
app.use(require("./routes/connection"));
app.use(require("./routes/debug"));
app.use(require("./routes/print"));
app.use(updateRoutes);
app.use(require("./routes/camera"));
app.use(require("./routes/filament_sync"));
app.use(require("./routes/spoolman"));
app.use(require("./routes/gcode"));
app.use(require("./routes/assistant"));
app.use(require("./routes/moonraker"));

loadConfig();
// Existing installs keep their converted files in the old ai-lab/gcode folder.
gcodeConvert.setDataDir(path.join(APPDATA_DIR, "ai-lab"));
gcodeConvert.setLogFn(log);
if (spoolTracker.config().enabled) {
  spoolTracker.start();
  log("INFO", `Spoolman tracking enabled → ${spoolTracker.config().url}`);
}
log("INFO", `BambuStudio Bridge v${BRIDGE_VERSION} starting on port ${DEFAULT_PORT}`);
// Look for a new release shortly after start and every 6 hours (About shows a dot)
setTimeout(() => updateRoutes.updater.check().catch(() => {}), 20000).unref();
setInterval(() => updateRoutes.updater.check().catch(() => {}), 6 * 60 * 60 * 1000).unref();
log("INFO", `Web dir: ${WEB_DIR}`);
log("INFO", `Config: ${CONFIG_FILE}`);

async function autoDetectPrinter() {
  if (hasUpstreamTarget()) return;
  log("INFO", "No printer configured, starting auto-detection...");
  try {
    const { Bonjour } = require("bonjour-service");
    const bonjour = new Bonjour();
    const found = [];
    return new Promise((resolve) => {
      const browser = bonjour.find({ type: "snapmaker" }, (service) => {
        const ip = service.addresses?.[0] || service.referer?.address || "";
        if (ip) {
          found.push({ name: service.name, ip });
          log("INFO", `Found printer: ${service.name} at ${ip} (mDNS port ${service.port}, using HTTP port 80)`);
        }
      });
      setTimeout(() => {
        browser.stop();
        bonjour.destroy();
        if (found.length > 0) {
          printerConfig.host = found[0].ip;
          printerConfig.port = 80;
          printerConfig.mode = "webui";
          saveConfig();
          log("INFO", `Auto-detected printer: ${found[0].ip}:80`);
        } else {
          log("INFO", "No printer found via mDNS auto-detection");
        }
        resolve();
      }, 5000);
    });
  } catch (e) {
    log("WARN", `mDNS auto-detection unavailable: ${e.message}`);
  }
}

const server = http.createServer(app);
const wss = attachWebSocket(server);

let shuttingDown = false;
function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("INFO", `Bridge shutting down (${signal})`);
  try { stopQueueHelper(); } catch (_) {}
  try { spoolTracker.stop(); } catch (_) {}
  try { closeRpcSocket("Bridge shutting down"); } catch (_) {}
  try { closeAllClientSockets(1001, "bridge_shutdown"); } catch (_) {}
  try { wss.close(); } catch (_) {}
  try {
    server.close(() => {
      closeLog();
      process.exit(exitCode);
    });
  } catch (_) {
    closeLog();
    process.exit(exitCode);
  }
  setTimeout(() => {
    closeLog();
    process.exit(exitCode);
  }, 3000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT", 0));
process.on("SIGTERM", () => shutdown("SIGTERM", 0));
process.on("uncaughtException", (err) => {
  log("ERROR", `Uncaught exception (exiting for clean restart): ${err.message}\n${err.stack}`);
  shutdown("uncaughtException", 1);
});
process.on("unhandledRejection", (reason) => {
  log("ERROR", `Unhandled rejection: ${reason instanceof Error ? `${reason.message}\n${reason.stack}` : String(reason)}`);
});

server.listen(DEFAULT_PORT, "127.0.0.1", async () => {
  log("INFO", `Server listening on http://127.0.0.1:${DEFAULT_PORT}`);
  startQueueHelper();
  await autoDetectPrinter();
});
