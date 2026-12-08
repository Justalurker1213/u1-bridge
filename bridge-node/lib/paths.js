"use strict";
/** Where things live, the version and the port. */
const fs = require("fs");
const os = require("os");
const path = require("path");

const BRIDGE_VERSION = require("../package.json").version;
// BRIDGE_PORT env override (e.g. running a second local Bridge for testing)
const DEFAULT_PORT = parseInt(process.env.BRIDGE_PORT, 10) || 13628;
const MOONRAKER_TIMEOUT = 10000;

// Cross-platform config directory (Windows: %APPDATA%, Linux: XDG_CONFIG_HOME).
// BRIDGE_CONFIG_DIR env override allows an isolated instance (testing,
// pairs with BRIDGE_PORT) to keep its own bridge_config.json + bridge.log.
const APPDATA_DIR = process.env.BRIDGE_CONFIG_DIR || path.join(
  process.platform === "win32"
    ? (process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"))
    : (process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")),
  "BambuStudio-Bridge"
);
fs.mkdirSync(APPDATA_DIR, { recursive: true });

const CONFIG_FILE = path.join(APPDATA_DIR, "bridge_config.json");
const LOG_FILE = path.join(APPDATA_DIR, "bridge.log");

// Works both from source (bridge-node/lib/paths.js -> parent is bridge-node/)
// and when bundled by esbuild into bridge-node/server.js (__dirname IS bridge-node/).
const BRIDGE_DIR = path.basename(__dirname) === "lib" ? path.resolve(__dirname, "..") : __dirname;
const PROJECT_DIR = path.resolve(BRIDGE_DIR, "..");
const WEB_DIR = fs.existsSync(path.join(BRIDGE_DIR, "web", "webui.html"))
  ? path.join(BRIDGE_DIR, "web")
  : path.join(PROJECT_DIR, "files", "web");

module.exports = { BRIDGE_VERSION, DEFAULT_PORT, MOONRAKER_TIMEOUT, APPDATA_DIR, CONFIG_FILE, LOG_FILE, BRIDGE_DIR, PROJECT_DIR, WEB_DIR };
