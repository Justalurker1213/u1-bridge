"use strict";
/** Everything else goes to the printer: Moonraker HTTP API, webcam, Fluidd requests. */
const express = require("express");
const { pipeline } = require("stream");
const { log } = require("../lib/log");
const { getBaseUrl, hasUpstreamTarget, moonrakerHeaders } = require("../lib/config");
const { fetchWithTimeout } = require("../lib/printer");
const { proxyToMoonraker, wcPath } = require("../lib/http");

const router = express.Router();

router.all("/api/{*path}", async (req, res) => {
  const p = wcPath(req);
  if (p.startsWith("bridge/")) return res.status(404).json({ error: "not_found" });
  return proxyToMoonraker(req, res, `/api/${p}`);
});

router.all("/access/{*path}", (req, res) => proxyToMoonraker(req, res, `/access/${wcPath(req)}`));

router.all("/server/{*path}", (req, res) => proxyToMoonraker(req, res, `/server/${wcPath(req)}`));
router.all("/printer/{*path}", (req, res) => proxyToMoonraker(req, res, `/printer/${wcPath(req)}`));
router.all("/machine/{*path}", (req, res) => proxyToMoonraker(req, res, `/machine/${wcPath(req)}`));

router.get("/webcam/{*path}", async (req, res) => {
  if (!hasUpstreamTarget()) return res.status(400).json({ error: "no_printer_configured" });
  const p = wcPath(req);
  const qs = req.url.includes("?") ? `?${req.url.split("?").slice(1).join("?")}` : "";
  const url = `${getBaseUrl()}/webcam/${p}${qs}`;
  try {
    const r = await fetchWithTimeout(url, { headers: moonrakerHeaders() }, 30000);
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
    log("DEBUG", `Webcam proxy: /webcam/${p} → ${r.status} (streaming)`);
    res.status(r.status);
    if (!r.body) return res.end();
    pipeline(r.body, res, (err) => {
      if (err) {
        log("ERROR", `Webcam stream error /webcam/${p}: ${err.message}`);
        res.destroy();
      }
    });
    return;
  } catch (e) {
    log("ERROR", `Webcam proxy error: ${e.message}`);
    return res.status(502).json({ error: e.message });
  }
});

router.all("/{*path}", async (req, res) => {
  const p = wcPath(req);
  if (!hasUpstreamTarget()) return res.status(503).json({ error: "no_printer_configured" });
  log("DEBUG", `Catch-all proxy: ${req.method} /${p}`);
  return proxyToMoonraker(req, res, `/${p}`);
});

module.exports = router;
