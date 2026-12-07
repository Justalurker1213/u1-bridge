"use strict";
/** The Spoolman usage tracker (spoolman.js) wired to this Bridge. */
const path = require("path");
const spoolman = require("../spoolman");
const { MOONRAKER_TIMEOUT, APPDATA_DIR } = require("./paths");
const { log } = require("./log");
const { printerConfig, saveConfig, getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("./config");
const { fetchWithTimeout } = require("./printer");

// ── Spoolman filament tracking (see spoolman.js) ──
const spoolTracker = new spoolman.SpoolmanTracker({
  getConfig: () => {
    if (!printerConfig.spoolman || typeof printerConfig.spoolman !== "object") printerConfig.spoolman = {};
    return printerConfig.spoolman;
  },
  saveConfig: () => saveConfig(),
  stateFile: path.join(APPDATA_DIR, "spoolman_state.json"),
  moonrakerFetch: (urlPath, options = {}, timeoutMs) => {
    const baseUrl = getBaseUrl();
    if (!baseUrl) return Promise.reject(new Error("No printer configured"));
    const headers = { ...moonrakerHeaders(), ...(options.headers || {}) };
    return fetchWithTimeout(`${baseUrl}${urlPath}`, { ...options, headers }, timeoutMs || MOONRAKER_TIMEOUT);
  },
  hasPrinter: () => hasUpstreamTarget(),
  log: (level, msg) => log(level, msg),
});

module.exports = { spoolTracker };
