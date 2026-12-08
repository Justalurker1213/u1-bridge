"use strict";
/** Check for updates / Update now (updater.js, update-helper.ps1/.sh). */
const express = require("express");
const os = require("os");
const { spawn } = require("child_process");
const { Updater } = require("../updater");
const { isLocalRequest } = require("../netUtils");
const { BRIDGE_VERSION, DEFAULT_PORT, APPDATA_DIR, BRIDGE_DIR } = require("../lib/paths");
const { log } = require("../lib/log");
const { fetchWithTimeout } = require("../lib/printer");
const { sendJsonp } = require("../lib/http");

const router = express.Router();

// ── Self-update (About tab; updater.js, update-helper.ps1/.sh, traps.md #169) ──

/** Start the helper that installs the unpacked release and outlives this process. */
function launchUpdateHelper(plan) {
  return new Promise((resolve, reject) => {
    if (plan.platform === "win32") {
      if (!/^\d+\.\d+\.\d+$/.test(String(plan.version || ""))) {
        return reject(new Error(`Invalid update version: ${plan.version}`));
      }
      // Elevated (UAC) because the profiles and Bridge live under Program Files,
      // and hidden: the helper closes and reopens BambuStudio by itself and
      // never asks anything (traps.md #172). Start-Process returns once the
      // prompt is answered and throws if declined.
      const q = (v) => `"${v}"`; // paths can't contain double quotes on Windows
      const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", q(plan.helper),
        "-PkgDir", q(plan.pkgDir), "-StatusFile", q(plan.statusFile), "-Version", q(plan.version)];
      if (plan.bambuDir) args.push("-BambuDir", q(plan.bambuDir));
      const argList = args.join(" ").replace(/'/g, "''");
      const script = `try { Start-Process -FilePath 'powershell.exe' -Verb RunAs -WindowStyle Hidden -ArgumentList '${argList}' -ErrorAction Stop; exit 0 } ` +
        `catch { [Console]::Error.WriteLine($_.Exception.Message); exit 5 }`;
      const ps = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")], { windowsHide: true });
      let err = "";
      ps.stderr.on("data", (d) => { err += d; });
      ps.on("error", reject);
      ps.on("exit", (code) => {
        if (code === 0) return resolve();
        reject(new Error(/cancel/i.test(err)
          ? "Update cancelled: the Windows permission prompt was declined"
          : `Couldn't start the updater: ${err.trim() || `exit code ${code}`}`));
      });
      return;
    }

    const env = {
      UPD_PKG_DIR: plan.pkgDir, UPD_BRIDGE_DIR: plan.bridgeDir, UPD_STATUS_FILE: plan.statusFile,
      UPD_VERSION: plan.version, UPD_PORT: String(DEFAULT_PORT), UPD_NODE: process.execPath, UPD_OLD_PID: String(process.pid),
    };
    if (process.env.INVOCATION_ID) {
      // Under systemd, `systemctl --user stop` kills everything in our unit, so the
      // helper runs as its own transient unit.
      const setenv = Object.entries({ ...env, PATH: process.env.PATH || "/usr/bin:/bin", HOME: os.homedir() })
        .map(([k, v]) => `--setenv=${k}=${v}`);
      const sr = spawn("systemd-run", ["--user", "--collect", "--quiet", `--unit=bambustudio-bridge-update-${Date.now()}`,
        ...setenv, "/bin/bash", plan.helper], { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      sr.stderr.on("data", (d) => { err += d; });
      sr.on("error", (e) => reject(new Error(`systemd-run not available (${e.message}); run reinstall.sh from the ZIP instead`)));
      sr.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`systemd-run failed: ${err.trim() || `exit code ${code}`}`))));
      return;
    }
    const child = spawn("/bin/bash", [plan.helper], { detached: true, stdio: "ignore", env: { ...process.env, ...env } });
    child.on("error", reject);
    child.unref();
    setTimeout(resolve, 100);
  });
}

const updater = new Updater({
  currentVersion: BRIDGE_VERSION,
  bridgeDir: BRIDGE_DIR,
  configDir: APPDATA_DIR,
  // 10 s for the release list, 2 min to start the ZIP download
  fetch: (url, opts) => fetchWithTimeout(url, opts, url.startsWith("https://api.github.com/") ? 10000 : 120000),
  launch: launchUpdateHelper,
  log,
});

// ?force=1 bypasses the 30-minute cache (the "Check for updates" button)
router.get("/api/bridge/check_update.js", async (req, res) => {
  const info = await updater.check({ force: req.query.force === "1" });
  sendJsonp(req, res, { ...info, local: isLocalRequest(req) });
});

router.get("/api/bridge/update_status.js", (req, res) => {
  sendJsonp(req, res, { current: BRIDGE_VERSION, update: updater.status(), lastResult: updater.result() });
});

// Installs software, so only from this computer (not over Tailscale/LAN or a
// reverse proxy); the cross-site guard (security.js) already applies.
router.get("/api/bridge/update_start.js", async (req, res) => {
  if (!isLocalRequest(req)) {
    return sendJsonp(req, res, { error: "Updates can only be started on the computer the Bridge runs on" });
  }
  try {
    log("INFO", "Update requested via WebUI");
    const update = await updater.start();
    sendJsonp(req, res, { ok: true, update });
  } catch (e) {
    sendJsonp(req, res, { error: e.message, update: updater.status() });
  }
});

module.exports = router;

module.exports.updater = updater;
