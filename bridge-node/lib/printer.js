"use strict";
/** Talking to the printer (Moonraker): HTTP with timeouts (built-in fetch), persistent JSON-RPC WebSocket, G-code. */
const { WebSocket } = require("ws");
const { MOONRAKER_TIMEOUT } = require("./paths");
const { printerConfig, getBaseUrl, getWsUrl, hasUpstreamTarget, moonrakerHeaders } = require("./config");

/** fetch wrapper with AbortController-based timeout (traps.md #139). */
function fetchWithTimeout(url, options = {}, timeoutMs = MOONRAKER_TIMEOUT) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
}

async function moonrakerFetch(urlPath, options = {}) {
  const baseUrl = getBaseUrl();
  if (!baseUrl) throw new Error("No printer configured");
  const url = `${baseUrl}${urlPath}`;
  const headers = { ...moonrakerHeaders(), ...(options.headers || {}) };
  const resp = await fetchWithTimeout(url, { ...options, headers });
  return resp;
}

async function sendGcode(script, timeoutMs = 30000) {
  return callMoonrakerJsonRpc("printer.gcode.script", { script }, timeoutMs);
}

/** Klipper errors arrive as '{"coded": "...", "msg": "..."}' strings; show the msg. */
function klipperMsg(e) {
  const raw = (e && e.message) || String(e);
  const m = /"msg"\s*:\s*"([^"]*)"/.exec(raw);
  return m ? m[1] : raw;
}

// Request ids are numbers: Snapmaker's camera.start_monitor passes the id on
// as req_id and rejects anything but an int (traps.md #173). Milliseconds,
// bumped when two calls land in the same one, so every id is still unique.
let lastRpcId = 0;
function nextRpcId() {
  lastRpcId = Math.max(Date.now(), lastRpcId + 1);
  return lastRpcId;
}

// ── Persistent JSON-RPC WebSocket ────────────────────────────────────────────
// Reuses one Moonraker WebSocket across RPC calls instead of opening a fresh
// TCP+WS handshake for every command. Auto-reconnects on drop or printer switch.
let rpcWs = null;
let rpcUrl = "";
let rpcApiKey = "";
let rpcConnecting = null;
let rpcPingTimer = null;
const rpcPending = new Map(); // id -> { resolve, reject, timer }

function rejectPending(err) {
  for (const [id, entry] of rpcPending.entries()) {
    rpcPending.delete(id);
    clearTimeout(entry.timer);
    entry.reject(err);
  }
}

function stopRpcPing() {
  if (rpcPingTimer) {
    clearInterval(rpcPingTimer);
    rpcPingTimer = null;
  }
}

/** Close the shared RPC WebSocket (called on printer switch, shutdown, or tests). */
function closeRpcSocket(reason = "WebSocket closed") {
  stopRpcPing();
  const ws = rpcWs;
  rpcWs = null;
  rpcUrl = "";
  rpcApiKey = "";
  rpcConnecting = null;
  rejectPending(new Error(reason));
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    try { ws.close(); } catch (_) { try { ws.terminate(); } catch (_) {} }
  }
}

function ensureRpcSocket() {
  const wsUrl = getWsUrl();
  const apiKey = printerConfig.apikey || "";
  if (!wsUrl) return Promise.reject(new Error("No printer configured"));

  if (rpcWs && rpcUrl === wsUrl && rpcApiKey === apiKey) {
    if (rpcWs.readyState === WebSocket.OPEN) return Promise.resolve(rpcWs);
    if (rpcWs.readyState === WebSocket.CONNECTING && rpcConnecting) return rpcConnecting;
  }

  closeRpcSocket("Reconnecting to printer");

  const ws = new WebSocket(wsUrl, { headers: moonrakerHeaders() });
  rpcWs = ws;
  rpcUrl = wsUrl;
  rpcApiKey = apiKey;

  ws.on("message", (data) => {
    let resp;
    try { resp = JSON.parse(data.toString()); } catch (_) { return; }
    if (!resp || resp.id === undefined || resp.id === null) return;
    const entry = rpcPending.get(resp.id);
    if (!entry) return;
    rpcPending.delete(resp.id);
    clearTimeout(entry.timer);
    if (resp.error) {
      const e = new Error(resp.error.message || "JSON-RPC error");
      e.rpcError = resp.error;
      entry.reject(e);
    } else {
      entry.resolve(resp.result);
    }
  });

  const onDrop = (err) => {
    if (rpcWs !== ws) return;
    stopRpcPing();
    rpcWs = null;
    rpcUrl = "";
    rpcApiKey = "";
    rpcConnecting = null;
    rejectPending(err || new Error("WebSocket closed before response"));
  };

  ws.on("close", () => onDrop(new Error("WebSocket closed before response")));
  ws.on("error", (err) => onDrop(err));

  rpcConnecting = new Promise((resolve, reject) => {
    const onOpen = () => {
      ws.off("error", onErr);
      ws.off("close", onClose);
      if (rpcWs !== ws) return reject(new Error("WebSocket superseded"));
      rpcConnecting = null;
      stopRpcPing();
      rpcPingTimer = setInterval(() => {
        if (rpcWs === ws && ws.readyState === WebSocket.OPEN) {
          try { ws.ping(); } catch (_) {}
        }
      }, 30000);
      rpcPingTimer.unref();
      resolve(ws);
    };
    const onErr = (err) => {
      ws.off("open", onOpen);
      ws.off("close", onClose);
      reject(err);
    };
    const onClose = () => {
      ws.off("open", onOpen);
      ws.off("error", onErr);
      reject(new Error("WebSocket closed before open"));
    };
    ws.once("open", onOpen);
    ws.once("error", onErr);
    ws.once("close", onClose);
  });
  // Prevent unhandledRejection if no caller awaits an internal drop
  rpcConnecting.catch(() => {});
  return rpcConnecting;
}

/**
 * Send a JSON-RPC call to Moonraker over the persistent WebSocket.
 * Moonraker pushes notifications on the connection, so only the message
 * carrying our numeric request id resolves our call (traps.md #168, #173).
 */
async function callMoonrakerJsonRpc(method, params = {}, timeoutMs = 10000) {
  if (!hasUpstreamTarget()) throw new Error("No printer configured");

  const deadline = Date.now() + timeoutMs;
  const remaining = () => Math.max(1, deadline - Date.now());

  const connectWithTimeout = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const e = new Error(`Moonraker didn't answer ${method} within ${Math.round(timeoutMs / 1000)}s`);
      e.code = "RPC_TIMEOUT";
      reject(e);
    }, remaining());
    ensureRpcSocket().then(
      (ws) => { clearTimeout(timer); resolve(ws); },
      (err) => { clearTimeout(timer); reject(err); }
    );
  });

  let ws = await connectWithTimeout();
  const id = nextRpcId();
  const payload = JSON.stringify({ jsonrpc: "2.0", method, params, id });

  // If an idle socket broke right as we wrote, reconnect once and send again.
  try {
    ws.send(payload);
  } catch (_) {
    closeRpcSocket("Stale RPC socket");
    ws = await connectWithTimeout();
    ws.send(payload);
  }

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      rpcPending.delete(id);
      const e = new Error(`Moonraker didn't answer ${method} within ${Math.round(timeoutMs / 1000)}s`);
      e.code = "RPC_TIMEOUT";
      reject(e);
    }, remaining());
    rpcPending.set(id, { resolve, reject, timer });
  });
}

module.exports = { fetchWithTimeout, moonrakerFetch, sendGcode, klipperMsg, callMoonrakerJsonRpc, nextRpcId, closeRpcSocket };
