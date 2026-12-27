"use strict";
/**
 * The Assistant page's work: checks the model on BambuStudio's open plate,
 * compares orientations and slices. One job runs at a time, in a worker thread
 * (assistant-worker.js). Jobs work on a snapshot of the plate, so the results
 * belong together even when the plate changes meanwhile.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Worker } = require("worker_threads");
const { UserError } = require("../slicer/mesh");
const { findPlate, describePlate, savePlate } = require("../slicer/open_plate");
const { findStudio, configDir } = require("../slicer/studio");
const { SUGGESTED } = require("../slicer/advice");
const { cleanValue, DEFS } = require("../slicer/settings");
const { APPDATA_DIR, BRIDGE_DIR } = require("./paths");
const { log } = require("./log");

const SNAPSHOTS = path.join(APPDATA_DIR, "assistant");
const KINDS = ["check", "orient", "compare", "project"];
const GOALS = ["clean", "strong", "fast"];

let job = null;           // the running or last job
let nextId = Date.now();  // unique across restarts, so an open page never mixes up jobs
const pictures = new Map(); // job id -> PNGs of the last check and the last orientations

/** Where finished projects go. */
function outputDir() {
  const docs = path.join(os.homedir(), "Documents");
  return path.join(fs.existsSync(docs) ? docs : os.homedir(), "U1 Bridge projects");
}

/** Has the person turned off BambuStudio's autosave? Then the plate can't be read. */
function autosaveOff() {
  try {
    const raw = fs.readFileSync(path.join(configDir(), "BambuStudio.conf"), "utf8");
    const { app = {} } = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1));
    return String(app.backup_switch) === "false" || String(app.backup_interval) === "0";
  } catch (_) {
    return false;
  }
}

function plateStatus() {
  const plate = findPlate();
  if (!plate) return null;
  return { stamp: plate.stamp, savedAt: Math.round(plate.savedAt), ...describePlate(plate) };
}

let studioMissingUntil = 0;

/** Looking for a missing BambuStudio searches the registry, so don't on every poll. */
async function hasStudio() {
  if (Date.now() < studioMissingUntil) return false;
  if (await findStudio()) return true;
  studioMissingUntil = Date.now() + 60000;
  return false;
}

async function status() {
  let plate = null, plateError = "";
  try { plate = plateStatus(); } catch (e) { plateError = e.message; }
  return { ok: true, studio: await hasStudio(), autosaveOff: autosaveOff(), plate, plateError, job: publicJob() };
}

function publicJob() {
  if (!job) return null;
  const { id, kind, state, step, args, stamp, rows, result, error } = job;
  return { id, kind, state, step, args, stamp, rows, result, error, pictures: (pictures.get(id) || []).length };
}

const snapshotFile = (stamp) => path.join(SNAPSHOTS, `${stamp}.3mf`);

/** Copy the plate as it is now; older snapshots are dropped. */
function takeSnapshot() {
  const plate = findPlate();
  if (!plate) throw new UserError("Nothing found on BambuStudio's plate.");
  fs.mkdirSync(SNAPSHOTS, { recursive: true });
  const file = snapshotFile(plate.stamp);
  if (!fs.existsSync(file)) {
    savePlate(plate, `${file}.tmp`);
    fs.renameSync(`${file}.tmp`, file);
  }
  for (const f of fs.readdirSync(SNAPSHOTS)) {
    if (f !== path.basename(file)) try { fs.unlinkSync(path.join(SNAPSHOTS, f)); } catch (_) {}
  }
  return plate.stamp;
}

const whole = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;

function cleanVariant({ label, faceDown, settings }) {
  if (faceDown && !(Array.isArray(faceDown) && faceDown.length === 3 && faceDown.every(Number.isFinite))) throw new UserError("Bad orientation");
  const out = {};
  for (const [k, v] of Object.entries(settings || {})) {
    if (!SUGGESTED.includes(k)) throw new UserError(`${k} can't be changed from here`);
    out[k] = cleanValue(k, v, DEFS[k]);
  }
  return { label: String(label || "").slice(0, 60), faceDown: faceDown || null, settings: out };
}

/** Check what the page sent; only known fields get through to the worker. */
function cleanArgs(kind, a) {
  if (!a || !whole(a.object, 1e4)) throw new UserError("Pick an object first");
  if (kind === "orient") return { object: a.object };
  if (kind === "compare") {
    if (!Array.isArray(a.variants) || !a.variants.length || a.variants.length > 6) throw new UserError("Pick up to 6 versions to compare");
    return { object: a.object, plate: whole(a.plate, 100) ? a.plate : 0, variants: a.variants.map((v) => cleanVariant(v || {})) };
  }
  const { faceDown, settings } = cleanVariant(a);
  if (kind === "check") return { object: a.object, faceDown, goal: GOALS.includes(a.goal) ? a.goal : "clean" };
  return { object: a.object, faceDown, settings, title: String(a.title || "").slice(0, 200) };
}

/** Start a job. Without `stamp` it takes a new snapshot of the plate. */
function start(kind, args, stamp) {
  if (!KINDS.includes(kind)) throw new UserError("Unknown action");
  if (job && job.state === "running") throw new UserError("Still busy with the previous step");
  const clean = cleanArgs(kind, args);
  if (stamp && !(/^[0-9a-f]{16}$/.test(stamp) && fs.existsSync(snapshotFile(stamp)))) throw new UserError("Your plate has changed. Check the model again.");
  const used = stamp || takeSnapshot();
  const j = { id: ++nextId, kind, args: clean, stamp: used, state: "running", step: "", rows: [], result: null, error: "" };
  job = j;
  const finish = (state, more) => {
    if (j.state !== "running") return;
    Object.assign(j, { state, step: "" }, more);
    log("INFO", `Assistant ${kind}: ${state}${j.error ? ` (${j.error})` : ""}`);
  };
  j.worker = new Worker(path.join(BRIDGE_DIR, "assistant-worker.js"), { workerData: { kind, args: clean, snapshot: snapshotFile(used), outputDir: outputDir() } });
  j.worker.on("message", (m) => {
    if (m.step) j.step = m.step;
    if (m.row) j.rows.push(m.row);
    if (m.detail) log("WARN", `Assistant ${kind}: ${m.detail}`);
    if (m.bug) log("ERROR", `Assistant ${kind}: ${m.bug}`);
    if (m.error) finish("failed", { error: m.error });
    if (m.result) {
      if (m.pictures.length) {
        pictures.set(j.id, m.pictures.map((p) => Buffer.from(p)));
        while (pictures.size > 4) pictures.delete(pictures.keys().next().value);
      }
      finish("done", { result: m.result });
    }
  });
  j.worker.on("error", (e) => finish("failed", { error: /memory/i.test(e.message) ? "This model is too big to check here." : `Something went wrong: ${e.message}` }));
  j.worker.on("exit", () => finish("failed", { error: "Something went wrong: the check stopped early" }));
  return publicJob();
}

function cancel() {
  const j = job;
  if (!j || j.state !== "running") return;
  Object.assign(j, { state: "cancelled", step: "" });
  j.worker.postMessage("cancel"); // stops BambuStudio's command line
  setTimeout(() => j.worker.terminate(), 1500).unref();
}

const picture = (id, n) => (pictures.get(id) || [])[n] || null;

module.exports = { status, start, cancel, publicJob, picture, plateStatus };
