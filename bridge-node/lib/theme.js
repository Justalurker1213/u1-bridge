"use strict";
/**
 * Light/dark theme for the WebUI pages (Device tab, Convert tab, Spools).
 *
 * By default the pages follow BambuStudio's Dark Mode (BambuStudio.conf,
 * see filament_sync.readBambuTheme). The top-bar toggle saves a choice in
 * bridge_config.json (`theme`: "dark" | "light"); picking the same theme
 * BambuStudio uses saves "auto" instead, so the pages follow BambuStudio again.
 */
const { readBambuTheme } = require("../filament_sync");
const { printerConfig, saveConfig } = require("./config");

const CHOICES = ["auto", "dark", "light"];

/** The saved choice: "auto" (follow BambuStudio), "dark" or "light". */
function themePref() {
  const t = printerConfig.theme;
  return t === "dark" || t === "light" ? t : "auto";
}

/** The theme to render: "dark", "light", or "" (unknown, the page uses the OS setting). */
function currentTheme() {
  const pref = themePref();
  return pref === "auto" ? readBambuTheme() : pref;
}

/** Save a choice; returns the stored preference. */
function setThemePref(choice) {
  if (!CHOICES.includes(choice)) throw new Error("theme must be auto, dark or light");
  const pref = choice !== "auto" && choice === readBambuTheme() ? "auto" : choice;
  if (themePref() !== pref) {
    printerConfig.theme = pref;
    saveConfig();
  }
  return pref;
}

module.exports = { themePref, currentTheme, setThemePref };
