"use strict";
/**
 * The Device tab's WebSocket: each client gets its own connection to Moonraker
 * and messages are passed through both ways. Same Host/Origin policy as HTTP:
 * a page on another origin must not be able to open this socket and send
 * printer.gcode.script.
 */
const { WebSocket, WebSocketServer } = require("ws");
const { wsVerifyClient } = require("../security");
const { log } = require("./log");
const { printerConfig, hasUpstreamTarget, getWsUrl, moonrakerHeaders } = require("./config");
const { bridgeWsClients } = require("./events");

/** Close codes RFC 6455 allows in a Close frame (1005/1006/1015 throw RangeError in ws). */
function isSendableCloseCode(code) {
  return Number.isInteger(code) &&
    ((code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) ||
      (code >= 3000 && code <= 4999));
}

function safeWsClose(ws, code, reason) {
  if (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CONNECTING) return;
  try {
    if (isSendableCloseCode(code)) ws.close(code, reason || "");
    else ws.close();
  } catch (_) {
    try { ws.terminate(); } catch (_) {}
  }
}

function handleWsConnection(ws) {
  if (!hasUpstreamTarget()) {
    safeWsClose(ws, 4001, "no_printer_configured");
    return;
  }

  const moonrakerUrl = getWsUrl();
  let moonrakerWs;
  const pendingMsgs = [];

  try {
    moonrakerWs = new WebSocket(moonrakerUrl, { headers: moonrakerHeaders() });
  } catch (e) {
    log("ERROR", `WS connect to Moonraker failed: ${e.message}`);
    safeWsClose(ws, 4002, e.message);
    return;
  }

  bridgeWsClients.add(ws);
  log("DEBUG", `WS client connected, total=${bridgeWsClients.size}`);

  // Keepalive ping prevents idle WebSocket/TCP disconnects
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
    safeWsClose(ws, code, reason);
  });

  moonrakerWs.on("error", (err) => {
    log("ERROR", `WS Moonraker error: ${err.message}`);
    safeWsClose(ws, 4003, "moonraker_ws_error");
  });

  ws.on("close", () => {
    stopPing();
    bridgeWsClients.delete(ws);
    log("DEBUG", `WS client disconnected, total=${bridgeWsClients.size}`);
    if (moonrakerWs.readyState === WebSocket.OPEN || moonrakerWs.readyState === WebSocket.CONNECTING) {
      try { moonrakerWs.close(); } catch (_) {}
    }
  });

  ws.on("error", (err) => {
    stopPing();
    log("ERROR", `WS client error: ${err.message}`);
    bridgeWsClients.delete(ws);
    if (moonrakerWs.readyState === WebSocket.OPEN || moonrakerWs.readyState === WebSocket.CONNECTING) {
      try { moonrakerWs.close(); } catch (_) {}
    }
  });
}

/** Close every connected Device tab WebSocket (e.g. on printer switch or shutdown). */
function closeAllClientSockets(code = 1001, reason = "reconnect") {
  for (const ws of [...bridgeWsClients]) {
    safeWsClose(ws, code, reason);
  }
}

/** Serve /websocket on an HTTP server. */
function attachWebSocket(server) {
  const verifyClient = wsVerifyClient(() => printerConfig.allowedHosts, log);
  const wss = new WebSocketServer({ server, path: "/websocket", verifyClient });
  wss.on("connection", handleWsConnection);
  return wss;
}

module.exports = { attachWebSocket, closeAllClientSockets, isSendableCloseCode };
