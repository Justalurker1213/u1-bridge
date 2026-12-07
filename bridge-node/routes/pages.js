"use strict";
/** Pages: the Device tab (WebUI), Fluidd, the setup page. */
const fs = require("fs");
const path = require("path");
const express = require("express");
const { isLocalRequest } = require("../netUtils");
const { isValidPrinterHost, normalizeUpstreamUrl, escapeHtml } = require("../security");
const { WEB_DIR } = require("../lib/paths");
const { log } = require("../lib/log");
const { printerConfig, loadConfig, saveConfig, getBaseUrl, hasUpstreamTarget } = require("../lib/config");
const { wcPath } = require("../lib/http");

const router = express.Router();

const fluiddDir = path.join(WEB_DIR, "dist");

router.get("/fluidd/config.json", (req, res) => {
  const configPath = path.join(fluiddDir, "config.json");
  try {
    const config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    log("DEBUG", `Fluidd config.json served, endpoints=${JSON.stringify(config.endpoints)}`);
    res.json(config);
  } catch (e) {
    log("ERROR", `Failed to serve Fluidd config: ${e.message}`);
    res.status(500).json({ error: e.message });
  }
});

if (fs.existsSync(fluiddDir)) {
  router.get("/fluidd/sw.js", (req, res) => {
    res.type("application/javascript");
    res.send("self.addEventListener('install',()=>{self.skipWaiting();});self.addEventListener('activate',()=>{self.registration.unregister();});");
    log("INFO", "Fluidd Service Worker blocked (auto-unregister)");
  });
  router.get("/fluidd/manifest.webmanifest", (req, res) => {
    res.status(404).send("Disabled");
    log("INFO", "Fluidd PWA manifest blocked");
  });
  router.use("/fluidd", express.static(fluiddDir, { dotfiles: 'allow' }));
}

router.get("/fluidd/{*path}", (req, res) => {
  const indexPath = path.join(fluiddDir, "index.html");
  if (fs.existsSync(indexPath)) {
    log("DEBUG", `Fluidd SPA fallback: /fluidd/${wcPath(req)}`);
    return res.sendFile(indexPath, { dotfiles: 'allow' });
  }
  return res.status(404).send("Fluidd not found");
});

router.get(["/", "/webui.html"], (req, res) => {
  const { host, port, apikey, upstream } = req.query;

  // Always reload the saved config first so this page reflects the current state
  loadConfig();

  // Apply query-param updates (upstream: cascade to another Bridge; host: direct
  // printer) — from this computer only, and only well-formed values (the
  // address is shown on pages and used in URLs).
  const local = isLocalRequest(req);
  if (local && upstream !== undefined && normalizeUpstreamUrl(upstream)) {
    printerConfig.upstream = normalizeUpstreamUrl(upstream);
    saveConfig();
  } else if (local && host && isValidPrinterHost(String(host))) {
    printerConfig.host = host;
    printerConfig.port = parseInt(port) || 80;
    printerConfig.apikey = apikey || "";
    printerConfig.upstream = "";
    saveConfig();
  }

  if (!hasUpstreamTarget()) {
    return res.type("html").send(renderSetupPage());
  }

  const webuiPath = path.join(WEB_DIR, "webui.html");
  if (fs.existsSync(webuiPath)) return res.sendFile(webuiPath, { dotfiles: 'allow' });
  return res.type("html").send(renderFallbackPage());
});

router.get("/snapmaker.png", (req, res) => {
  const imgPath = path.join(WEB_DIR, "snapmaker.png");
  if (fs.existsSync(imgPath)) return res.sendFile(imgPath, { dotfiles: 'allow' });
  res.status(404).send("Not found");
});

// WebUI panel assets
// Device tab scripts and styles (bridge/web/js, bridge/web/css)
router.use("/js", express.static(path.join(WEB_DIR, "js"), { index: false, dotfiles: "ignore", cacheControl: false, etag: false }));
router.use("/css", express.static(path.join(WEB_DIR, "css"), { index: false, dotfiles: "ignore", cacheControl: false, etag: false }));

for (const asset of ["gcvt.js", "gcvt.css", "device_extras.js"]) {
  router.get(`/${asset}`, (req, res) => {
    const p = path.join(WEB_DIR, asset);
    if (fs.existsSync(p)) return res.sendFile(p, { dotfiles: "allow" });
    res.status(404).end();
  });
}

function renderSetupPage() {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>BambuStudio Bridge</title>
<style>*{box-sizing:border-box}body{font-family:system-ui,-apple-system,sans-serif;background:#1a1a2e;color:#e0e0e0;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0}.card{background:#16213e;border-radius:16px;padding:40px;max-width:520px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.3)}h1{color:#0f8bff;margin:0 0 8px;font-size:24px}.subtitle{color:#ff9800;margin:0 0 20px;font-size:14px}.scan-section{text-align:center;margin-bottom:24px}.scan-btn{padding:14px 32px;border:none;border-radius:12px;background:#0f8bff;color:#fff;font-size:16px;font-weight:600;cursor:pointer;transition:all .2s;display:inline-flex;align-items:center;gap:8px}.scan-btn:hover{background:#0a6fd6;transform:scale(1.02)}.scan-btn:disabled{opacity:.5;cursor:not-allowed;transform:none}.scan-result{margin-top:16px;font-size:13px;padding:10px 12px;border-radius:8px;display:none}.scan-result.found{display:block;background:#0a2e1a;border:1px solid #1a5c3a;color:#4caf50}.scan-result.none{display:block;background:#2e1a0a;border:1px solid #5c3a1a;color:#ff9800}.scan-result.error{display:block;background:#2e0a0a;border:1px solid #5c1a1a;color:#f44336}.printer-item{display:flex;align-items:center;gap:10px;padding:8px 10px;border-radius:6px;cursor:pointer;transition:all .15s;margin-top:6px}.printer-item:hover{background:rgba(15,139,255,.1)}.printer-item .p-ip{font-weight:600;color:#0f8bff}.printer-item .p-name{color:#888;font-size:12px}.divider{display:flex;align-items:center;gap:12px;margin:20px 0;color:#555;font-size:13px}.divider::before,.divider::after{content:'';flex:1;height:1px;background:#333}label{display:block;margin-bottom:4px;font-size:13px;color:#aaa}input{width:100%;padding:10px 12px;border:1px solid #333;border-radius:8px;background:#0d1117;color:#e0e0e0;font-size:14px;box-sizing:border-box;margin-bottom:12px}input:focus{outline:none;border-color:#0f8bff}.ip-row{display:flex;gap:8px;margin-bottom:12px}.ip-row input{flex:1;margin-bottom:0}button[type=submit]{width:100%;padding:12px;border:none;border-radius:8px;background:#0f8bff;color:#fff;font-size:15px;font-weight:600;cursor:pointer;transition:all .2s}button[type=submit]:hover{background:#0a6fd6}.hint{color:#555;font-size:12px;margin-top:16px;line-height:1.5}.hint code{background:#0d1117;padding:2px 6px;border-radius:4px;color:#888}</style></head><body>
<div class="card"><h1>&#x1F50C; BambuStudio Bridge</h1><p class="subtitle">No printer on this network — connect directly, or through a Bridge at home.</p>
<div class="scan-section"><button class="scan-btn" id="scanBtn" onclick="scanPrinters()">&#x1F50D; Scan Network</button><div class="scan-result" id="scanResult"></div></div>
<div class="divider">or enter manually</div>
<form id="setup"><label>Printer IP Address</label><div class="ip-row"><input id="host" placeholder="192.168.1.12"></div><label>Moonraker Port</label><input id="port" value="80" type="number"><label>API Key (optional)</label><input id="apikey" placeholder="Leave empty if trusted_clients is configured"><button type="submit">Connect</button></form>
<div class="divider">or connect to a remote Bridge</div>
<form id="setupRemote"><label>Remote Bridge URL <span style="color:#555">(away from home, via Tailscale)</span></label><input id="upstream" placeholder="https://home-pc.tailxxxx.ts.net"><button type="submit">Connect</button></form>
<p class="hint">Tip: Make sure your printer is powered on and connected to the same network. Add <code>trusted_clients: 192.168.0.0/16</code> to your <code>moonraker.conf</code> [authorization] section to skip API Key.<br>Remote Bridge: on your <b>home</b> PC run <code>tailscale serve --bg http://127.0.0.1:13628</code>, then paste its URL here — this PC talks to your printer through it.</p></div>
<script>function escHtml(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}function scanPrinters(){var btn=document.getElementById('scanBtn');var result=document.getElementById('scanResult');btn.disabled=true;btn.innerHTML='\\u23F3 Scanning...';result.className='scan-result';result.style.display='none';fetch('/api/bridge/scan?timeout=5').then(function(r){return r.json()}).then(function(d){btn.disabled=false;btn.innerHTML='\\uD83D\\uDD0D Scan Network';if(d.error){result.className='scan-result error';result.style.display='block';result.textContent='Scan error: '+d.error;return;}var printers=d.printers||[];if(printers.length===0){result.className='scan-result none';result.style.display='block';result.textContent='No Snapmaker printers found on your network.';return;}if(printers.length===1){var p=printers[0];document.getElementById('host').value=p.ip;result.className='scan-result found';result.style.display='block';result.innerHTML='Found: <b>'+escHtml(p.name)+'</b> at <b>'+escHtml(p.ip)+'</b>. Click Connect below.';}else{var html='Found '+printers.length+' printers (click to select):<br>';printers.forEach(function(p){html+='<div class="printer-item" data-ip="'+escHtml(p.ip)+'"><span class="p-name">'+escHtml(p.name)+'</span> <span class="p-ip">'+escHtml(p.ip)+'</span></div>';});result.className='scan-result found';result.style.display='block';result.innerHTML=html;result.querySelectorAll('.printer-item').forEach(function(el){el.onclick=function(){document.getElementById('host').value=el.dataset.ip;};});}}).catch(function(e){btn.disabled=false;btn.innerHTML='\\uD83D\\uDD0D Scan Network';result.className='scan-result error';result.style.display='block';result.textContent='Scan failed: '+e.message;});}document.getElementById('setup').onsubmit=function(e){e.preventDefault();var h=document.getElementById('host').value;var p=document.getElementById('port').value||'80';var k=document.getElementById('apikey').value;window.location.href='/?host='+encodeURIComponent(h)+'&port='+p+'&apikey='+encodeURIComponent(k);};document.getElementById('setupRemote').onsubmit=function(e){e.preventDefault();var u=document.getElementById('upstream').value.trim().replace(/\\/+$/,'');if(!u){document.getElementById('upstream').style.borderColor='#f44336';return;}if(!/^https?:\\/\\//.test(u)){u='https://'+u;}window.location.href='/?upstream='+encodeURIComponent(u);};</script></body></html>`;
}

function renderFallbackPage() {
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>BambuStudio Bridge</title>
<style>body{font-family:system-ui,sans-serif;background:#1a1a2e;color:#e0e0e0;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0}.card{background:#16213e;border-radius:16px;padding:40px;max-width:480px;width:90%;box-shadow:0 8px 32px rgba(0,0,0,.3)}h1{color:#0f8bff;margin:0 0 8px;font-size:24px}.info{color:#888;margin:0 0 16px;font-size:14px}a{color:#0f8bff}</style></head><body>
<div class="card"><h1>&#x1F50C; BambuStudio Bridge</h1><p class="info">Connected to <b>${escapeHtml(getBaseUrl())}</b></p><p class="info">Fluidd frontend not found. Access printer directly:<br><a href="${escapeHtml(getBaseUrl())}">${escapeHtml(getBaseUrl())}</a></p></div></body></html>`;
}

module.exports = router;
