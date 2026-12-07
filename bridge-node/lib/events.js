"use strict";
/** Push events to every open Device tab (notify_bridge_event over the WebSocket). */
const { WebSocket } = require("ws");

const bridgeWsClients = new Set();

function notifyWebui(event, data = {}) {
  const msg = JSON.stringify({
    jsonrpc: "2.0",
    method: "notify_bridge_event",
    params: [event, data],
  });
  for (const ws of bridgeWsClients) {
    try {
      if (ws.readyState === WebSocket.OPEN) ws.send(msg);
    } catch (_) {}
  }
}

module.exports = { bridgeWsClients, notifyWebui };
