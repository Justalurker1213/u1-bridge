"use strict";
/**
 * Stands in for BambuStudio in the Assistant tests: an autosave folder laid out
 * like BambuStudio 02.09.02's, a settings folder with a few presets, and a
 * command line that "slices" anything in no time.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { zipSync, strToU8 } = require("fflate");

/** An L that is upside down: a 20 x 20 x 38 post with an arm sticking out at the top. */
const BRACKET = [[0, 0, 0, 12, 20, 38], [12, 0, 28, 45, 20, 38]];
const CUBE = [[0, 0, 0, 20, 20, 20]];

function meshXml(boxes) {
  let v = "", t = "";
  boxes.forEach(([x0, y0, z0, x1, y1, z1], n) => {
    for (const z of [z0, z1]) for (const [x, y] of [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]) v += `<vertex x="${x}" y="${y}" z="${z}"/>`;
    for (const f of [[0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]) {
      t += `<triangle v1="${f[0] + n * 8}" v2="${f[1] + n * 8}" v3="${f[2] + n * 8}"/>`;
    }
  });
  return `<mesh><vertices>${v}</vertices><triangles>${t}</triangles></mesh>`;
}

const model = (body) => strToU8(`<?xml version="1.0" encoding="UTF-8"?>\n<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:p="http://schemas.microsoft.com/3dmanufacturing/production/2015/06">${body}</model>`);

const OBJECTS = [
  { name: "bracket.stl", boxes: BRACKET, at: [100, 100, 0] },
  { name: "second &amp; &lt;b&gt;.stl", boxes: CUBE, at: [100, 125, 0] },
];

const SETTINGS = {
  printer_settings_id: "Snapmaker U1 (0.4 nozzle)", print_settings_id: "0.20 Standard @Snapmaker U1", filament_settings_id: ["Test PLA @U1"],
  printable_area: ["0x0", "270x0", "270x270", "0x270"], printable_height: "270",
  nozzle_diameter: ["0.4"], layer_height: "0.2", enable_support: "0", support_threshold_angle: "30", wall_loops: "2", sparse_infill_density: "15%",
  filament_type: ["PLA"], different_settings_to_system: ["", "", ""],
};

/** Write an autosave; `pid` is the BambuStudio that has it open. Returns its folder. */
function writeAutosave(tmp, { pid = process.pid, name = "12_00_00#1#1", objects = OBJECTS, settings = SETTINGS } = {}) {
  const dir = path.join(tmp, "bamboo_model", "Sun_Dec_27", name);
  fs.mkdirSync(path.join(dir, "3D", "Objects"), { recursive: true });
  fs.writeFileSync(path.join(dir, "lock.txt"), String(pid));
  const id = (i) => i + 1;
  objects.forEach((o, i) => fs.writeFileSync(path.join(dir, "3D", "Objects", `object_${id(i)}.model`), zipSync({
    [`3D/Objects/object_${id(i)}.model`]: model(`<resources><object id="${65536 + id(i)}" type="model">${meshXml(o.boxes)}</object></resources><build/>`),
  })));
  fs.writeFileSync(path.join(dir, ".3mf"), zipSync({
    "3D/3dmodel.model": model(`<resources>${objects.map((o, i) => `<object id="${id(i)}" type="model"><components><component p:path="/3D/Objects/object_${id(i)}.model" objectid="${65536 + id(i)}" transform="1 0 0 0 1 0 0 0 1 0 0 0"/></components></object>`).join("")}</resources>` +
      `<build>${objects.map((o, i) => `<item objectid="${id(i)}" transform="1 0 0 0 1 0 0 0 1 ${o.at.join(" ")}" printable="1"/>`).join("")}</build>`),
    "3D/_rels/3dmodel.model.rels": strToU8(`<Relationships>${objects.map((o, i) => `<Relationship Target="/3D/Objects/object_${id(i)}.model" Id="rel-${id(i)}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>`).join("")}</Relationships>`),
    "Metadata/project_settings.config": strToU8(JSON.stringify(settings)),
    "Metadata/model_settings.config": strToU8(`<config>${objects.map((o, i) => `<object id="${id(i)}"><metadata key="name" value="${o.name}"/></object>`).join("")}` +
      `<plate><metadata key="plater_id" value="1"/>${objects.map((o, i) => `<model_instance><metadata key="object_id" value="${id(i)}"/><metadata key="instance_id" value="0"/></model_instance>`).join("")}</plate></config>`),
  }));
  return dir;
}

/** Settings folder with a U1 and one filament preset. */
function writeConfig(dir) {
  const put = (f, j) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), JSON.stringify(j)); };
  put("BambuStudio.conf", { app: { version: "02.09.02.65" }, presets: { machine: SETTINGS.printer_settings_id, process: SETTINGS.print_settings_id, filaments: SETTINGS.filament_settings_id } });
  put("system/Snapmaker.json", {
    machine_list: [{ name: SETTINGS.printer_settings_id, sub_path: "machine/u1.json" }],
    filament_list: [{ name: "Test PLA @U1", sub_path: "filament/pla.json" }],
  });
  put("system/Snapmaker/machine/u1.json", { type: "machine", name: SETTINGS.printer_settings_id, instantiation: "true" });
  put("system/Snapmaker/filament/pla.json", {
    type: "filament", name: "Test PLA @U1", instantiation: "true", compatible_printers: [SETTINGS.printer_settings_id],
    filament_type: ["PLA"], filament_vendor: ["Test"], nozzle_temperature: ["220"], nozzle_temperature_initial_layer: ["225"],
    nozzle_temperature_range_low: ["190"], nozzle_temperature_range_high: ["240"], filament_flow_ratio: ["0.98"], filament_max_volumetric_speed: ["12"],
    textured_plate_temp: ["60"], textured_plate_temp_initial_layer: ["60"], hot_plate_temp: ["60"], hot_plate_temp_initial_layer: ["60"],
  });
}

/** Command line: 10 minutes, or 20 with support. Opened without --slice it notes the file it was given. */
const CLI = `#!${process.execPath}
const fs = require("fs"), path = require("path");
const { unzipSync, zipSync, strFromU8, strToU8 } = require(${JSON.stringify(require.resolve("fflate"))});
const a = process.argv.slice(2), dir = a[a.indexOf("--outputdir") + 1], file = a[a.length - 1];
if (!a.includes("--slice")) { fs.writeFileSync(path.join(__dirname, "opened.txt"), file); process.exit(0); }
const cfg = JSON.parse(strFromU8(unzipSync(fs.readFileSync(file))["Metadata/project_settings.config"]));
const done = (code, error_string, sliced_plates) => fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify({ return_code: code, error_string, sliced_plates }));
if (cfg.wall_loops === "7") { done(-101, "G-code conflicts detected after slicing."); process.exit(155); }
setTimeout(() => {
  const on = cfg.enable_support === "1";
  fs.writeFileSync(path.join(dir, "sliced.gcode.3mf"), zipSync({ "Metadata/plate_1.gcode": strToU8("; CHANGE_LAYER\\n; FEATURE: Outer wall\\nG1 X1 E3\\n; CHANGE_LAYER\\n" + (on ? "; FEATURE: Support\\nG1 X2 E1\\n" : "")) }));
  done(0, "Success.", [{ total_predication: on ? 1200 : 600, filaments: [{ total_used_g: 8 }] }]);
}, cfg.wall_loops === "6" ? 60000 : 0);
`;

/** Everything together: { env for the Bridge, home, openedFile(), remove() }. */
function fakeStudio() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "fake-studio-"));
  const at = (n) => { const d = path.join(root, n); fs.mkdirSync(d); return d; };
  const [tmp, cfg, home, bin] = [at("tmp"), at("config"), at("home"), at("bin")];
  writeConfig(cfg);
  const exe = path.join(bin, "bambu-studio");
  fs.writeFileSync(exe, CLI, { mode: 0o755 });
  return {
    tmp, cfg, home,
    autosave: (opts) => writeAutosave(tmp, opts),
    opened: () => { try { return fs.readFileSync(path.join(bin, "opened.txt"), "utf8"); } catch (_) { return ""; } },
    env: { TMPDIR: tmp, TMP: tmp, TEMP: tmp, HOME: home, USERPROFILE: home, BRIDGE_BAMBU_CONFIG_DIR: cfg, BRIDGE_BAMBU_STUDIO: exe },
    remove: () => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
  };
}

module.exports = { fakeStudio, writeAutosave, SETTINGS, CUBE, BRACKET };
