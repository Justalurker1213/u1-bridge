"use strict";
/**
 * The Device tab's WebSocket: each client gets its own connection to Moonraker
 * (or the upstream Bridge) and messages are passed through both ways. Same
 * Host/Origin policy as HTTP: a page on another site must not be able to open
 * this socket and send printer.gcode.script.
 */
const { WebSocket, WebSocketServer } = require("ws");
const { wsVerifyClient } = require("../security");
const { log } = require("./log");
const { printerConfig, hasUpstreamTarget, getWsUrl } = require("./config");
const { bridgeWsClients } = require("./events");

function handleWsConnection(ws) {
  bridgeWsClients.add(ws);
  log("DEBUG", `WS client connected, total=${bridgeWsClients.size}`);

  if (!hasUpstreamTarget()) {
    ws.close(4001, "no_printer_configured");
    return;
  }

  const moonrakerUrl = getWsUrl();
  let moonrakerWs;
  const pendingMsgs = [];

  try {
    moonrakerWs = new WebSocket(moonrakerUrl);
  } catch (e) {
    log("ERROR", `WS connect to Moonraker failed: ${e.message}`);
    ws.close(4002, e.message);
    return;
  }

  // v5.47.0: keepalive ping — idle WebSocket/TCP paths through Tailscale or
  // NAT middleboxes get dropped after minutes of silence; the next device-
  // panel update then stalls until the client reconnects. A 30s protocol
  // ping keeps the hop (Bridge A→B or B→Moonraker) permanently warm.
  // BambuStudio's own WebView WebSocket cannot send pings, but its hop to
  // this Bridge is localhost, which has no NAT problem.
  const wsPingTimer = setInterval(() => {
    if (moonrakerWs.readyState === WebSocket.OPEN) {
      try { moonrakerWs.ping(); } catch (_) { /* socket dying; close handler cleans up */ }
    }
  }, 30000);
  const stopPing = () => clearInterval(wsPingTimer);
  moonrakerWs.on("close", stopPing);
  moonrakerWs.on("error", stopPing);

  // ws v8 hands every message over as a Buffer; send it on with its original
  // frame type, or text from Moonraker reaches the browser as a binary Blob
  // that the Device tab and Fluidd can't JSON.parse (traps.md #171).
  ws.on("message", (data, isBinary) => {
    try {
      const msg = JSON.parse(data.toString());
      log("DEBUG", `WS client→Moonraker: ${msg.method || msg.id || "unknown"}`);
    } catch (_) {}
    if (moonrakerWs.readyState === WebSocket.OPEN) {
      moonrakerWs.send(data, { binary: isBinary });
    } else if (moonrakerWs.readyState === WebSocket.CONNECTING) {
      pendingMsgs.push({ data, isBinary });
      log("DEBUG", `WS queued pending msg (queue=${pendingMsgs.length})`);
    } else {
      log("WARN", `WS client msg dropped: Moonraker state=${moonrakerWs.readyState}`);
    }
  });

  moonrakerWs.on("open", () => {
    log("INFO", `WS Moonraker connected, flushing ${pendingMsgs.length} pending msgs`);
    for (const m of pendingMsgs) {
      if (moonrakerWs.readyState === WebSocket.OPEN) moonrakerWs.send(m.data, { binary: m.isBinary });
    }
    pendingMsgs.length = 0;
  });

  moonrakerWs.on("message", (data, isBinary) => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.result) log("DEBUG", `WS Moonraker→client: result id=${msg.id}`);
      else if (msg.error) log("WARN", `WS Moonraker→client: error id=${msg.id} ${msg.error.message || ""}`);
      else if (msg.method) log("DEBUG", `WS Moonraker→client: notify ${msg.method}`);
    } catch (_) {}
    if (ws.readyState === WebSocket.OPEN) ws.send(data, { binary: isBinary });
  });

  moonrakerWs.on("close", (code, reason) => {
    log("WARN", `WS Moonraker closed: code=${code} reason=${reason || ""}`);
    if (ws.readyState === WebSocket.OPEN) ws.close(code, reason || "");
  });

  moonrakerWs.on("error", (err) => {
    log("ERROR", `WS Moonraker error: ${err.message}`);
    if (ws.readyState === WebSocket.OPEN) ws.close(4003, "moonraker_ws_error");
  });

  ws.on("close", () => {
    bridgeWsClients.delete(ws);
    log("DEBUG", `WS client disconnected, total=${bridgeWsClients.size}`);
    if (moonrakerWs.readyState === WebSocket.OPEN || moonrakerWs.readyState === WebSocket.CONNECTING) {
      moonrakerWs.close();
    }
  });

  ws.on("error", (err) => {
    log("ERROR", `WS client error: ${err.message}`);
    bridgeWsClients.delete(ws);
  });
}

/** Serve /websocket on an HTTP server. */
function attachWebSocket(server) {
  const verifyClient = wsVerifyClient(() => printerConfig.allowedHosts, log);
  const wss = new WebSocketServer({ server, path: "/websocket", verifyClient });
  wss.on("connection", handleWsConnection);
  return wss;
}

module.exports = { attachWebSocket };
