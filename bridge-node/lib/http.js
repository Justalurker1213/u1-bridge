"use strict";
/** HTTP helpers: JSONP replies, local-only actions, and streaming requests through to Moonraker. */
const { pipeline } = require("stream");
const { isLocalRequest } = require("../netUtils");
const { log } = require("./log");
const { getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("./config");
const { fetchWithTimeout } = require("./printer");

async function proxyToMoonraker(req, res, targetPath) {
  if (!hasUpstreamTarget()) return res.status(400).json({ error: "no_printer_configured" });

  const baseUrl = getBaseUrl();
  let url = `${baseUrl}${targetPath}`;
  const qs = req.url.includes("?") ? req.url.split("?").slice(1).join("?") : "";
  if (qs) url += `?${qs}`;
  log("DEBUG", `proxyToMoonraker: ${req.method} ${url} (req.url=${req.url})`);

  const headers = { ...moonrakerHeaders() };
  for (const [k, v] of Object.entries(req.headers)) {
    if (!["host", "content-length", "transfer-encoding", "connection"].includes(k.toLowerCase())) {
      headers[k] = v;
    }
  }

  try {
    const opts = { method: req.method, headers };
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (Buffer.isBuffer(req.body) && req.body.length > 0) {
        opts.body = req.body;
      } else if (typeof req.body === "string" && req.body.length > 0) {
        opts.body = req.body;
      } else if (req.body && typeof req.body === "object" && Object.keys(req.body).length > 0) {
        opts.body = JSON.stringify(req.body);
        opts.headers["content-type"] = "application/json";
      }
    }
    const r = await fetchWithTimeout(url, opts);
    const contentType = r.headers.get("content-type") || "";
    log("DEBUG", `Proxy ${req.method} ${targetPath} → ${r.status} (${contentType}, streaming)`);

    // node-fetch auto-decompresses gzip/deflate, so the body we forward is
    // already decoded — forwarding upstream content-encoding/content-length
    // makes clients try to gunzip plain text (zlib "incorrect header check",
    // breaks cascade: Bridge A fetching from Bridge B). Strip both.
    const skipHeaders = ["transfer-encoding", "connection", "content-encoding", "content-length"];
    for (const [k, v] of r.headers.entries()) {
      if (!skipHeaders.includes(k.toLowerCase())) {
        res.setHeader(k, v);
      }
    }
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");

    // v5.47.0: stream the body instead of buffering (r.arrayBuffer() loaded
    // whole files into memory on both cascade hops — large G-code downloads
    // doubled RAM and delayed the first byte). fetchWithTimeout's timer only
    // guards until headers arrive, so slow bodies are never aborted midway.
    res.status(r.status);
    if (req.method === "HEAD" || !r.body) {
      return res.end();
    }
    pipeline(r.body, res, (err) => {
      if (err) {
        log("ERROR", `Proxy stream error ${req.method} ${targetPath}: ${err.message}`);
        res.destroy();
      }
    });
  } catch (e) {
    log("ERROR", `Proxy error: ${e.message}`);
    return res.status(502).json({ error: e.message });
  }
}

function wcPath(req) {
  const p = req.params.path;
  return Array.isArray(p) ? p.join("/") : (p || "");
}


function errMsg(e) { return e.message || (e.cause && (e.cause.message || e.cause.code || String(e.cause))) || String(e); }

function sendJsonp(req, res, obj) {
  res.type("application/javascript");
  res.send(`${req.query.cb || "callback"}(${JSON.stringify(obj)});`);
}


/**
 * Settings changes and actions on this computer (open a browser or folder,
 * restart, remote-access mode) only from this computer. With remote access on,
 * other devices on the tailnet/LAN reach every endpoint without a password;
 * printing and the Device tab keep working for them, these don't. Sends the
 * JSONP error and returns false when the request is remote.
 */
function requireLocal(req, res, what) {
  if (isLocalRequest(req)) return true;
  log("WARN", `Refused ${what} from ${req.socket.remoteAddress}${req.headers["x-forwarded-for"] ? ` (via proxy for ${req.headers["x-forwarded-for"]})` : ""}`);
  sendJsonp(req, res, { ok: false, error: `${what} only works on the computer the Bridge runs on` });
  return false;
}

module.exports = { proxyToMoonraker, wcPath, errMsg, sendJsonp, requireLocal };
