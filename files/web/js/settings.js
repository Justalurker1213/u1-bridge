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
function showPrinterConfig(){
  var existing=document.getElementById('printerConfigModal');
  if(existing)existing.remove();
  bridgeGET('/api/bridge/config',function(d){
    var curHost=(d&&d.printer_host)||'';
    var curPort=(d&&d.printer_port)||80;
    var hasKey=!!(d&&d.has_apikey);
    var inpStyle='width:100%;padding:8px 10px;border:1px solid #444;border-radius:6px;background:#0d1117;color:#e0e0e0;font-size:13px;box-sizing:border-box';
    var lblStyle='display:block;margin-bottom:4px;font-size:12px;color:#aaa;margin-top:8px';
    var overlay=document.createElement('div');
    overlay.className='modal-overlay';
    overlay.id='printerConfigModal';
    overlay.onclick=function(e){if(e.target===this)this.remove();};
    overlay.innerHTML='<div class="modal modal-dark" style="max-width:460px"><div class="modal-body"><div class="modal-section"><h3>Printer Connection</h3>'+
      '<label style="'+lblStyle+';margin-top:12px">IP Address</label>'+
      '<input id="cfgHost" value="'+escHtml(curHost)+'" placeholder="192.168.1.12" style="'+inpStyle+'">'+
      '<label style="'+lblStyle+'">Port</label>'+
      '<input id="cfgPort" value="'+escHtml(String(curPort))+'" type="number" style="'+inpStyle+'">'+
      '<label style="'+lblStyle+'">API Key <span style="color:#666;font-size:11px">(optional)</span></label>'+
      '<input id="cfgApiKey" value="" placeholder="'+(hasKey?'Saved — enter a new key to replace':'Optional')+'" style="'+inpStyle+'">'+
      (hasKey?'<label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:12px;color:#aaa;cursor:pointer"><input type="checkbox" id="cfgClearKey">Clear saved API key</label>':'')+
      '</div>'+
      '</div><div class="modal-actions" style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px;padding-top:12px;border-top:1px solid #333">'+
      '<button class="modal-btn modal-btn-cancel" onclick="closePrinterConfig()">Cancel</button>'+
      '<button class="modal-btn modal-btn-print" onclick="applyPrinterConfig()">Apply &amp; Reconnect</button></div></div></div>';
    document.body.appendChild(overlay);
  });
}
function closePrinterConfig(){
  var el=document.getElementById('printerConfigModal');
  if(el)el.remove();
}
function applyPrinterConfig(){
  var host=document.getElementById('cfgHost').value.trim();
  if(!host){document.getElementById('cfgHost').style.borderColor='#f44336';return;}
  var port=document.getElementById('cfgPort').value||'80';
  var apikeyInput=document.getElementById('cfgApiKey').value.trim();
  var clearKeyEl=document.getElementById('cfgClearKey');
  var clearKey=!!(clearKeyEl&&clearKeyEl.checked);
  var apikeyParam=clearKey?'&clear_apikey=1':(apikeyInput?'&apikey='+encodeURIComponent(apikeyInput):'');
  var saveUrl='/api/bridge/save_config?host='+encodeURIComponent(host)+'&port='+encodeURIComponent(port)+apikeyParam;
  var hostBtn=document.querySelector('#printerConfigModal .modal-btn-print');
  if(hostBtn){hostBtn.disabled=true;hostBtn.textContent='Connecting...';}
  bridgeGET(saveUrl,function(d){
    if(!(d&&d.ok)){
      alert('Save failed: '+(d&&d.error||'no response'));
      if(hostBtn){hostBtn.disabled=false;hostBtn.textContent='Apply & Reconnect';}
      return;
    }
    closePrinterConfig();
    $('devIp').textContent=host+':'+port;
    location.reload();
  });
}
