"use strict";
/**
 * Fake Moonraker / Snapmaker U1 for end-to-end tests (and manual UI checks:
 * `node test/e2e/fake-moonraker.js 17125`). Speaks enough HTTP + JSON-RPC
 * WebSocket for the Bridge's print flow and records what it was asked to do.
 *
 * Options: rejectMap (SET_PRINT_EXTRUDER_MAP fails like Klipper does),
 * ignoreMap (accepts the map but print_task_config doesn't change).
 */
const http = require("http");
const { WebSocketServer } = require("ws");

function startFakeMoonraker({ port = 0, rejectMap = false, ignoreMap = false } = {}) {
  const calls = { uploads: [], scripts: [], rpc: [], http: [] };
  // Camera: like the U1, frames exist once camera.start_monitor was called
  let cameraOn = false;
  // 1x1 JPEG
  const FRAME = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
  const files = new Map(); // path -> Buffer
  const mapTable = [0, 1, 2, 3];
  const status = {
    print_stats: { state: "standby", filename: "", total_duration: 0, print_duration: 0, filament_used: 0, info: { current_layer: 0, total_layer: 0 } },
    virtual_sdcard: { progress: 0, is_active: false },
    display_status: { progress: 0, message: "" },
    extruder: { temperature: 24.8, target: 0 }, extruder1: { temperature: 25.1, target: 0 },
    extruder2: { temperature: 24.9, target: 0 }, extruder3: { temperature: 25.0, target: 0 },
    heater_bed: { temperature: 25.3, target: 0 },
    fan: { speed: 0 }, "fan_generic cavity_fan": { speed: 0 }, "led cavity_led": { white: 1 },
    gcode_move: { speed_factor: 1.0 },
    toolhead: { homed_axes: "", extruder: "extruder", position: [0, 0, 0, 0] },
    "filament_feed left": { extruder0: { filament_detected: true }, extruder1: { filament_detected: true } },
    "filament_feed right": { extruder2: { filament_detected: true }, extruder3: { filament_detected: false } },
    filament_parameters: {}, system_stats: {}, motion_report: {}, idle_timeout: { state: "Idle" },
    machine_state_manager: { main_state: 0, action_code: 0 },
    print_task_config: { extruder_map_table: mapTable },
  };
  const task = {
    filament_type: ["PLA", "PLA", "PETG", ""], filament_color_rgba: ["F2EEE3FF", "FF6A13FF", "2B2B2BFF", ""],
    filament_sub_type: ["Matte", "Basic", "HF", ""], filament_vendor: ["Bambu", "Polymaker", "Elegoo", ""], filament_exist: [true, true, true, false],
  };

  function runScript(script) {
    for (const line of String(script).split("\n")) {
      calls.scripts.push(line);
      const m = /^SET_PRINT_EXTRUDER_MAP CONFIG_EXTRUDER=(\d+) MAP_EXTRUDER=(\d+)/.exec(line);
      if (m) {
        if (rejectMap) {
          const err = new Error('{"coded": "0003-0523-0000-0015", "msg": "not allowed to set extruder map during printing"}');
          err.rpc = true;
          throw err;
        }
        if (!ignoreMap) mapTable[+m[1]] = +m[2];
      }
    }
    return "ok";
  }

  function rpc(method, params, id) {
    calls.rpc.push({ method, params, id });
    if (method === "printer.objects.subscribe" || method === "printer.objects.query") return { status };
    if (method === "printer.gcode.script") return runScript(params && params.script);
    if (method === "camera.start_monitor") {
      // The U1 passes the JSON-RPC id on as req_id and needs an int (traps.md #173)
      if (!Number.isInteger(id)) throw new Error(`Unable to convert argument [req_id] to <class 'int'>: value recieved: ${id}`);
      cameraOn = true;
      return { url: "/files/camera/monitor.jpg" };
    }
    if (method === "camera.stop_monitor") { cameraOn = false; return "ok"; }
    if (method === "printer.print.start") {
      status.print_stats.state = "printing";
      status.print_stats.filename = params.filename;
      return "ok";
    }
    return "ok";
  }

  const json = (res, code, o) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };

  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    calls.http.push(`${req.method} ${u.pathname}`);
    if (req.method === "POST" && u.pathname === "/server/files/upload") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const name = /filename="([^"]+)"/.exec(body.toString("latin1"));
        const filename = name ? name[1] : "upload.gcode";
        const start = body.indexOf("\r\n\r\n") + 4;
        const end = body.lastIndexOf(Buffer.from("\r\n--"));
        files.set(filename, body.subarray(start, end));
        calls.uploads.push(filename);
        json(res, 201, { result: { item: { path: filename, root: "gcodes" }, action: "create_file" } });
      });
      return;
    }
    if (u.pathname === "/server/info") return json(res, 200, { result: { moonraker_version: "v0.9-fake", klippy_state: "ready" } });
    if (u.pathname === "/printer/info") return json(res, 200, { result: { state: "ready", hostname: "U1" } });
    if (u.pathname === "/printer/objects/query") {
      const keys = [...u.searchParams.keys()];
      const out = {};
      for (const k of keys.length ? keys : Object.keys(status)) if (status[k]) out[k] = status[k];
      return json(res, 200, { result: { status: out } });
    }
    if (u.pathname === "/server/files/list") return json(res, 200, { result: [...files.keys()].map((p) => ({ path: p, size: files.get(p).length, modified: Date.now() / 1000 })) });
    if (u.pathname === "/server/files/camera/monitor.jpg") {
      if (!cameraOn) return json(res, 404, { error: "not found" });
      res.writeHead(200, { "content-type": "image/jpeg", "content-length": FRAME.length });
      return res.end(FRAME);
    }
    if (u.pathname === "/server/files/config/snapmaker/print_task.json") return json(res, 200, task);
    if (u.pathname === "/server/files/metadata") return json(res, 200, { result: { filename: u.searchParams.get("filename"), estimated_time: 3600 } });
    if (u.pathname.startsWith("/server/files/gcodes/")) {
      const f = files.get(decodeURIComponent(u.pathname.slice("/server/files/gcodes/".length)));
      if (!f) return json(res, 404, { error: "not found" });
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(f);
    }
    if (u.pathname.startsWith("/server/history")) return json(res, 200, { result: { jobs: [], count: 0 } });
    return json(res, 200, { result: "ok" });
  });

  const wss = new WebSocketServer({ server, path: "/websocket" });
  wss.on("connection", (ws) => ws.on("message", (m) => {
    let r;
    try { r = JSON.parse(m); } catch (_) { return; }
    try {
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: r.id, result: rpc(r.method, r.params, r.id) }));
    } catch (e) {
      ws.send(JSON.stringify({ jsonrpc: "2.0", id: r.id, error: { code: 400, message: e.message } }));
    }
  }));

  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve({
    port: server.address().port,
    calls,
    files,
    status,
    close: () => new Promise((r) => { wss.close(); server.closeAllConnections(); server.close(() => r()); }),
  })));
}

module.exports = { startFakeMoonraker };

if (require.main === module) {
  startFakeMoonraker({ port: Number(process.argv[2]) || 17125 }).then((f) => console.log(`fake Moonraker on 127.0.0.1:${f.port}`));
}
