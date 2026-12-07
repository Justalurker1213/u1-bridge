"use strict";
/**
 * End to end: a real Bridge process against a fake printer.
 * Slicer upload → pending print → filament plan → Confirm Print with a
 * filament→toolhead map → print start, plus the failure paths and the
 * security rules that matter when remote access is on.
 */
const test = require("node:test");
const assert = require("node:assert");
const fetch = require("node-fetch");
const { startFakeMoonraker } = require("./fake-moonraker");
const { startBridge, jsonp, sampleGcode, slicerUpload } = require("./helpers");

const REMOTE = { "X-Forwarded-For": "100.101.102.103" }; // looks like a tailnet client behind tailscale serve

async function setup(opts) {
  const printer = await startFakeMoonraker(opts);
  const bridge = await startBridge({ moonrakerPort: printer.port });
  return { printer, bridge, done: async () => { await bridge.stop(); await printer.close(); } };
}

test("slicer upload on this computer → Confirm Print with filament mapping → print starts", async (t) => {
  const { printer, bridge, done } = await setup();
  t.after(done);

  const up = await slicerUpload(bridge.base, "benchy.gcode", sampleGcode());
  assert.strictEqual(up.status, 201, JSON.stringify(up.body));
  assert.deepStrictEqual(printer.calls.uploads, ["benchy.gcode"]);

  const pending = await jsonp(bridge.base, "/api/bridge/pending_print.js");
  assert.strictEqual(pending.filename, "benchy.gcode");

  const plan = await jsonp(bridge.base, "/api/bridge/print_plan.js?filename=benchy.gcode");
  assert.ok(plan.ok, plan.error);
  assert.deepStrictEqual(plan.used.map((u) => [u.tool, u.type]), [[0, "PLA"], [2, "PETG"]], "only the filaments the G-code prints with");

  const map = encodeURIComponent(JSON.stringify([[0, 1], [2, 2]]));
  const r = await jsonp(bridge.base, `/api/bridge/confirm_print.js?auto_bed_leveling=1&flow_calibrate=0&time_lapse_camera=0&extruder_map_table=${map}`);
  assert.ok(r.started, r.error);

  assert.deepStrictEqual(printer.calls.scripts.slice(0, 3), [
    "SET_PRINT_EXTRUDER_MAP CONFIG_EXTRUDER=0 MAP_EXTRUDER=1",
    "SET_PRINT_EXTRUDER_MAP CONFIG_EXTRUDER=2 MAP_EXTRUDER=2",
    "SET_PRINT_USED_EXTRUDERS EXTRUDERS=1,2",
  ]);
  assert.ok(printer.calls.scripts.includes("SET_PRINT_PREFERENCES BED_LEVEL=1 FLOW_CALIBRATE=0 TIME_LAPSE_CAMERA=0"));
  const start = printer.calls.rpc.find((c) => c.method === "printer.print.start");
  assert.deepStrictEqual(start && start.params, { filename: "benchy.gcode" });
  assert.strictEqual((await jsonp(bridge.base, "/api/bridge/pending_print.js")).filename, "", "pending print consumed");
});

test("a rejected or ignored filament map stops the print", async (t) => {
  for (const opts of [{ rejectMap: true }, { ignoreMap: true }]) {
    const { printer, bridge, done } = await setup(opts);
    await slicerUpload(bridge.base, "cube.gcode", sampleGcode());
    const map = encodeURIComponent(JSON.stringify([[0, 3]]));
    const r = await jsonp(bridge.base, `/api/bridge/confirm_print.js?extruder_map_table=${map}`);
    await done();
    assert.ok(r.error, JSON.stringify(opts));
    assert.match(r.error, opts.rejectMap ? /rejected the filament mapping: not allowed/ : /didn't take/);
    assert.ok(!printer.calls.rpc.some((c) => c.method === "printer.print.start"), "print must not start");
  }
});

test("upload from a remote device waits for confirmation and keeps the API key at home", async (t) => {
  const { printer, bridge, done } = await setup();
  t.after(done);

  const up = await slicerUpload(bridge.base, "remote.gcode", sampleGcode(), REMOTE);
  assert.strictEqual(up.status, 201);
  assert.strictEqual((await jsonp(bridge.base, "/api/bridge/pending_print.js", REMOTE)).filename, "remote.gcode");

  // Settings changes are local-only (a new printer address would receive the API key)
  const save = await jsonp(bridge.base, "/api/bridge/save_config.js?host=evil.example", REMOTE);
  assert.match(save.error, /only works on the computer/);
  // The proxy can't be pointed at another host
  assert.strictEqual(await jsonp(bridge.base, "/api/bridge/proxy.js?path=" + encodeURIComponent("@evil.example/x")), null);
  // Callback names can't carry script
  const bad = await fetch(`${bridge.base}/api/bridge/config.js?cb=alert(1)//`);
  assert.strictEqual(bad.status, 400);
  assert.ok(!printer.calls.http.some((h) => h.includes("evil")));
});

test("the Device tab is served and the printer is reachable through the Bridge", async (t) => {
  const { bridge, done } = await setup();
  t.after(done);
  const page = await (await fetch(`${bridge.base}/`)).text();
  assert.match(page, /<title>/);
  assert.match(page, /id="about-content"/);
  const st = await jsonp(bridge.base, "/api/bridge/proxy.js?path=" + encodeURIComponent("/printer/objects/query?print_stats"));
  assert.strictEqual(st.result.status.print_stats.state, "standby");
  const upd = await jsonp(bridge.base, "/api/bridge/update_status.js");
  assert.strictEqual(upd.update.state, "idle");
});

test("the Device tab WebSocket passes printer messages through as text", async (t) => {
  const { WebSocket } = require("ws");
  const { bridge, done } = await setup();
  t.after(done);
  const ws = new WebSocket(bridge.base.replace("http", "ws") + "/websocket");
  const reply = await new Promise((resolve, reject) => {
    ws.on("open", () => ws.send(JSON.stringify({ jsonrpc: "2.0", method: "printer.objects.subscribe", params: { objects: { print_stats: null } }, id: 7 })));
    ws.on("message", (data, isBinary) => resolve({ data: data.toString(), isBinary }));
    ws.on("error", reject);
    setTimeout(() => reject(new Error("no reply")), 5000);
  });
  ws.close();
  assert.strictEqual(reply.isBinary, false, "browsers get binary frames as Blobs, which JSON.parse can't read");
  const msg = JSON.parse(reply.data);
  assert.strictEqual(msg.id, 7);
  assert.strictEqual(msg.result.status.print_stats.state, "standby");
});
