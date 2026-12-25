"use strict";
/**
 * Runs queue-helper.ps1 on Windows: it opens BambuStudio's upload queue window
 * once per launch so the first print doesn't freeze it (traps.md #174).
 * Off with "uploadQueueFix": false in bridge_config.json.
 */
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { log } = require("./log");
const { printerConfig } = require("./config");
const { APPDATA_DIR, BRIDGE_DIR } = require("./paths");

let child = null;

/** A Bridge on another port is a second (test) one: only the main one presses keys. */
function shouldRun(platform, config, env) {
  return platform === "win32" && config.uploadQueueFix !== false && !env.BRIDGE_PORT;
}

function startQueueHelper() {
  if (child || !shouldRun(process.platform, printerConfig, process.env)) return;
  const script = path.join(BRIDGE_DIR, "queue-helper.ps1");
  if (!fs.existsSync(script)) return log("WARN", `Upload queue helper missing: ${script}`);
  const powershell = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  // cwd outside the Bridge folder, so a running helper never blocks an update from replacing it
  child = spawn(powershell, [
    "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, "-ParentId", String(process.pid),
  ], { cwd: APPDATA_DIR, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  const forward = (level) => (data) => {
    for (const line of String(data).split(/\r?\n/)) if (line.trim()) log(level, `Upload queue helper: ${line.trim()}`);
  };
  child.stdout.on("data", forward("INFO"));
  child.stderr.on("data", forward("WARN"));
  child.on("error", (e) => { child = null; log("WARN", `Upload queue helper didn't start: ${e.message}`); });
  child.on("exit", (code) => {
    if (child) log("WARN", `Upload queue helper stopped (code ${code}); press Ctrl+J in BambuStudio before the first print`);
    child = null;
  });
}

function stopQueueHelper() {
  const running = child;
  child = null;
  if (running) running.kill();
}

module.exports = { startQueueHelper, stopQueueHelper, shouldRun };
