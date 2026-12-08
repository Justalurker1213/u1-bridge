"use strict";
/** HTTP helpers: JSONP replies, local-only actions, and streaming requests through to Moonraker. */
const { pipeline } = require("stream");
const fetch = require("node-fetch");
const { isLocalRequest } = require("../netUtils");
const { log } = require("./log");
const { getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("./config");
const { agentFor, fetchWithTimeout } = require("./printer");

const STRIP_PROXY_REQ_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "origin",
  "referer",
  "sec-fetch-site",
  "sec-fetch-mode",
  "sec-fetch-dest",
  "sec-fetch-user",
  "x-api-key",
]);

async function proxyToMoonraker(req, res, targetPath) {
  if (!hasUpstreamTarget()) return res.status(400).json({ error: "no_printer_configured" });

  const baseUrl = getBaseUrl();
  let url = `${baseUrl}${targetPath}`;
  const qs = req.url.includes("?") ? req.url.split("?").slice(1).join("?") : "";
  if (qs) url += `?${qs}`;
  log("DEBUG", `proxyToMoonraker: ${req.method} ${url} (req.url=${req.url})`);

  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (!STRIP_PROXY_REQ_HEADERS.has(k.toLowerCase())) {
      headers[k] = v;
    }
  }
  Object.assign(headers, moonrakerHeaders());

  try {
    const opts = { method: req.method, headers };
    const reqContentType = String(req.headers["content-type"] || "").toLowerCase();
    let streamingUpload = false;
    if (req.method !== "GET" && req.method !== "HEAD") {
      if (Buffer.isBuffer(req.body) && req.body.length > 0) {
        opts.body = req.body;
      } else if (typeof req.body === "string" && req.body.length > 0) {
        opts.body = req.body;
      } else if (req.body && typeof req.body === "object" && Object.keys(req.body).length > 0) {
        opts.body = JSON.stringify(req.body);
        opts.headers["content-type"] = "application/json";
      } else if (req.body === undefined && (req.headers["content-length"] || req.headers["transfer-encoding"])) {
        // Unparsed bodies (e.g. multipart/form-data uploads from Fluidd): stream directly
        opts.body = req;
        streamingUpload = reqContentType.includes("multipart") || req.path === "/server/files/upload";
      }
    }
    const r = streamingUpload
      ? await fetch(url, { agent: agentFor(url), ...opts })
      : await fetchWithTimeout(url, opts);
    const contentType = r.headers.get("content-type") || "";
    log("DEBUG", `Proxy ${req.method} ${targetPath} → ${r.status} (${contentType}, streaming)`);

    // node-fetch auto-decompresses gzip/deflate, so the body we forward is
    // already decoded — strip both content-encoding and content-length.
    const skipHeaders = ["transfer-encoding", "connection", "content-encoding", "content-length"];
    for (const [k, v] of r.headers.entries()) {
      if (!skipHeaders.includes(k.toLowerCase())) {
        res.setHeader(k, v);
      }
    }
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");

    // Stream the response body instead of buffering whole files in RAM.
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
