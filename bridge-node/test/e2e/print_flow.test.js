"use strict";
/**
 * End to end: a real Bridge process against a fake printer.
 * Slicer upload → pending print → filament plan → Confirm Print with a
 * filament→toolhead map → print start, plus the failure paths and the
 * security rules that matter when remote access is on.
 */
const test = require("node:test");
const assert = require("node:assert");
const { startFakeMoonraker } = require("./fake-moonraker");
const { startBridge, jsonp, sampleGcode, slicerUpload } = require("./helpers");

const REMOTE = { "X-Forwarded-For": "100.101.102.103" }; // simulates a proxied remote client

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
  const spCfg = await jsonp(bridge.base, "/api/bridge/spoolman/config.js?url=http://127.0.0.1:7912", REMOTE);
  assert.match(spCfg.error, /only works on the computer/);
  const spTest = await jsonp(bridge.base, "/api/bridge/spoolman/test.js?url=http://127.0.0.1:7912", REMOTE);
  assert.match(spTest.error, /only works on the computer/);
  const syncApply = await jsonp(bridge.base, "/api/bridge/filament_sync/apply.js", REMOTE);
  assert.match(syncApply.error, /only works on the computer/);
  // The proxy can't be pointed at another host
  assert.strictEqual(await jsonp(bridge.base, "/api/bridge/proxy.js?path=" + encodeURIComponent("@evil.example/x")), null);
  // Callback names can't carry script
  const bad = await fetch(`${bridge.base}/api/bridge/config.js?cb=alert(1)//`);
  assert.strictEqual(bad.status, 400);
  assert.ok(!printer.calls.http.some((h) => h.includes("evil")));
});

test("malformed extruder_map_table aborts print start instead of printing unmapped", async (t) => {
  const { printer, bridge, done } = await setup();
  t.after(done);
  await slicerUpload(bridge.base, "badmap.gcode", sampleGcode());
  const r = await jsonp(bridge.base, "/api/bridge/confirm_print.js?extruder_map_table=" + encodeURIComponent("[[0,99]]"));
  assert.match(r.error, /Invalid filament mapping/);
  assert.ok(!printer.calls.rpc.some((c) => c.method === "printer.print.start"), "print must not start");
});

test("save_config clears saved API key on explicit clear or host change", async (t) => {
  const { printer, bridge, done } = await setup();
  t.after(done);
  await jsonp(bridge.base, `/api/bridge/save_config.js?host=127.0.0.1&port=${printer.port}&apikey=secret123`);
  assert.strictEqual((await jsonp(bridge.base, "/api/bridge/config.js")).has_apikey, true);
  // Explicit clear
  await jsonp(bridge.base, `/api/bridge/save_config.js?host=127.0.0.1&port=${printer.port}&clear_apikey=1`);
  assert.strictEqual((await jsonp(bridge.base, "/api/bridge/config.js")).has_apikey, false);
  // Re-set key, then switch host without new key -> key must be cleared
  await jsonp(bridge.base, `/api/bridge/save_config.js?host=127.0.0.1&port=${printer.port}&apikey=secret456`);
  await jsonp(bridge.base, `/api/bridge/save_config.js?host=192.168.1.99&port=80`);
  assert.strictEqual((await jsonp(bridge.base, "/api/bridge/config.js")).has_apikey, false);
});

test("multi-printer add, switch and delete keep API keys isolated and never expose them", async (t) => {
  const { printer, bridge, done } = await setup();
  t.after(done);
  // Initial single printer is auto-migrated into printers[]
  const initial = await jsonp(bridge.base, "/api/bridge/config.js");
  assert.strictEqual(initial.printers.length, 1);
  const firstId = initial.printers[0].id;
  // Add a second printer with its own API key
  const added = await jsonp(bridge.base, "/api/bridge/save_config.js?new_printer=1&name=Workshop+U1&host=192.168.1.50&port=81&apikey=k2");
  assert.strictEqual(added.ok, true);
  assert.strictEqual(added.printers.length, 2);
  assert.strictEqual(added.printer_name, "Workshop U1");
  assert.strictEqual(added.printer_host, "192.168.1.50");
  assert.strictEqual(added.has_apikey, true);
  assert.strictEqual("apikey" in added.printers[1], false, "API key is never returned in printer list");
  const secondId = added.active_printer_id;
  assert.notStrictEqual(secondId, firstId);
  // Switch back to first printer -> its empty key is restored (no leak from second)
  const switched = await jsonp(bridge.base, `/api/bridge/switch_printer.js?id=${encodeURIComponent(firstId)}`);
  assert.strictEqual(switched.ok, true);
  assert.strictEqual(switched.printer_host, "127.0.0.1");
  assert.strictEqual(switched.printer_port, printer.port);
  assert.strictEqual(switched.has_apikey, false);
  // Delete second printer
  const deleted = await jsonp(bridge.base, `/api/bridge/delete_printer.js?id=${encodeURIComponent(secondId)}`);
  assert.strictEqual(deleted.ok, true);
  assert.strictEqual(deleted.printers.length, 1);
});

test("multipart upload proxied through /server/files/upload preserves the file body", async (t) => {
  const { printer, bridge, done } = await setup();
  t.after(done);
  const form = new FormData();
  const payload = sampleGcode();
  form.append("file", new Blob([payload]), "fluidd.gcode");
  const r = await fetch(`${bridge.base}/server/files/upload`, { method: "POST", body: form });
  assert.strictEqual(r.status, 201);
  assert.ok(printer.files.has("fluidd.gcode"), "printer received the uploaded file");
  assert.strictEqual(printer.files.get("fluidd.gcode").toString("utf8"), payload);
});

test("WebSocket close code validator rejects non-sendable codes", () => {
  const { isSendableCloseCode } = require("../../lib/websocket");
  assert.strictEqual(isSendableCloseCode(1000), true);
  assert.strictEqual(isSendableCloseCode(4001), true);
  for (const bad of [1004, 1005, 1006, 1015, 0, 999, 5000, undefined]) {
    assert.strictEqual(isSendableCloseCode(bad), false, String(bad));
  }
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

test("the camera starts on the printer (U1 needs a numeric request id)", async (t) => {
  const { printer, bridge, done } = await setup();
  t.after(done);
  const r = await jsonp(bridge.base, "/api/bridge/cam_start_monitor.js");
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.url, "/server/files/camera/monitor.jpg");
  const call = printer.calls.rpc.find((c) => c.method === "camera.start_monitor");
  assert.ok(Number.isInteger(call.id), `id ${call.id}`);
  const frame = await fetch(`${bridge.base}/api/bridge/cam_snapshot`);
  assert.strictEqual(frame.status, 200);
  assert.strictEqual(frame.headers.get("content-type"), "image/jpeg");
});

test("UI theme follows BambuStudio.conf dark_color_mode", async (t) => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const bambuDir = fs.mkdtempSync(path.join(os.tmpdir(), "bambu-theme-"));
  const confPath = path.join(bambuDir, "BambuStudio.conf");
  fs.writeFileSync(confPath, JSON.stringify({ app: { dark_color_mode: "1" } }));
  const printer = await startFakeMoonraker();
  const bridge = await startBridge({ moonrakerPort: printer.port, env: { BRIDGE_BAMBU_CONFIG_DIR: bambuDir } });
  t.after(async () => {
    await bridge.stop();
    await printer.close();
    fs.rmSync(bambuDir, { recursive: true, force: true });
  });

  const cfgDark = await jsonp(bridge.base, "/api/bridge/config.js");
  assert.strictEqual(cfgDark.theme, "dark");
  const webuiDark = await (await fetch(`${bridge.base}/`)).text();
  assert.match(webuiDark, /<html[^>]*data-theme="dark"/);
  const spoolsDark = await (await fetch(`${bridge.base}/spoolman`)).text();
  assert.match(spoolsDark, /<html[^>]*data-theme="dark"/);

  // Toggling dark_color_mode to "0" takes effect immediately
  fs.writeFileSync(confPath, JSON.stringify({ app: { dark_color_mode: "0" } }));
  const cfgLight = await jsonp(bridge.base, "/api/bridge/config.js");
  assert.strictEqual(cfgLight.theme, "light");
  const webuiLight = await (await fetch(`${bridge.base}/`)).text();
  assert.match(webuiLight, /<html[^>]*data-theme="light"/);
});

test("the top-bar theme toggle is saved and overrides BambuStudio until it matches again", async (t) => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const bambuDir = fs.mkdtempSync(path.join(os.tmpdir(), "bambu-theme-pref-"));
  fs.writeFileSync(path.join(bambuDir, "BambuStudio.conf"), JSON.stringify({ app: { dark_color_mode: "0" } }));
  const printer = await startFakeMoonraker();
  const bridge = await startBridge({ moonrakerPort: printer.port, env: { BRIDGE_BAMBU_CONFIG_DIR: bambuDir } });
  t.after(async () => {
    await bridge.stop();
    await printer.close();
    fs.rmSync(bambuDir, { recursive: true, force: true });
  });
  const savedTheme = () => JSON.parse(fs.readFileSync(path.join(bridge.configDir, "bridge_config.json"), "utf8")).theme;

  // BambuStudio is light; choosing dark overrides it, on every page.
  const dark = await jsonp(bridge.base, "/api/bridge/set_theme.js?theme=dark");
  assert.deepStrictEqual([dark.theme, dark.theme_pref], ["dark", "dark"]);
  assert.strictEqual(savedTheme(), "dark");
  assert.strictEqual((await jsonp(bridge.base, "/api/bridge/config.js")).theme, "dark");
  assert.match(await (await fetch(`${bridge.base}/`)).text(), /<html[^>]*data-theme="dark"/);
  assert.match(await (await fetch(`${bridge.base}/spoolman`)).text(), /<html[^>]*data-theme="dark"/);

  // Choosing light (what BambuStudio uses) goes back to following BambuStudio.
  const light = await jsonp(bridge.base, "/api/bridge/set_theme.js?theme=light");
  assert.deepStrictEqual([light.theme, light.theme_pref], ["light", "auto"]);
  assert.strictEqual(savedTheme(), "auto");
  fs.writeFileSync(path.join(bambuDir, "BambuStudio.conf"), JSON.stringify({ app: { dark_color_mode: "1" } }));
  assert.strictEqual((await jsonp(bridge.base, "/api/bridge/config.js")).theme, "dark");

  const bad = await jsonp(bridge.base, "/api/bridge/set_theme.js?theme=purple");
  assert.match(bad.error, /auto, dark or light/);
});
