"use strict";
/** HTTP helpers: JSONP replies, local-only actions, and streaming requests through to Moonraker. */
const crypto = require("crypto");
const fs = require("fs");
const { Readable, pipeline } = require("stream");
const { isLocalRequest } = require("../netUtils");
const { progressStream } = require("../upload_status");
const { log } = require("./log");
const { getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("./config");
const { fetchWithTimeout } = require("./printer");

/** Convert a Web ReadableStream (built-in fetch) or Node Readable to a Node Readable. */
function toNodeReadable(body) {
  if (!body) return null;
  return typeof body.pipe === "function" ? body : Readable.fromWeb(body);
}

/**
 * Build a multipart/form-data body as a Node Readable stream with known
 * Content-Length, reporting byte progress as the file buffer is streamed.
 */
function buildMultipartUpload({ fields = {}, fileField = "file", filename, buffer, onProgress }) {
  const boundary = `----U1BridgeForm${crypto.randomBytes(12).toString("hex")}`;
  const safeName = String(filename || "upload.gcode").replace(/[\r\n"]/g, "_");
  const parts = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined || v === null || v === "") continue;
    const safeKey = String(k).replace(/[\r\n"]/g, "_");
    parts.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${safeKey}"\r\n\r\n${String(v)}\r\n`,
      "utf-8"
    ));
  }
  const fileHead = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${fileField}"; filename="${safeName}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
    "utf-8"
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf-8");
  const contentLength = parts.reduce((n, b) => n + b.length, 0) + fileHead.length + buffer.length + tail.length;

  async function* gen() {
    for (const p of parts) yield p;
    yield fileHead;
    if (onProgress) {
      for await (const chunk of progressStream(buffer, onProgress)) yield chunk;
    } else {
      yield buffer;
    }
    yield tail;
  }
  return {
    body: Readable.from(gen()),
    duplex: "half",
    headers: {
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(contentLength),
    },
  };
}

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
    if (v !== undefined && !STRIP_PROXY_REQ_HEADERS.has(k.toLowerCase())) {
      headers[k] = Array.isArray(v) ? v.join(", ") : String(v);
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
        opts.duplex = "half";
        streamingUpload = reqContentType.includes("multipart") || req.path === "/server/files/upload";
      }
    }
    const r = streamingUpload
      ? await fetch(url, opts)
      : await fetchWithTimeout(url, opts);
    const contentType = r.headers.get("content-type") || "";
    log("DEBUG", `Proxy ${req.method} ${targetPath} → ${r.status} (${contentType}, streaming)`);

    // fetch() auto-decompresses gzip/deflate, so the body we forward is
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
    pipeline(toNodeReadable(r.body), res, (err) => {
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

/** Send an HTML file with data-theme="<dark|light>" injected on <html> to avoid light/dark flicker. */
function sendThemedHtml(res, filePath, theme) {
  let html = fs.readFileSync(filePath, "utf-8");
  if (theme === "dark" || theme === "light") {
    html = html.replace(/<html\b([^>]*)>/i, `<html$1 data-theme="${theme}">`);
  }
  res.type("html").send(html);
}

module.exports = { proxyToMoonraker, wcPath, errMsg, sendJsonp, requireLocal, toNodeReadable, buildMultipartUpload, sendThemedHtml };
