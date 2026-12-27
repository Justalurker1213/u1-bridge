"use strict";
/** The Assistant's engine (slicer/): reading the open plate, orientations, changed project copies. */
const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { fakeStudio, SETTINGS, CUBE, BRACKET } = require("./e2e/fake-studio");
const { findPlate, describePlate, savePlate } = require("../slicer/open_plate");
const { load3mf, readZip, bounds, applyTransform, placeTransform } = require("../slicer/mesh");
const { orientations } = require("../slicer/orient");
const { analyze } = require("../slicer/analyze");
const { buildProject } = require("../slicer/project");
const { profileName } = require("../slicer/filament");

let studio, roots;
before(() => { studio = fakeStudio(); roots = [path.join(studio.tmp, "bamboo_model")]; });
after(() => studio.remove());

function snapshot(opts) {
  studio.autosave(opts);
  const file = path.join(studio.tmp, "snapshot.3mf");
  savePlate(findPlate(roots), file);
  return file;
}
const settingsOf = (file) => JSON.parse(Buffer.from(readZip(file)["Metadata/project_settings.config"]).toString());

describe("open plate", () => {
  it("reads names and presets from the autosave", () => {
    studio.autosave();
    const info = describePlate(findPlate(roots));
    assert.deepEqual(info.objects, [{ index: 1, name: "bracket.stl", plate: 1 }, { index: 2, name: "second & <b>.stl", plate: 1 }]);
    assert.equal(info.printer, SETTINGS.printer_settings_id);
  });

  it("skips what a crashed BambuStudio left behind, however new", () => {
    const open = studio.autosave();
    const gone = spawnSync(process.execPath, ["-e", ""]).pid;
    const left = studio.autosave({ pid: gone, name: "13_00_00#2#1" });
    fs.utimesSync(path.join(left, ".3mf"), new Date(), new Date(Date.now() + 5000));
    assert.equal(findPlate(roots).dir, open);
    fs.rmSync(left, { recursive: true });
  });

  it("gives a new stamp when the plate changes and null when nothing is open", () => {
    const dir = studio.autosave();
    const { stamp } = findPlate(roots);
    fs.utimesSync(path.join(dir, ".3mf"), new Date(), new Date(Date.now() + 5000));
    assert.notEqual(findPlate(roots).stamp, stamp);
    assert.equal(findPlate([path.join(os.tmpdir(), "no-such-folder")]), null);
  });

  it("puts the shapes back where they stand on the plate", () => {
    const { items } = load3mf(snapshot());
    const { min, max } = bounds(items[0].tris);
    assert.deepEqual([min, max], [[100, 100, 0], [145, 120, 38]]);
  });

  it("says so when a shape isn't written yet", () => {
    const dir = studio.autosave();
    fs.rmSync(path.join(dir, "3D/Objects/object_2.model"));
    assert.throws(() => savePlate(findPlate(roots), path.join(studio.tmp, "x.3mf")), /still saving/);
  });
});

describe("orientations", () => {
  it("finds one without overhangs for an upside-down bracket", () => {
    const { tris } = load3mf(snapshot()).items[0];
    const list = orientations(tris, { bed: [270, 270, 270], threshold: 30, layerHeight: 0.2, top: 4 });
    const now = list.find((o) => o.current);
    assert.ok(now.support > 600, `overhang now: ${now.support}`);
    assert.ok(list[0].support < 1 && !list[0].current);
    const turned = analyze(applyTransform(tris, placeTransform(tris, list[0].faceDown, 0)), { layerHeight: 0.2, lineWidth: 0.42, threshold: 30 });
    assert.ok(turned.overhang.area < 1);
  });
});

describe("changed copy", () => {
  const out = () => path.join(studio.tmp, "copy.3mf");
  const onSide = [0, 1, 0];

  it("changes settings, marks them as changed and leaves the source alone", () => {
    const src = snapshot(), was = fs.readFileSync(src);
    buildProject(src, out(), { object: 1, settings: { enable_support: "1" } });
    assert.equal(settingsOf(out()).enable_support, "1");
    assert.match(settingsOf(out()).different_settings_to_system[0], /enable_support/);
    assert.deepEqual(fs.readFileSync(src), was);
  });

  it("moves a turned model clear of its neighbours, on the plate", () => {
    const notes = buildProject(snapshot(), out(), { object: 1, faceDown: onSide });
    const [a, b] = load3mf(out()).items.map((i) => bounds(i.tris));
    assert.ok(Math.abs(a.min[2]) < 1e-6 && Math.abs(a.max[2] - 20) < 1e-6);
    assert.ok([0, 1].some((k) => a.min[k] >= b.max[k] + 4.9 || a.max[k] <= b.min[k] - 4.9), JSON.stringify([a, b]));
    for (const k of [0, 1]) assert.ok(a.min[k] >= 5 && a.max[k] <= 265);
    assert.match(notes.join(), /moved to a free spot/);
  });

  it("stays on its own plate, and in place when there is room", () => {
    const objects = [{ name: "b", boxes: BRACKET, at: [324 + 100, -324 + 100, 0] }, { name: "c", boxes: CUBE, at: [324 + 100, -324 + 125, 0] }];
    buildProject(snapshot({ objects }), out(), { object: 1, faceDown: onSide });
    const a = bounds(load3mf(out()).items[0].tris);
    assert.ok(a.min[0] >= 324 && a.max[0] <= 594 && a.min[1] >= -324 && a.max[1] <= -54, JSON.stringify(a));
    const alone = [objects[0]];
    assert.deepEqual(buildProject(snapshot({ objects: alone }), out(), { object: 1, faceDown: onSide }), []);
  });

  it("says so when there is no room", () => {
    const objects = [{ name: "b", boxes: BRACKET, at: [100, 100, 0] }, { name: "big", boxes: [[0, 0, 0, 260, 260, 5]], at: [5, 5, 0] }];
    assert.match(buildProject(snapshot({ objects }), out(), { object: 1, faceDown: onSide }).join(), /no free room/);
  });
});

describe("filament profile names", () => {
  it("adds the printer and refuses names that aren't safe file names", () => {
    assert.equal(profileName(" Overture  PLA Pro ", "Test PLA @U1"), "Overture PLA Pro @U1");
    for (const bad of ["", "../x", "a\\b", "a:b", "a;b", "x\n<y>", "@U1"]) assert.throws(() => profileName(bad, "Test PLA @U1"), /can't be used|a name/, JSON.stringify(bad));
  });
});
