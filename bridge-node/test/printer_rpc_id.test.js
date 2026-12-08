"use strict";
const test = require("node:test");
const assert = require("node:assert");
const http = require("http");
const { WebSocketServer } = require("ws");
const { printerConfig } = require("../lib/config");
const { nextRpcId, callMoonrakerJsonRpc, closeRpcSocket } = require("../lib/printer");

function startMockRpcServer() {
  return new Promise((resolve) => {
    const server = http.createServer();
    const wss = new WebSocketServer({ server, path: "/websocket" });
    let connections = 0;
    const sockets = new Set();
    wss.on("connection", (ws) => {
      connections++;
      sockets.add(ws);
      ws.on("close", () => sockets.delete(ws));
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.method === "test.echo") {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { echoed: msg.params, conn: connections } }));
        } else {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: "ok" }));
        }
      });
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({
        port: server.address().port,
        get connections() { return connections; },
        dropAll: () => { for (const s of sockets) s.terminate(); },
        close: () => new Promise((r) => { for (const s of sockets) s.terminate(); wss.close(() => server.close(r)); }),
      });
    });
  });
}

test("JSON-RPC ids are unique integers (the U1 camera rejects anything else, traps.md #173)", () => {
  const ids = Array.from({ length: 1000 }, () => nextRpcId());
  assert.ok(ids.every(Number.isSafeInteger));
  assert.strictEqual(new Set(ids).size, ids.length);
  for (let i = 1; i < ids.length; i++) assert.ok(ids[i] > ids[i - 1]);
});

test("callMoonrakerJsonRpc reuses one persistent WebSocket and reconnects on drop", async (t) => {
  const srv = await startMockRpcServer();
  const prevHost = printerConfig.host, prevPort = printerConfig.port, prevKey = printerConfig.apikey;
  t.after(async () => {
    closeRpcSocket("test cleanup");
    printerConfig.host = prevHost;
    printerConfig.port = prevPort;
    printerConfig.apikey = prevKey;
    await srv.close();
  });

  printerConfig.host = "127.0.0.1";
  printerConfig.port = srv.port;
  printerConfig.apikey = "";

  // Concurrent calls share the single connecting socket
  const [a, b] = await Promise.all([
    callMoonrakerJsonRpc("test.echo", { n: 1 }),
    callMoonrakerJsonRpc("test.echo", { n: 2 }),
  ]);
  assert.deepStrictEqual(a.echoed, { n: 1 });
  assert.deepStrictEqual(b.echoed, { n: 2 });
  assert.strictEqual(srv.connections, 1, "concurrent RPCs reused a single WebSocket");

  // Subsequent sequential call still reuses the same connection
  const c = await callMoonrakerJsonRpc("test.echo", { n: 3 });
  assert.strictEqual(c.conn, 1);
  assert.strictEqual(srv.connections, 1);

  // If the printer drops the connection, the next call reconnects transparently
  srv.dropAll();
  await new Promise((r) => setTimeout(r, 50));
  const d = await callMoonrakerJsonRpc("test.echo", { n: 4 });
  assert.deepStrictEqual(d.echoed, { n: 4 });
  assert.strictEqual(srv.connections, 2, "reconnected after server drop");
});
