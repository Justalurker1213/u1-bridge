"use strict";
/**
 * Finds BambuStudio and runs its command line (slicing) or its window.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile, spawn } = require("child_process");
const { bambuConfigDirs } = require("../filament_sync");
const { UserError, readZip } = require("./mesh");

const isStopped = () => stopped;
const isWin = process.platform === "win32";
const firstExisting = (list) => list.find((p) => p && fs.existsSync(p)) || null;

function regQuery(args) {
  return new Promise((resolve) => execFile("reg", ["query", ...args], { windowsHide: true, timeout: 8e3 }, (e, out) => resolve(e ? "" : String(out))));
}

let cachedExe;
let child = null; // the command line running now
let stopped = false;

/** Stop the command line (Cancel). */
function stopStudio() {
  stopped = true;
  if (child) child.kill();
}

async function findStudio() {
  if (cachedExe && fs.existsSync(cachedExe)) return cachedExe;
  const set = process.env.BRIDGE_BAMBU_STUDIO;
  if (set) {
    const p = fs.existsSync(set) && fs.statSync(set).isDirectory() ? path.join(set, isWin ? "bambu-studio.exe" : "bambu-studio") : set;
    if (fs.existsSync(p)) return cachedExe = p;
  }
  if (isWin) {
    const roots = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"), "D:\\Program Files", "D:\\"];
    cachedExe = firstExisting(roots.filter(Boolean).map((r) => path.join(r, "Bambu Studio", "bambu-studio.exe")));
    if (!cachedExe) {
      for (const k of ["HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall", "HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall"]) {
        const out = await regQuery([k, "/s", "/f", "Bambu Studio", "/d"]);
        const dirs = [...out.matchAll(/(?:InstallLocation|DisplayIcon|UninstallString)\s+REG_\w+\s+"?([A-Za-z]:\\[^"\r\n]*)/g)].map((m) => /\.exe/i.test(m[1]) ? path.dirname(m[1].replace(/\.exe.*$/i, ".exe")) : m[1].trim());
        cachedExe = firstExisting(dirs.map((d) => path.join(d, "bambu-studio.exe")));
        if (cachedExe) break;
      }
    }
  } else if (process.platform === "darwin") {
    cachedExe = firstExisting(["/Applications/BambuStudio.app/Contents/MacOS/BambuStudio"]);
  } else {
    cachedExe = firstExisting(["/opt/BambuStudio/bin/bambu-studio", "/opt/BambuStudio/bambu-studio", "/usr/bin/bambu-studio", "/usr/local/bin/bambu-studio"]);
  }
  return cachedExe || null;
}

/** The settings folder of the BambuStudio used last (stable or Beta). */
function configDir() {
  const age = (d) => fs.statSync(path.join(d, "BambuStudio.conf")).mtimeMs;
  return bambuConfigDirs().sort((a, b) => age(b) - age(a))[0] || null;
}

function readSelection() {
  const dir = configDir();
  const empty = { machine: "", process: "", filaments: [], colors: [], userFolder: "" };
  if (!dir) return empty;
  try {
    const raw = fs.readFileSync(path.join(dir, "BambuStudio.conf"), "utf8").replace(/^\uFEFF/, "");
    const j = JSON.parse(raw.slice(0, raw.lastIndexOf("}") + 1));
    const p = j.presets || {};
    return {
      machine: p.machine || "",
      process: p.process || "",
      filaments: Array.isArray(p.filaments) ? p.filaments.filter(Boolean) : [],
      colors: typeof p.filament_colors === "string" ? p.filament_colors.split(",") : [],
      userFolder: j.app && j.app.preset_folder || ""
    };
  } catch (_) {
    return empty;
  }
}

function appVersion() {
  try {
    const m = /"version"\s*:\s*"(\d{2}\.\d{2}\.\d{2}\.\d{2})"/.exec(fs.readFileSync(path.join(configDir(), "BambuStudio.conf"), "utf8"));
    if (m) return m[1];
  } catch (_) {}
  return "02.00.00.00";
}

function profileDirs(exe) {
  const list = [];
  const cfg = configDir();
  if (cfg) list.push(path.join(cfg, "system"));
  if (exe) {
    const d = path.dirname(exe);
    list.push(path.join(d, "resources", "profiles"), path.join(d, "..", "resources", "profiles"), path.join(d, "..", "Resources", "profiles"), "/opt/BambuStudio/resources/profiles");
  }
  return list.filter((d) => fs.existsSync(d));
}

async function withTemp(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "u1-assistant-"));
  try {
    return await fn(dir);
  } finally {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (_) {}
  }
}

/** The command line's own texts for these talk about uploading a 3mf; say what to do instead. */
const SAID = {
  "-50": "Nothing on this plate lies fully inside the bed.",
  "-52": "A model hangs over the edge of the bed. Move it and try again.",
  "-63": "Models on this plate are too close together to print one by one. Move them apart and try again.",
  "-64": "Models on this plate overlap. Move them apart and try again.",
  "-101": "The print paths of two models overlap, or run into the prime tower. Move them apart and try again.",
  "-104": "Part of the print falls outside the bed. That can be support, the brim or the prime tower.",
};

/** BambuStudio's command line sometimes crashes at random and works the next time, so crashes are retried. */
async function runStudio(args, dir, timeoutSec = 330) {
  for (let left = 4; ; left--) {
    try {
      return await runOnce(args, dir, timeoutSec);
    } catch (e) {
      if (stopped || !e.crashed || !left) throw e;
    }
  }
}

async function runOnce(args, dir, timeoutSec) {
  if (stopped) throw new UserError("Cancelled");
  const exe = await findStudio();
  if (!exe) throw new UserError("BambuStudio wasn't found on this computer.");
  const resultFile = path.join(dir, "result.json");
  fs.rmSync(resultFile, { force: true });
  const tmp = path.join(dir, "tmp");
  fs.mkdirSync(tmp, { recursive: true });
  const env = { ...process.env, TMP: tmp, TEMP: tmp, TMPDIR: tmp, LC_ALL: "C" };
  const { err, out } = await new Promise((resolve) => {
    child = execFile(
      exe,
      ["--outputdir", dir, ...args],
      { cwd: dir, env, windowsHide: true, timeout: timeoutSec * 1e3, maxBuffer: 64 * 1024 * 1024 },
      (e, stdout, stderr) => resolve({ err: e, out: `${stdout}\n${stderr}` })
    );
  });
  child = null;
  if (stopped) throw new UserError("Cancelled");
  let result = null;
  try {
    result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  } catch (_) {}
  if (err && err.killed) throw new UserError(`BambuStudio took longer than ${timeoutSec} seconds and was stopped`);
  if (!result || result.return_code !== 0) {
    const said = out.split(/\r?\n/).filter((l) => /error|fail|can not|invalid/i.test(l) && !/glfw|Wayland|XDG_|TIMELAPSE/i.test(l)).slice(-3).join(" | ").slice(0, 600);
    const why = result ? `${result.error_string} (code ${result.return_code})` : `it stopped without a result${err && err.code !== undefined ? ` (exit ${err.code})` : ""}`;
    const fail = new UserError(result && SAID[result.return_code] || `BambuStudio couldn't slice this: ${why}`);
    fail.detail = `${why}${said ? `. ${said}` : ""}`; // for the log
    fail.crashed = !result;
    throw fail;
  }
  return result;
}

/** Slice one plate and add up time, filament and support. */
async function sliceProject(file, dir, plate = 0) {
  const result = await runStudio(["--slice", String(plate), "--mstpp", "300", "--export-3mf", "sliced.gcode.3mf", file], dir);
  const zip = readZip(path.join(dir, "sliced.gcode.3mf"), (n) => /^Metadata\/plate_\d+\.gcode$/.test(n));
  const total = { seconds: 0, grams: 0, supportGrams: 0, layers: 0, changes: 0, times: {}, grams_by_feature: {}, warnings: [], plates: (result.sliced_plates || []).length };
  for (const p of result.sliced_plates || []) {
    total.seconds += p.total_predication || 0;
    total.changes += p.filament_change_times || 0;
    for (const f of p.filaments || []) total.grams += f.total_used_g || 0;
    for (const [k, v] of Object.entries(p.feature_type_times || {})) if (k !== "Undefined") total.times[k] = (total.times[k] || 0) + v;
    if (p.warning_message) total.warnings.push(p.warning_message);
  }
  const lengths = {};
  for (const g of Object.values(zip)) {
    const r = readGcode(Buffer.from(g.buffer, g.byteOffset, g.byteLength).toString("latin1"));
    total.layers = Math.max(total.layers, r.layers);
    for (const [k, v] of Object.entries(r.e)) lengths[k] = (lengths[k] || 0) + v;
  }
  const sum = Object.values(lengths).reduce((a, b) => a + b, 0) || 1;
  for (const [k, v] of Object.entries(lengths)) total.grams_by_feature[k] = v / sum * total.grams;
  for (const k of ["Support", "Support interface", "Support transition"]) total.supportGrams += total.grams_by_feature[k] || 0;
  return total;
}

/** Filament length per feature and the layer count, read from the G-code. */
function readGcode(text) {
  const e = {};
  let feature = "Custom", layers = 0, started = false;
  let at = 0;
  while (at < text.length) {
    let end = text.indexOf("\n", at);
    if (end < 0) end = text.length;
    const c = text.charCodeAt(at);
    if (c === 59) {
      const l = text.slice(at, Math.min(end, at + 80)).trim();
      if (l.startsWith("; FEATURE: ")) {
        feature = l.slice(11);
        started = true;
      } else if (l === "; CHANGE_LAYER" || l === ";LAYER_CHANGE") layers++;
    } else if (started && c === 71 && feature !== "Custom") {
      const x = text.indexOf(" E", at);
      if (x > 0 && x < end) {
        const v = parseFloat(text.slice(x + 2, end));
        if (v) e[feature] = (e[feature] || 0) + v;
      }
    }
    at = end + 1;
  }
  return { e, layers };
}

async function openInStudio(file) {
  const exe = await findStudio();
  if (!exe) throw new UserError("BambuStudio wasn't found on this computer.");
  const win = spawn(exe, [file], { detached: true, stdio: "ignore" });
  await new Promise((resolve, reject) => {
    win.once("spawn", resolve);
    win.once("error", (e) => reject(new UserError(`Couldn't start BambuStudio: ${e.message}`)));
  });
  win.unref();
}

module.exports = { findStudio, configDir, readSelection, appVersion, profileDirs, withTemp, runStudio, stopStudio, isStopped, sliceProject, readGcode, openInStudio };
