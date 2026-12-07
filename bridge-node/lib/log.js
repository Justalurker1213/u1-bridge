"use strict";
/** Log to bridge.log (rotated at 10 MB) and keep the last lines for the Debug tab. */
const fs = require("fs");
const { LOG_FILE } = require("./paths");

// Every request is logged, so bridge.log grows without bound on a machine that
// stays up for weeks. Rotate at 10 MB, keeping one previous file (bridge.log.1).
const LOG_MAX_BYTES = 10 * 1024 * 1024;
let logBytes = 0;
function openLogStream() {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > LOG_MAX_BYTES) {
      try { fs.rmSync(`${LOG_FILE}.1`, { force: true }); } catch (_) {}
      fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    }
    logBytes = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE).size : 0;
  } catch (_) {
    logBytes = 0; // rename failed (file locked on Windows) — retry after another 10 MB
  }
  return fs.createWriteStream(LOG_FILE, { flags: "a", encoding: "utf-8" });
}
let logStream = openLogStream();
let logRotating = false;
const logPending = [];
const debugLog = [];
const DEBUG_LOG_MAX = 2000;

function log(level, msg) {
  const ts = new Date().toISOString().replace("T", " ").replace("Z", "");
  const line = `${ts} [${level}] bridge: ${msg}`;
  if (logRotating) {
    logPending.push(line);
  } else {
    logStream.write(line + "\n");
    logBytes += Buffer.byteLength(line) + 1;
    if (logBytes > LOG_MAX_BYTES) {
      // Close first, then rename — Windows cannot rename a file that is open.
      logRotating = true;
      logStream.end(() => {
        logStream = openLogStream();
        logRotating = false;
        for (const l of logPending.splice(0)) logStream.write(l + "\n");
      });
    }
  }
  debugLog.push(line);
  if (debugLog.length > DEBUG_LOG_MAX) debugLog.splice(0, debugLog.length - DEBUG_LOG_MAX);
  if (level === "ERROR") console.error(line);
  else if (level === "WARN") console.warn(line);
  else console.log(line);
}

function closeLog() {
  try { logStream.end(); } catch (_) {}
}

module.exports = { closeLog, openLogStream, debugLog, log };
