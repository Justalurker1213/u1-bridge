"use strict";
/** Print jobs: upload progress, the pending print, starting a print with filament mapping, G-code rewrite and cache. */
const plate = require("../plate");
const filamentTemps = require("../filament_temps");
const { parseExtruderMapTable } = require("../security");
const { UploadStatus } = require("../upload_status");
const { log } = require("./log");
const { printerConfig, saveConfig, getBaseUrl, moonrakerHeaders } = require("./config");
const { moonrakerFetch, sendGcode, klipperMsg, callMoonrakerJsonRpc } = require("./printer");
const { buildMultipartUpload } = require("./http");
const { notifyWebui } = require("./events");
const { spoolTracker } = require("./spool_tracker");

// Upload progress for the WebUI "Sending to printer…" dialog (upload_status.js)
const uploadStatus = new UploadStatus({ notify: (state) => notifyWebui("upload_progress", state) });
// Progress of the Confirm Print "Start Print" request (shown in the WebUI dialog instead of "Calibrating...")
const PRINT_START_STAGES = ["plate", "mapping", "options", "starting"]; // "plate" = any G-code rewrite (build plate and/or Spoolman temperatures)
const printStartStatus = new UploadStatus({ notify: (state) => notifyWebui("print_start_progress", state), activeStages: PRINT_START_STAGES });

/**
 * Read the map back from print_task_config (get_status exposes
 * extruder_map_table) and check every pair took. Returns null when the
 * firmware doesn't expose it, so older firmware still prints.
 */
async function verifyExtruderMap(mapTable) {
  const r = await moonrakerFetch("/printer/objects/query?print_task_config");
  if (!r.ok) return null;
  const j = await r.json();
  const ptc = j && j.result && j.result.status && j.result.status.print_task_config;
  const table = ptc && Array.isArray(ptc.extruder_map_table) ? ptc.extruder_map_table : null;
  if (!table) return null;
  const wrong = mapTable.filter(([c, m]) => table[c] !== m);
  return { table, wrong };
}

/**
 * Temperature overrides from Spoolman for the filaments this print uses,
 * keyed by slicer tool, based on the spool assigned to the mapped toolhead.
 */
async function spoolmanTempOverrides(text, mapTable) {
  const fplan = filamentTemps.filamentPlan(text);
  const phys = new Map(mapTable.map(([c, m]) => [c, m]));
  const physOf = (t) => (phys.has(t) ? phys.get(t) : t);
  const temps = await spoolTracker.toolTemps(fplan.used.map((u) => physOf(u.tool)));
  const nozzle = {};
  for (const u of fplan.used) {
    const st = temps[physOf(u.tool)];
    if (st && st.nozzle) nozzle[u.tool] = { nozzle: st.nozzle, spoolId: st.spoolId };
  }
  const bedSpool = temps[physOf(fplan.initialTool)];
  return { fplan, nozzle, bed: bedSpool && bedSpool.bed ? { tool: fplan.initialTool, temp: bedSpool.bed, spoolId: bedSpool.spoolId } : null };
}

/**
 * Start a print the way the WebUI confirm flow does: re-target the build plate
 * and apply Spoolman temperatures (one G-code rewrite), apply BambuStudio's
 * filament→toolhead map and check it took, set print preferences, then
 * printer.print.start.
 * `query` carries auto_bed_leveling / flow_calibrate / time_lapse_camera
 * ("1" = on), extruder_map_table (JSON [[slicerTool, physicalTool], ...]),
 * plate_type and spoolman_temps ("1" = use the mapped spools' temperatures).
 */
async function startPrintWithOptions(filename, query, label) {
  // filename goes to Moonraker as a JSON-RPC param (not G-code text), so it needs no escaping.
  if (typeof filename !== "string" || !filename) throw new Error("filename required");
  const bedLevel = query.auto_bed_leveling === "1" ? 1 : 0;
  const flowCal = query.flow_calibrate === "1" ? 1 : 0;
  const timelapse = query.time_lapse_camera === "1" ? 1 : 0;
  const useSpoolTemps = query.spoolman_temps === "1" && spoolTracker.config().enabled;
  let mapTable = [];
  try {
    mapTable = parseExtruderMapTable(query.extruder_map_table);
  } catch (e) {
    throw new Error(`Invalid filament mapping: ${e.message}`);
  }
  log("INFO", `${label}: filename=${filename} bed_level=${bedLevel} flow_cal=${flowCal} timelapse=${timelapse} map_table=${JSON.stringify(mapTable)} plate=${query.plate_type || "-"} spoolman_temps=${useSpoolTemps ? 1 : 0}`);

  // Report each step to the WebUI (print_start_progress) so the dialog can show what's happening
  const rewrite = !!query.plate_type || useSpoolTemps;
  const steps = [];
  if (rewrite) steps.push("plate");
  if (mapTable.length > 0) steps.push("mapping");
  steps.push("options", "starting");
  const prog = printStartStatus.start({ stage: steps[0], step: 1, steps: steps.length, filename, frac: 0 });
  const go = (stage, extra = {}) =>
    prog.update({ stage, step: steps.indexOf(stage) + 1, steps: steps.length, frac: 0, detail: "", received: 0, total: 0, ...extra });

  try {
    if (rewrite) {
      go("plate", { detail: "check" });
      await rewritePrintGcode(filename, { plateId: query.plate_type ? String(query.plate_type) : "", mapTable, useSpoolTemps }, (phase, done, total) => {
        // read = first 30% of the step, upload = the rest
        const f = total > 0 ? done / total : 0;
        const frac = phase === "read" ? 0.3 * f : phase === "upload" ? 0.3 + 0.7 * f : 0.3;
        prog.update({ detail: phase, frac, received: done || 0, total: total || 0 });
      });
    }
    // Klipper runs a multi-line script in order and stops at the first failing
    // line, so the whole mapping goes in one RPC round-trip.
    if (mapTable.length > 0) {
      const usedExtruders = [...new Set(mapTable.map(([, m]) => m))].sort((a, b) => a - b);
      const lines = mapTable.map(([configExt, mapExt]) => `SET_PRINT_EXTRUDER_MAP CONFIG_EXTRUDER=${configExt} MAP_EXTRUDER=${mapExt}`);
      lines.push(`SET_PRINT_USED_EXTRUDERS EXTRUDERS=${usedExtruders.join(",")}`);
      go("mapping", {
        detail: `map:${mapTable.map(([c, m]) => `${c + 1}>${m + 1}`).join(",")};used:${usedExtruders.map((e) => e + 1).join(",")}`,
      });
      try {
        await sendGcode(lines.join("\n"));
      } catch (e) {
        throw new Error(`The printer rejected the filament mapping: ${klipperMsg(e)}`);
      }
      const check = await verifyExtruderMap(mapTable).catch((e) => {
        log("WARN", `Couldn't read the extruder map back: ${e.message}`);
        return null;
      });
      if (check && check.wrong.length) {
        const bad = check.wrong.map(([c, m]) => `filament ${c + 1} → toolhead ${m + 1} (printer has toolhead ${check.table[c] + 1})`).join(", ");
        throw new Error(`Filament mapping didn't take on the printer: ${bad}`);
      }
      log("INFO", check ? `Extruder map verified: ${JSON.stringify(check.table.slice(0, Math.max(4, ...mapTable.map(([c]) => c + 1))))}` : "Extruder map not readable from printer — skipped verification");
    }
    go("options", { detail: `${bedLevel}${flowCal}${timelapse}` });
    await sendGcode(`SET_PRINT_PREFERENCES BED_LEVEL=${bedLevel} FLOW_CALIBRATE=${flowCal} TIME_LAPSE_CAMERA=${timelapse}`);
    go("starting");
    let result;
    try {
      result = await callMoonrakerJsonRpc("printer.print.start", { filename }, 60000);
    } catch (e) {
      if (e.code !== "RPC_TIMEOUT") throw new Error(klipperMsg(e));
      // Slow pre-start checks: the print may well be running; trust print_stats
      const r = await moonrakerFetch("/printer/objects/query?print_stats");
      const st = r.ok ? ((await r.json()).result || {}).status : null;
      const state = st && st.print_stats && st.print_stats.state;
      if (state !== "printing") throw e;
      result = "ok";
    }
    log("INFO", `printer.print.start result: ${JSON.stringify(result)}`);
    prog.finish("done", { step: steps.length, frac: 1 });
    spoolTracker.beginJob(filename, mapTable, "bridge"); // async; never blocks the print
    return result;
  } catch (e) {
    prog.finish("failed", { error: e.message });
    throw e;
  }
}

// ── G-code files on the printer: small cache + re-upload (plate re-targeting) ──
// The last uploads are kept in memory so changing the build plate at confirm
// time doesn't need to download the file back from the printer.
const gcodeCache = new Map(); // printer path -> Buffer
function cacheGcode(printerPath, buf) {
  if (!printerPath || !buf || buf.length > 300 * 1024 * 1024) return;
  gcodeCache.delete(printerPath);
  gcodeCache.set(printerPath, buf);
  while (gcodeCache.size > 2) gcodeCache.delete(gcodeCache.keys().next().value);
}

async function getPrinterGcode(printerPath, onProgress) {
  if (gcodeCache.has(printerPath)) return gcodeCache.get(printerPath);
  const encoded = String(printerPath).split("/").map(encodeURIComponent).join("/");
  const r = await moonrakerFetch(`/server/files/gcodes/${encoded}`);
  if (!r.ok) throw new Error(`Couldn't read ${printerPath} from the printer (HTTP ${r.status})`);
  let buf;
  if (onProgress && r.body && typeof r.body[Symbol.asyncIterator] === "function") {
    const total = parseInt(r.headers.get("content-length"), 10) || 0;
    const chunks = [];
    let got = 0;
    for await (const c of r.body) {
      const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
      chunks.push(b);
      got += b.length;
      onProgress(got, total);
    }
    buf = Buffer.concat(chunks);
  } else {
    buf = Buffer.from(await r.arrayBuffer());
  }
  cacheGcode(printerPath, buf);
  return buf;
}

async function uploadGcodeToPrinter(printerPath, buf, onProgress) {
  const dir = printerPath.includes("/") ? printerPath.slice(0, printerPath.lastIndexOf("/")) : "";
  const name = printerPath.slice(printerPath.lastIndexOf("/") + 1);
  const mp = buildMultipartUpload({
    fields: dir ? { path: dir } : {},
    filename: name,
    buffer: buf,
    onProgress,
  });
  const url = `${getBaseUrl()}/server/files/upload`;
  const r = await fetch(url, {
    method: "POST",
    headers: { ...moonrakerHeaders(), ...mp.headers },
    body: mp.body,
    duplex: mp.duplex,
  });
  if (r.status !== 200 && r.status !== 201) throw new Error(`Re-upload failed: HTTP ${r.status}`);
  cacheGcode(printerPath, buf);
}

/**
 * Rewrite a G-code file on the printer before it starts: build plate (plate.js)
 * and/or the Spoolman temperatures of the spools it's mapped to
 * (filament_temps.js). One download, one upload.
 */
async function rewritePrintGcode(printerPath, { plateId = "", mapTable = [], useSpoolTemps = false } = {}, onProgress) {
  const report = (phase) => (onProgress ? (done, total) => onProgress(phase, done, total) : undefined);
  const buf = await getPrinterGcode(printerPath, report("read"));
  if (onProgress) onProgress("apply", 0, 0);
  let text = buf.toString("utf-8");
  const original = text;
  if (plateId) {
    const result = plate.applyPlate(text, plateId);
    if (result.changed) {
      text = result.content;
      log("INFO", `Build plate: ${printerPath} re-targeted ${result.from} -> ${result.to}`);
    }
    if (printerConfig.plateType !== plateId) {
      printerConfig.plateType = plateId;
      saveConfig();
    }
  }
  if (useSpoolTemps) {
    let o;
    try {
      o = await spoolmanTempOverrides(text, mapTable);
    } catch (e) {
      throw new Error(`Couldn't read temperatures from Spoolman: ${e.message}`);
    }
    const nz = filamentTemps.applyNozzleTemps(text, o.nozzle);
    text = nz.content;
    for (const a of nz.applied) {
      log("INFO", `Spoolman temps: filament ${a.tool + 1} nozzle ${a.from}°C → ${a.to}°C (first layer ${a.firstFrom} → ${a.firstTo}) from spool #${o.nozzle[a.tool].spoolId}`);
    }
    if (o.bed) {
      const bd = filamentTemps.applyBedTemp(text, o.bed.tool, o.bed.temp);
      if (bd.changed) {
        text = bd.content;
        log("INFO", `Spoolman temps: bed ${bd.from}°C → ${bd.to}°C (first layer ${bd.firstFrom} → ${bd.firstTo}) from spool #${o.bed.spoolId}`);
      }
    }
  }
  if (text !== original) await uploadGcodeToPrinter(printerPath, Buffer.from(text, "utf-8"), report("upload"));
}

/**
 * Reorder G-code block layout: move CONFIG_BLOCK to end of file.
 * Moonraker searches for CONFIG_BLOCK at file end; BambuStudio puts it at start.
 */
function patchGcodeLayout(content) {
  const headerStart = content.indexOf("; HEADER_BLOCK_START");
  const headerEnd = content.indexOf("; HEADER_BLOCK_END");
  const configStart = content.indexOf("; CONFIG_BLOCK_START");
  const configEnd = content.indexOf("; CONFIG_BLOCK_END");
  const thumbStart = content.indexOf("; THUMBNAIL_BLOCK_START");
  const thumbEnd = content.indexOf("; THUMBNAIL_BLOCK_END");
  const execStart = content.indexOf("; EXECUTABLE_BLOCK_START");
  const execEnd = content.indexOf("; EXECUTABLE_BLOCK_END");

  if (configStart === -1 || execStart === -1 || configStart > execStart) return null;

  const headerBlock = headerStart >= 0 && headerEnd >= 0 ? content.substring(headerStart, headerEnd + "; HEADER_BLOCK_END".length) : "";
  const configBlock = configStart >= 0 && configEnd >= 0 ? content.substring(configStart, configEnd + "; CONFIG_BLOCK_END".length) : "";
  const thumbBlock = thumbStart >= 0 && thumbEnd >= 0 ? content.substring(thumbStart, thumbEnd + "; THUMBNAIL_BLOCK_END".length) : "";
  const execBlock = execStart >= 0 && execEnd >= 0 ? content.substring(execStart, execEnd + "; EXECUTABLE_BLOCK_END".length) : "";

  if (!execBlock || !configBlock) return null;

  let beforeHeader = headerStart > 0 ? content.substring(0, headerStart) : "";
  let afterExecEnd = execEnd >= 0 ? content.substring(execEnd + "; EXECUTABLE_BLOCK_END".length) : "";

  let result = beforeHeader;
  if (headerBlock) result += headerBlock + "\n";
  if (thumbBlock) result += thumbBlock + "\n";
  result += execBlock + "\n";
  result += configBlock;
  result += afterExecEnd;

  return result;
}


// The upload waiting for Confirm Print in the Device tab ("" = none)
const pending = { file: "" };

/** Clear cached G-code and pending print when switching to a different printer. */
function clearPrinterSession() {
  pending.file = "";
  gcodeCache.clear();
}

module.exports = { uploadStatus, printStartStatus, verifyExtruderMap, spoolmanTempOverrides, startPrintWithOptions, cacheGcode, getPrinterGcode, uploadGcodeToPrinter, rewritePrintGcode, patchGcodeLayout, pending, clearPrinterSession };
