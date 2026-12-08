"use strict";
/** Talking to the printer (Moonraker): HTTP with keep-alive and timeouts, one-shot JSON-RPC over WebSocket, G-code. */
const http = require("http");
const https = require("https");
const { WebSocket } = require("ws");
const fetch = require("node-fetch");
const { MOONRAKER_TIMEOUT } = require("./paths");
const { getBaseUrl, getWsUrl, moonrakerHeaders } = require("./config");

// ── Keep-alive connection pool (v5.47.0) ──
// Without this, every proxied request opens a fresh TCP+TLS connection. Over
// Tailscale (cross-WAN, 30-100ms RTT) each handshake costs 100-400ms, and the
// BambuStudio device panel fires dozens of requests per refresh — the main
// source of "laggy" cascade remote printing. Reusing connections removes the
// handshake from every request after the first.
const keepAliveAgent = new http.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 8 });
const keepAliveAgentHttps = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 8 });
function agentFor(url) {
  return String(url).startsWith("https") ? keepAliveAgentHttps : keepAliveAgent;
}

/**
 * fetch wrapper with AbortController-based timeout.
 * Replaces node-fetch v2's non-standard `timeout` option with the standard
 * Web API (AbortController + signal), which is compatible with node-fetch v2,
 * node-fetch v3, and Node.js built-in fetch. (traps.md #139)
 */
function fetchWithTimeout(url, options = {}, timeoutMs = MOONRAKER_TIMEOUT) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { agent: agentFor(url), ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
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

/**
 * One JSON-RPC call to Moonraker over a fresh WebSocket.
 * Moonraker pushes notifications (status updates, gcode responses, proc stats)
 * on every connection, so only the message carrying our request id is the
 * reply. Resolving on the first message (pre-v5.53) meant errors from
 * SET_PRINT_EXTRUDER_MAP etc. were never seen (traps.md #168).
 */
async function callMoonrakerJsonRpc(method, params = {}, timeoutMs = 10000) {
  const baseUrl = getBaseUrl();
  if (!baseUrl) throw new Error("No printer configured");

  return new Promise((resolve, reject) => {
    const wsUrl = getWsUrl();
    const id = nextRpcId();
    let settled = false;
    const moonrakerWs = new WebSocket(wsUrl, { headers: moonrakerHeaders() });
    const done = (fn, v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      try { moonrakerWs.close(); } catch (_) {}
      fn(v);
    };
    const timeout = setTimeout(() => {
      const e = new Error(`Moonraker didn't answer ${method} within ${Math.round(timeoutMs / 1000)}s`);
      e.code = "RPC_TIMEOUT";
      done(reject, e);
    }, timeoutMs);

    moonrakerWs.on("open", () => {
      moonrakerWs.send(JSON.stringify({ jsonrpc: "2.0", method, params, id }));
    });

    moonrakerWs.on("message", (data) => {
      let resp;
      try { resp = JSON.parse(data.toString()); } catch (_) { return; }
      if (!resp || resp.id !== id) return; // notification or someone else's reply
      if (resp.error) {
        const e = new Error(resp.error.message || "JSON-RPC error");
        e.rpcError = resp.error;
        done(reject, e);
      } else {
        done(resolve, resp.result);
      }
    });

    moonrakerWs.on("error", (err) => done(reject, err));
    moonrakerWs.on("close", () => done(reject, new Error("WebSocket closed before response")));
  });
}

module.exports = { agentFor, fetchWithTimeout, moonrakerFetch, sendGcode, klipperMsg, callMoonrakerJsonRpc, nextRpcId };
