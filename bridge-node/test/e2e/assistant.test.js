"use strict";
/** End to end: the Assistant page's endpoints on a real Bridge, with a stand-in BambuStudio. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { startFakeMoonraker } = require("./fake-moonraker");
const { startBridge, jsonp } = require("./helpers");
const { fakeStudio } = require("./fake-studio");

const REMOTE = { "X-Forwarded-For": "100.101.102.103" };
// The stand-in is a script with a #! line, which Windows can't start
const noCli = process.platform === "win32" && "needs a Unix-style script";

async function setup(t) {
  const studio = fakeStudio();
  const printer = await startFakeMoonraker();
  const bridge = await startBridge({ moonrakerPort: printer.port, env: studio.env });
  t.after(async () => { await bridge.stop(); await printer.close(); studio.remove(); });
  const get = (name, args = {}, headers) => jsonp(bridge.base, `/api/bridge/assistant/${name}.js?${new URLSearchParams(args)}`, headers);
  const start = (kind, args, stamp = "") => get("start", { kind, args: JSON.stringify(args), stamp });
  async function run(...a) {
    let d = await start(...a);
    assert.ok(d.ok, d.error);
    while (d.job.state === "running") { await new Promise((r) => setTimeout(r, 50)); d = await get("job"); }
    return d.job;
  }
  return { studio, bridge, get, start, run };
}

test("check and compare orientations of an unsaved plate", async (t) => {
  const { studio, bridge, get, start, run } = await setup(t);
  assert.strictEqual((await get("status")).plate, null);
  assert.match((await start("check", { object: 1 })).error, /Nothing found/);

  studio.autosave();
  const s = await get("status");
  assert.ok(s.ok && s.studio);
  assert.deepStrictEqual(s.plate.objects.map((o) => o.name), ["bracket.stl", "second & <b>.stl"]);

  const c = await run("check", { object: 1, goal: "clean" });
  assert.strictEqual(c.state, "done", c.error);
  assert.deepStrictEqual(c.result.size, [45, 20, 38]);
  assert.ok(c.result.suggestions.some((x) => x.key === "enable_support" && x.to === "on"));
  const pic = await fetch(`${bridge.base}/api/bridge/assistant/picture?id=${c.id}&n=0`);
  assert.strictEqual(pic.headers.get("content-type"), "image/png");
  assert.strictEqual(Buffer.from(await pic.arrayBuffer()).toString("latin1", 1, 4), "PNG");

  const o = await run("orient", { object: 1 }, c.stamp);
  assert.strictEqual(o.stamp, c.stamp);
  assert.strictEqual(o.pictures, o.result.orientations.length);
  assert.ok(o.result.orientations[0].overhang < 1);

  assert.match((await run("check", { object: 9 })).error, /isn't on the plate/);
});

test("slice, compare and open a changed copy", { skip: noCli }, async (t) => {
  const { studio, bridge, start, run } = await setup(t);
  studio.autosave();
  const j = await run("compare", { object: 1, plate: 1, variants: [{ label: "Now" }, { label: "Support", settings: { enable_support: "1" } }, { label: "Clash", settings: { wall_loops: "7" } }] });
  assert.deepStrictEqual(j.rows.map((r) => [r.label, r.seconds, r.grams, r.supportGrams, r.layers]).slice(0, 2), [["Now", 600, 8, 0, 2], ["Support", 1200, 8, 2, 2]]);
  assert.match(j.rows[2].failed, /Move them apart/);
  assert.match(bridge.log(), /code -101/, "the log keeps BambuStudio's own words");

  const p = await run("project", { object: 1, settings: { enable_support: "1" }, title: "../../bad:name.stl" }, j.stamp);
  assert.strictEqual(p.state, "done", p.error);
  assert.strictEqual(path.dirname(p.result.file), path.join(studio.home, "U1 Bridge projects"));
  for (let i = 0; i < 50 && !studio.opened(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(studio.opened(), p.result.file);
  const again = await run("project", { object: 1, title: "../../bad:name.stl" }, j.stamp);
  assert.notStrictEqual(again.result.file, p.result.file, "an earlier copy is never overwritten");

  assert.match((await start("compare", { object: 1, variants: [{ settings: { post_process: "rm -rf /" } }] })).error, /can't be changed/);
});

test("one job at a time, and Cancel stops the slicing", { skip: noCli }, async (t) => {
  const { studio, get, start, run } = await setup(t);
  studio.autosave();
  assert.ok((await start("compare", { object: 1, variants: [{ label: "slow", settings: { wall_loops: "6" } }, { label: "next" }] })).ok);
  await new Promise((r) => setTimeout(r, 700));
  assert.match((await start("orient", { object: 1 })).error, /Still busy/);
  assert.strictEqual((await get("cancel")).job.state, "cancelled");
  for (let i = 0; i < 40 && fs.readdirSync(studio.tmp).some((f) => f.startsWith("u1-assistant-")); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(!fs.readdirSync(studio.tmp).some((f) => f.startsWith("u1-assistant-")), "nothing left behind");
  assert.strictEqual((await run("orient", { object: 1 })).state, "done");
});

test("results of an older plate can't be continued", async (t) => {
  const { studio, start, run } = await setup(t);
  const dir = studio.autosave();
  const old = await run("check", { object: 1 });
  fs.utimesSync(path.join(dir, ".3mf"), new Date(), new Date(Date.now() + 5000));
  await run("check", { object: 1 });
  assert.match((await start("check", { object: 1 }, old.stamp)).error, /plate has changed/);
  assert.match((await start("check", { object: 1 }, "../../../etc/passwd")).error, /plate has changed/);
});

test("make a filament profile", async (t) => {
  const { studio, get } = await setup(t);
  const list = await get("filaments");
  assert.deepStrictEqual(list.filaments.map((f) => [f.name, f.now.nozzle, f.now.bed]), [["Test PLA @U1", "220", "60"]], list.error);
  const made = await get("make_filament", { base: "Test PLA @U1", name: "Overture PLA Pro", vendor: "Overture", nozzle: "215", bed: "55" });
  assert.strictEqual(made.name, "Overture PLA Pro @U1", made.error);
  const j = JSON.parse(fs.readFileSync(path.join(studio.cfg, "user/default/filament/Overture PLA Pro @U1.json"), "utf8"));
  assert.strictEqual(j.inherits, "Test PLA @U1");
  assert.deepStrictEqual([j.nozzle_temperature, j.textured_plate_temp, j.hot_plate_temp], [["215"], ["55"], ["55"]]);
  assert.strictEqual(j.nozzle_temperature_initial_layer, undefined, "only what was changed");
  assert.match((await get("make_filament", { base: "Test PLA @U1", name: "Overture PLA Pro", nozzle: "210" })).error, /already/);
  assert.ok((await get("make_filament", { base: "Test PLA @U1", name: "Too hot", nozzle: "900" })).error);
  assert.ok((await get("make_filament", { base: "Nope", name: "x", nozzle: "210" })).error);
  assert.strictEqual((await get("filaments")).filaments.length, 2);
});

test("other devices can't use the Assistant", async (t) => {
  const { studio, bridge, get, run } = await setup(t);
  studio.autosave();
  const { id } = await run("check", { object: 1 });
  for (const name of ["status", "job", "start", "cancel", "filaments", "make_filament"]) {
    const d = await get(name, {}, REMOTE);
    assert.ok(!d.ok && d.error, name);
    assert.ok(!d.plate && !d.job && !d.filaments, name);
  }
  assert.strictEqual((await fetch(`${bridge.base}/api/bridge/assistant/picture?id=${id}&n=0`, { headers: REMOTE })).status, 403);
});
