// Debug tab logs and the printer connection settings dialog.
function loadDebugLogs(){
  var level=$('dbgLevel').value;
  var url='/api/bridge/debug/logs.js?lines=300';
  if(level) url+='&level='+level;
  loadJS(url,function(d){
    if(!d){$('dbgLog').textContent='Error: no response';return;}
    $('dbgCount').textContent=d.total+' total, showing '+d.logs.length;
    var el=$('dbgLog');
    el.textContent=d.logs.join('\n');
    el.scrollTop=el.scrollHeight;
  });
}
function toggleDebugAuto(){
  if(dbgAutoInterval){clearInterval(dbgAutoInterval);dbgAutoInterval=null;$('dbgAutoBtn').textContent='Auto: OFF';$('dbgAutoBtn').style.color='#0f8bff';}
  else{dbgAutoInterval=setInterval(loadDebugLogs,2000);$('dbgAutoBtn').textContent='Auto: ON';$('dbgAutoBtn').style.color='#4caf50';loadDebugLogs();}
}

// Printer Settings Modal
function bridgeCopyText(text,btn){
  var done=function(){
    if(btn){var t=btn.textContent;btn.textContent='Copied!';setTimeout(function(){btn.textContent=t;},1200);}
  };
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(text).then(done,function(){done();});
  }else{
    var ta=document.createElement('textarea');ta.value=text;document.body.appendChild(ta);ta.select();
    try{document.execCommand('copy');}catch(_){}
    document.body.removeChild(ta);done();
  }
}
function showPrinterConfig(){
  var existing=document.getElementById('printerConfigModal');
  if(existing)existing.remove();
  bridgeGET('/api/bridge/config',function(d){
    var curHost=(d&&d.printer_host)||'';
    var curPort=(d&&d.printer_port)||80;
    var curBind=(d&&d.bind)||'127.0.0.1';
    var curUp=(d&&d.upstream)||'';
    var mode=curUp?'upstream':'printer';
    var inpStyle='width:100%;padding:8px 10px;border:1px solid #444;border-radius:6px;background:#0d1117;color:#e0e0e0;font-size:13px;box-sizing:border-box';
    var lblStyle='display:block;margin-bottom:4px;font-size:12px;color:#aaa;margin-top:8px';
    var overlay=document.createElement('div');
    overlay.className='modal-overlay';
    overlay.id='printerConfigModal';
    overlay.onclick=function(e){if(e.target===this)this.remove();};
    overlay.innerHTML='<div class="modal modal-dark" style="max-width:460px"><div class="modal-body"><div class="modal-section"><h3>Printer Connection</h3>'+
      '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:12px"><input type="radio" name="cfgMode" value="printer"'+(mode==='printer'?' checked':'')+' onchange="cfgModeChanged()">Local printer <span style="color:#666;font-size:11px">(on this network)</span></label>'+
      '<div id="cfgPrinterGroup" style="'+(mode==='printer'?'':'display:none')+'">'+
      '<label style="'+lblStyle+';margin-top:12px">IP Address</label>'+
      '<input id="cfgHost" value="'+escHtml(curHost)+'" placeholder="192.168.1.12" style="'+inpStyle+'">'+
      '<label style="'+lblStyle+'">Port</label>'+
      '<input id="cfgPort" value="'+escHtml(String(curPort))+'" type="number" style="'+inpStyle+'">'+
      '<label style="'+lblStyle+'">API Key <span style="color:#666;font-size:11px">(optional)</span></label>'+
      '<input id="cfgApiKey" value="'+(d&&d.has_apikey?'[saved]':'')+'" placeholder="Optional" style="'+inpStyle+'"></div>'+
      '<label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin-top:12px"><input type="radio" name="cfgMode" value="upstream"'+(mode==='upstream'?' checked':'')+' onchange="cfgModeChanged()">Remote Bridge <span style="color:#666;font-size:11px">(away from home, via Tailscale)</span></label>'+
      '<div id="cfgUpstreamGroup" style="'+(mode==='upstream'?'':'display:none')+'">'+
      '<label style="'+lblStyle+';margin-top:12px">Home Bridge URL</label>'+
      '<input id="cfgUpstream" value="'+escHtml(curUp)+'" placeholder="https://home-pc.tailxxxx.ts.net" style="'+inpStyle+'">'+
      '<div style="display:flex;align-items:center;gap:8px;margin-top:8px">'+
      '<button type="button" class="modal-btn modal-btn-cancel" style="padding:4px 12px;font-size:12px" onclick="testUpstream(this)">Test</button>'+
      '<span id="cfgUpTest" style="font-size:12px;color:#aaa"></span></div>'+
      '<div style="color:#666;font-size:11px;margin-top:8px;line-height:1.5">Run on your home PC once: <code style="color:#4fc3f7">tailscale serve --bg http://127.0.0.1:13628</code><br>This PC then reaches your printer through that Bridge — print confirm and webcam all work here.</div></div>'+
      '</div><div class="modal-section" style="margin-top:16px"><h3>Remote Access <span style="font-weight:normal;font-size:11px;color:#666">(Tailscale)</span></h3>'+
      '<div style="margin-top:10px;font-size:13px;color:#e0e0e0;line-height:2">'+
      '<label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input type="radio" name="cfgBind" value="127.0.0.1"'+(curBind==='127.0.0.1'?' checked':'')+'>Local only <span style="color:#666;font-size:11px">(127.0.0.1)</span></label>'+
      '<label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input type="radio" name="cfgBind" value="tailnet"'+(curBind==='tailnet'?' checked':'')+'>Tailnet only <span style="color:#4caf50;font-size:11px">(recommended)</span></label>'+
      '<label style="display:flex;align-items:center;gap:8px;cursor:pointer"><input type="radio" name="cfgBind" value="0.0.0.0"'+(curBind==='0.0.0.0'?' checked':'')+'>All interfaces <span style="color:#f44336;font-size:11px">(0.0.0.0, exposes LAN)</span></label>'+
      '</div><div id="cfgTsStatus" style="margin-top:10px;font-size:12px;color:#aaa">Detecting Tailscale...</div></div>'+
      '</div><div class="modal-actions" style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px;padding-top:12px;border-top:1px solid #333">'+
      '<button class="modal-btn modal-btn-cancel" onclick="document.getElementById(\'printerConfigModal\').remove()">Cancel</button>'+
      '<button class="modal-btn modal-btn-print" onclick="applyPrinterConfig()">Apply & Reconnect</button></div></div></div>';
    document.body.appendChild(overlay);
    // Fetch Tailscale state for the status area + remote URL hint
    bridgeGET('/api/bridge/tailscale_status',function(ts){
      var box=document.getElementById('cfgTsStatus');
      if(!box)return;
      if(ts&&ts.installed){
        var html='<span style="color:#4caf50">● Tailscale '+(ts.online?'online':'offline')+'</span><br>'+
          '<span style="color:#888">Tailnet IP:</span> '+escHtml(ts.ip||'')+'<br>';
        var recUrl=ts.magicdns_url||ts.remote_url;
        if(recUrl){
          html+='<div style="display:flex;align-items:center;gap:6px;margin-top:4px"><span style="color:#888">Remote URL:</span>'+
            '<code style="color:#4fc3f7;font-size:11px;word-break:break-all">'+escHtml(recUrl)+'</code>'+
            '<button type="button" class="modal-btn modal-btn-cancel" style="padding:2px 10px;font-size:11px" onclick="bridgeCopyText(\''+escHtml(recUrl)+'\',this)">Copy</button></div>'+
            '<div style="color:#666;font-size:11px;margin-top:4px">On an away PC: install this pack there, open its WebUI settings, pick Remote Bridge and paste this URL (Tailscale required).</div>';
        }
        box.innerHTML=html;
      }else{
        box.innerHTML='<span style="color:#f44336">● Tailscale not detected</span><br>'+
          '<span style="color:#888">Install it from</span> <a href="https://tailscale.com/download" target="_blank" style="color:#4fc3f7">tailscale.com</a> '+
          '<span style="color:#888">to print remotely over your private tailnet.</span>';
      }
    });
  });
}
function closePrinterConfig(){
  var el=document.getElementById('printerConfigModal');
  if(el)el.remove();
}
function cfgModeChanged(){
  var sel=document.querySelector('input[name="cfgMode"]:checked');
  var mode=sel?sel.value:'printer';
  document.getElementById('cfgPrinterGroup').style.display=mode==='printer'?'':'none';
  document.getElementById('cfgUpstreamGroup').style.display=mode==='upstream'?'':'none';
}
function testUpstream(btn){
  var box=document.getElementById('cfgUpTest');
  var u=document.getElementById('cfgUpstream').value.trim().replace(/\/+$/,'');
  if(!u){box.textContent='Enter a URL first';box.style.color='#ff9800';return;}
  if(!/^https?:\/\//.test(u))u='https://'+u;
  box.textContent='Testing...';box.style.color='#aaa';
  if(btn){btn.disabled=true;}
  bridgeGET('/api/bridge/test_upstream?url='+encodeURIComponent(u),function(d){
    if(btn){btn.disabled=false;}
    if(d&&d.ok){box.innerHTML='&#10003; '+escHtml(d.detail||'reachable');box.style.color='#4caf50';}
    else{box.innerHTML='&#10007; '+escHtml((d&&d.error)||'failed');box.style.color='#f44336';}
  });
}
function applyPrinterConfig(){
  var sel=document.querySelector('input[name="cfgMode"]:checked');
  var mode=sel?sel.value:'printer';
  var saveUrl,upstreamUrl='',host='',port='';
  if(mode==='upstream'){
    upstreamUrl=document.getElementById('cfgUpstream').value.trim().replace(/\/+$/,'');
    if(!upstreamUrl){document.getElementById('cfgUpstream').style.borderColor='#f44336';return;}
    if(!/^https?:\/\//.test(upstreamUrl))upstreamUrl='https://'+upstreamUrl;
    saveUrl='/api/bridge/save_config?target=upstream&url='+encodeURIComponent(upstreamUrl);
  }else{
    host=document.getElementById('cfgHost').value.trim();
    if(!host){document.getElementById('cfgHost').style.borderColor='#f44336';return;}
    port=document.getElementById('cfgPort').value||'80';
    var apikeyInput=document.getElementById('cfgApiKey').value.trim();
    // Only send API key if user typed a new value (don't overwrite saved key with empty)
    var apikeyParam=apikeyInput&&apikeyInput!=='[saved]'?'&apikey='+encodeURIComponent(apikeyInput):'';
    saveUrl='/api/bridge/save_config?target=printer&host='+encodeURIComponent(host)+'&port='+port+apikeyParam;
  }
  var bindSel=document.querySelector('input[name="cfgBind"]:checked');
  var newBind=bindSel?bindSel.value:'127.0.0.1';
  var hostBtn=document.querySelector('#printerConfigModal .modal-btn-print');
  if(hostBtn){hostBtn.disabled=true;hostBtn.textContent='Connecting...';}
  bridgeGET(saveUrl,function(d){
    if(!(d&&d.ok)){
      alert('Save failed: '+(d&&d.error||'no response'));
      if(hostBtn){hostBtn.disabled=false;hostBtn.textContent='Apply & Reconnect';}
      return;
    }
    bridgeGET('/api/bridge/set_remote_access?bind='+encodeURIComponent(newBind),function(rd){
      closePrinterConfig();
      var needsRestart=rd&&rd.needs_restart;
      if(mode==='upstream'){
        $('devIp').textContent=upstreamUrl.replace(/^https?:\/\//,'');
      }else{
        $('devIp').textContent=host+':'+port;
      }
      if(needsRestart){
        var what=newBind==='127.0.0.1'?'Remote access is now off':newBind==='tailnet'?'Remote access is now on for your tailnet':'Remote access is now on for your whole network';
        if(confirm(what+'. The Bridge needs to restart to apply this.\n\nRestart it now?')){restartBridge();return;}
        location.reload();
      }else{
        location.reload();
      }
    });
  });
}
