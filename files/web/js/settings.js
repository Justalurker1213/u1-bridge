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

// Theme sync with BambuStudio preferences (dark_color_mode)
function applyTheme(theme){
  var root=document.documentElement;
  if(theme==='dark'||theme==='light'){
    root.setAttribute('data-theme',theme);
  }else{
    root.removeAttribute('data-theme');
  }
  var frame=document.getElementById('spoolsFrame');
  if(frame&&frame.contentDocument&&frame.contentDocument.documentElement){
    try{
      if(theme==='dark'||theme==='light')frame.contentDocument.documentElement.setAttribute('data-theme',theme);
      else frame.contentDocument.documentElement.removeAttribute('data-theme');
    }catch(e){}
  }
  updateThemeBtn();
}

// Top-bar light/dark toggle. The Bridge saves the choice (picking the same
// theme as BambuStudio goes back to following BambuStudio).
var THEME_MOON='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg>';
var THEME_SUN='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg>';
function isDarkTheme(){
  var t=document.documentElement.getAttribute('data-theme');
  if(t==='dark')return true;
  if(t==='light')return false;
  return !!(window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches);
}
function updateThemeBtn(){
  var b=document.getElementById('themeBtn');
  if(!b)return;
  var dark=isDarkTheme();
  b.innerHTML=dark?THEME_SUN:THEME_MOON;
  var label=dark?'Switch to light mode':'Switch to dark mode';
  b.title=label;
  b.setAttribute('aria-label',label);
}
function toggleTheme(){
  var prev=document.documentElement.getAttribute('data-theme')||'';
  var next=isDarkTheme()?'light':'dark';
  applyTheme(next);
  if(typeof _lastThemeCheck!=='undefined')_lastThemeCheck=Date.now(); // don't let a focus re-check undo the click
  bridgeGET('/api/bridge/set_theme?theme='+next,function(d){
    if(!d||d.error){applyTheme(prev);return;}
    if(typeof d.theme==='string'&&d.theme)applyTheme(d.theme);
  });
}

// Printer switcher in top bar + Printer Settings Modal
var _cfgPrinters=[];
var _cfgEditId='';
var _cfgIsNew=false;

function renderTopbarPrinters(d){
  if(d&&typeof d.theme==='string')applyTheme(d.theme);
  var nameEl=$('devName');
  var selEl=$('printerSelect');
  var ipEl=$('devIp');
  var list=(d&&Array.isArray(d.printers))?d.printers:[];
  if(ipEl&&d&&d.printer_host){
    ipEl.textContent=d.printer_host+':'+(d.printer_port||80);
  }
  if(list.length>1&&selEl){
    if(nameEl)nameEl.style.display='none';
    selEl.style.display='';
    selEl.innerHTML='';
    for(var i=0;i<list.length;i++){
      var p=list[i];
      var opt=document.createElement('option');
      opt.value=p.id;
      opt.textContent=p.name||p.host;
      if(p.active)opt.selected=true;
      selEl.appendChild(opt);
    }
  }else{
    if(selEl)selEl.style.display='none';
    if(nameEl){
      nameEl.style.display='';
      nameEl.textContent=(d&&d.printer_name)||'U1';
    }
  }
}

function switchPrinter(id){
  if(!id)return;
  bridgeGET('/api/bridge/switch_printer?id='+encodeURIComponent(id),function(d){
    if(!(d&&d.ok)){
      alert('Switch failed: '+(d&&d.error||'no response'));
      return;
    }
    location.reload();
  });
}

function _fillPrinterForm(p,isNew){
  _cfgIsNew=!!isNew;
  _cfgEditId=(!isNew&&p&&p.id)||'';
  var titleEl=document.getElementById('cfgFormTitle');
  var nameEl=document.getElementById('cfgName');
  var hostEl=document.getElementById('cfgHost');
  var portEl=document.getElementById('cfgPort');
  var keyEl=document.getElementById('cfgApiKey');
  var clearWrap=document.getElementById('cfgClearKeyWrap');
  var clearEl=document.getElementById('cfgClearKey');
  var btnEl=document.querySelector('#printerConfigModal .modal-btn-print');
  if(titleEl)titleEl.textContent=isNew?'Add Printer':('Edit '+(p&&p.name||'Printer'));
  if(nameEl)nameEl.value=isNew?'':((p&&p.name)||'');
  if(hostEl){hostEl.value=isNew?'':((p&&p.host)||'');hostEl.style.borderColor='#444';}
  if(portEl)portEl.value=isNew?'80':String((p&&p.port)||80);
  var hasKey=!isNew&&!!(p&&p.has_apikey);
  if(keyEl){keyEl.value='';keyEl.placeholder=hasKey?'Saved \u2014 enter a new key to replace':'Optional';}
  if(clearWrap)clearWrap.style.display=hasKey?'flex':'none';
  if(clearEl)clearEl.checked=false;
  if(btnEl){btnEl.disabled=false;btnEl.textContent=isNew?'Add & Connect':'Apply & Reconnect';}
}

function showPrinterConfig(){
  var existing=document.getElementById('printerConfigModal');
  if(existing)existing.remove();
  bridgeGET('/api/bridge/config',function(d){
    _cfgPrinters=(d&&Array.isArray(d.printers))?d.printers:[];
    var active=null;
    for(var i=0;i<_cfgPrinters.length;i++){
      if(_cfgPrinters[i].active){active=_cfgPrinters[i];break;}
    }
    if(!active&&d&&d.printer_host){
      active={id:d.active_printer_id||'',name:d.printer_name||'U1',host:d.printer_host,port:d.printer_port||80,has_apikey:!!d.has_apikey,active:true};
    }
    var inpStyle='width:100%;padding:8px 10px;border:1px solid #444;border-radius:6px;background:#0d1117;color:#e0e0e0;font-size:13px;box-sizing:border-box';
    var lblStyle='display:block;margin-bottom:4px;font-size:12px;color:#aaa;margin-top:8px';
    var listHtml='';
    if(_cfgPrinters.length>0){
      listHtml='<div style="margin-bottom:14px"><div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px">'+
        '<span style="font-size:12px;color:#aaa">Saved Printers</span>'+
        '<button type="button" id="cfgAddBtn" style="background:#1f2937;color:#60a5fa;border:1px solid #374151;border-radius:4px;padding:3px 8px;font-size:11px;cursor:pointer">+ Add Printer</button></div>'+
        '<div id="cfgPrinterList" style="display:flex;flex-direction:column;gap:6px">';
      for(var j=0;j<_cfgPrinters.length;j++){
        var pr=_cfgPrinters[j];
        listHtml+='<div style="display:flex;align-items:center;gap:8px;padding:7px 9px;border:1px solid '+(pr.active?'#0f8bff':'#333')+';border-radius:6px;background:#11161d">'+
          '<div style="flex:1;min-width:0"><div style="font-size:13px;font-weight:600;color:#e0e0e0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">'+escHtml(pr.name||pr.host)+
          (pr.active?' <span style="font-size:10px;color:#4caf50;font-weight:400">(active)</span>':'')+'</div>'+
          '<div style="font-size:11px;color:#888">'+escHtml(pr.host+':'+pr.port)+'</div></div>'+
          (!pr.active?'<button type="button" class="cfg-switch-btn" data-id="'+escHtml(pr.id)+'" style="background:#0f8bff;color:#fff;border:none;border-radius:4px;padding:4px 8px;font-size:11px;cursor:pointer">Switch</button>':'')+
          '<button type="button" class="cfg-edit-btn" data-id="'+escHtml(pr.id)+'" style="background:#1f2937;color:#ccc;border:1px solid #374151;border-radius:4px;padding:4px 8px;font-size:11px;cursor:pointer">Edit</button>'+
          (_cfgPrinters.length>1?'<button type="button" class="cfg-del-btn" data-id="'+escHtml(pr.id)+'" style="background:none;color:#f87171;border:1px solid #444;border-radius:4px;padding:4px 7px;font-size:11px;cursor:pointer" title="Remove">\u2715</button>':'')+
          '</div>';
      }
      listHtml+='</div></div>';
    }
    var overlay=document.createElement('div');
    overlay.className='modal-overlay';
    overlay.id='printerConfigModal';
    overlay.onclick=function(e){if(e.target===this)this.remove();};
    overlay.innerHTML='<div class="modal modal-dark" style="max-width:480px"><div class="modal-body"><div class="modal-section"><h3>Printer Connection</h3>'+
      listHtml+
      '<div id="cfgFormTitle" style="font-size:12px;color:#aaa;font-weight:600;margin-top:4px">Edit Printer</div>'+
      '<label style="'+lblStyle+';margin-top:8px">Printer Name</label>'+
      '<input id="cfgName" value="" placeholder="Snapmaker U1" style="'+inpStyle+'">'+
      '<label style="'+lblStyle+'">IP Address</label>'+
      '<input id="cfgHost" value="" placeholder="192.168.1.12" style="'+inpStyle+'">'+
      '<label style="'+lblStyle+'">Port</label>'+
      '<input id="cfgPort" value="80" type="number" style="'+inpStyle+'">'+
      '<label style="'+lblStyle+'">API Key <span style="color:#666;font-size:11px">(optional)</span></label>'+
      '<input id="cfgApiKey" value="" placeholder="Optional" style="'+inpStyle+'">'+
      '<label id="cfgClearKeyWrap" style="display:none;align-items:center;gap:6px;margin-top:8px;font-size:12px;color:#aaa;cursor:pointer"><input type="checkbox" id="cfgClearKey">Clear saved API key</label>'+
      '</div>'+
      '</div><div class="modal-actions" style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px;padding-top:12px;border-top:1px solid #333">'+
      '<button class="modal-btn modal-btn-cancel" onclick="closePrinterConfig()">Cancel</button>'+
      '<button class="modal-btn modal-btn-print" onclick="applyPrinterConfig()">Apply &amp; Reconnect</button></div></div></div>';
    document.body.appendChild(overlay);
    _fillPrinterForm(active,!active);
    var addBtn=document.getElementById('cfgAddBtn');
    if(addBtn)addBtn.onclick=function(){_fillPrinterForm(null,true);document.getElementById('cfgName').focus();};
    var swBtns=overlay.querySelectorAll('.cfg-switch-btn');
    for(var s=0;s<swBtns.length;s++){
      swBtns[s].onclick=function(){switchPrinter(this.getAttribute('data-id'));};
    }
    var edBtns=overlay.querySelectorAll('.cfg-edit-btn');
    for(var e=0;e<edBtns.length;e++){
      edBtns[e].onclick=function(){
        var id=this.getAttribute('data-id');
        for(var k=0;k<_cfgPrinters.length;k++){
          if(_cfgPrinters[k].id===id){_fillPrinterForm(_cfgPrinters[k],false);break;}
        }
      };
    }
    var delBtns=overlay.querySelectorAll('.cfg-del-btn');
    for(var dl=0;dl<delBtns.length;dl++){
      delBtns[dl].onclick=function(){
        var id=this.getAttribute('data-id');
        if(!confirm('Remove this saved printer?'))return;
        bridgeGET('/api/bridge/delete_printer?id='+encodeURIComponent(id),function(res){
          if(!(res&&res.ok)){alert('Delete failed: '+(res&&res.error||'no response'));return;}
          renderTopbarPrinters(res);
          showPrinterConfig();
        });
      };
    }
  });
}
function closePrinterConfig(){
  var el=document.getElementById('printerConfigModal');
  if(el)el.remove();
}
function applyPrinterConfig(){
  var nameEl=document.getElementById('cfgName');
  var name=nameEl?nameEl.value.trim():'';
  var host=document.getElementById('cfgHost').value.trim();
  if(!host){document.getElementById('cfgHost').style.borderColor='#f44336';return;}
  var port=document.getElementById('cfgPort').value||'80';
  var apikeyInput=document.getElementById('cfgApiKey').value.trim();
  var clearKeyEl=document.getElementById('cfgClearKey');
  var clearKey=!!(clearKeyEl&&clearKeyEl.checked);
  var apikeyParam=clearKey?'&clear_apikey=1':(apikeyInput?'&apikey='+encodeURIComponent(apikeyInput):'');
  var idParam=_cfgIsNew?'&new_printer=1':(_cfgEditId?'&id='+encodeURIComponent(_cfgEditId):'');
  var nameParam=name?'&name='+encodeURIComponent(name):'';
  var saveUrl='/api/bridge/save_config?host='+encodeURIComponent(host)+'&port='+encodeURIComponent(port)+nameParam+idParam+apikeyParam;
  var hostBtn=document.querySelector('#printerConfigModal .modal-btn-print');
  if(hostBtn){hostBtn.disabled=true;hostBtn.textContent='Connecting...';}
  bridgeGET(saveUrl,function(d){
    if(!(d&&d.ok)){
      alert('Save failed: '+(d&&d.error||'no response'));
      if(hostBtn){hostBtn.disabled=false;hostBtn.textContent=_cfgIsNew?'Add & Connect':'Apply & Reconnect';}
      return;
    }
    closePrinterConfig();
    renderTopbarPrinters(d);
    location.reload();
  });
}
