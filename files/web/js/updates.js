// About -> Updates: check for updates, Update now, progress (server: updater.js).
function fmtWhen(ms){if(!ms)return '';var d=new Date(ms);return d.toLocaleDateString()+' '+d.toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});}
// Release notes are Markdown: show headings in bold and bullets as dots, drop ** markers
function fmtNotes(md){
return escHtml(String(md).replace(/\r/g,'').trim()).split('\n').map(function(l){
var m=/^#{1,6}\s+(.*)$/.exec(l);if(m)return '<b>'+m[1].replace(/\*\*/g,'')+'</b>';
return l.replace(/^(\s*)[-*]\s+/,'$1\u2022 ').replace(/\*\*(.+?)\*\*/g,'<b>$1</b>').replace(/`([^`]+)`/g,'$1');
}).join('\n');
}
function setUpdateBadge(on,ver){
var n=$('navAbout');if(n)n.classList.toggle('has-update',!!on);
var p=$('updPill');if(p){p.style.display=on?'inline-block':'none';p.textContent=on?'Update v'+ver:'';}
}
function checkUpdate(force){
var el=$('updateStatus');
if(updPollId)return; // an update is running; the poller keeps the card current
if(updChecking)return;
updChecking=true;
var btn=$('updCheckBtn');if(btn&&force){btn.disabled=true;btn.textContent='Checking...';}
if(el&&(force||!updInfo))el.innerHTML='<div class="upd-muted" style="margin-top:10px">Checking for updates...</div>';
bridgeGET('/api/bridge/check_update'+(force?'?force=1':''),function(d){
updChecking=false;
if(btn){btn.disabled=false;btn.textContent='Check for updates';}
if(!d){if(el)el.innerHTML='<div class="upd-card err">Couldn\'t reach the Bridge to check for updates.</div>';return;}
updInfo=d;
setUpdateBadge(d.newer,d.latest);
if(d.update&&UPD_BUSY[d.update.state]){updTarget=d.update.version;startUpdatePoll();}
renderUpdate();
});
}
function lastResultHtml(r){
if(!r||!r.version||(r.at&&Date.now()-r.at>24*3600*1000))return '';
if(r.ok)return '<div class="upd-card ok">&#10003; '+escHtml(r.message&&r.message!=='Finishing the update'?r.message:'Updated to v'+r.version)+'</div>';
return '<div class="upd-card err"><b>The update to v'+escHtml(r.version)+' didn\'t finish.</b><br>'+escHtml(r.error||'')+'</div>';
}
function renderUpdate(){
var el=$('updateStatus'),d=updInfo;if(!el||!d)return;
if(d.current)$('updCur').textContent='v'+d.current;
var u=d.update||{state:'idle'};
if(UPD_BUSY[u.state]){el.innerHTML=updateProgressHtml(u);return;}
var h=lastResultHtml(d.lastResult);
if(u.state==='failed'){
h+='<div class="upd-card err"><b>Update failed.</b><br>'+escHtml(u.error||'Unknown error')+'</div>';
}
if(d.error&&!d.latest){
h+='<div class="upd-card err">Couldn\'t check for updates: '+escHtml(d.error)+'</div>';
}else if(d.newer){
h+='<div class="upd-card new"><b>v'+escHtml(d.latest)+' is available</b>'+(d.publishedAt?' <span class="upd-muted">('+escHtml(new Date(d.publishedAt).toLocaleDateString())+')</span>':'');
if(d.notes)h+='<pre class="upd-notes">'+fmtNotes(d.notes)+'</pre>';
h+='<div class="upd-actions">';
if(d.canInstall&&d.local){
h+='<button class="modal-btn modal-btn-print" style="padding:7px 18px;font-size:13px" onclick="startUpdate()">'+(u.state==='failed'?'Try again':'Update now')+'</button>';
}
h+='<a href="javascript:void(0)" data-url="'+escHtml(d.url)+'" onclick="openExternal(this.dataset.url)" style="font-size:12px;color:var(--primary)">Release page</a></div>';
if(!d.canInstall)h+='<div class="upd-muted" style="margin-top:8px">'+escHtml(d.reason)+'</div>';
else if(!d.local)h+='<div class="upd-muted" style="margin-top:8px">Open the Device tab on the computer the Bridge runs on to update it.</div>';
else h+='<div class="upd-muted" style="margin-top:8px">'+(d.platform==='win32'
?'Windows asks for permission, then BambuStudio closes, the update installs and BambuStudio reopens by itself (about a minute). Your settings are kept.'
:'The Bridge restarts on the new version; your settings are kept. Printer profiles aren\'t changed: if the notes mention profile changes, also run ./files/scripts/reinstall.sh from the release ZIP.')+'</div>';
h+='</div>';
}else if(d.latest){
h+='<div class="upd-muted" style="margin-top:10px;color:var(--success)">&#10003; You\'re on the latest version'+(d.checkedAt?' <span class="upd-muted">(checked '+escHtml(fmtWhen(d.checkedAt))+')</span>':'')+'</div>';
}
el.innerHTML=h;
}
function updateProgressHtml(u){
var v=escHtml(u.version||updTarget),title='',detail='',pct=-1,win=updInfo&&updInfo.platform==='win32';
switch(u.state){
case 'downloading':title='Downloading v'+v+'...';if(u.total){pct=Math.min(100,Math.round(100*(u.received||0)/u.total));detail=fmtMB(u.received||0)+' of '+fmtMB(u.total);}break;
case 'extracting':title='Checking and unpacking v'+v+'...';break;
case 'launching':title=win?'Approve the Windows permission prompt':'Starting the installer...';detail=win?'Look for the "Do you want to allow this app to make changes" prompt (it may be behind this window). BambuStudio then closes and reopens by itself.':'';break;
case 'waiting':title='BambuStudio is closing to install v'+v;detail='It reopens by itself when the update is done (about a minute). If it asks to save your project, answer it so it can close.';pct=100;break;
case 'installing':title='Installing v'+v+'...';detail=escHtml(u.message||'');break;
case 'restarting':title='Restarting the Bridge on v'+v+'...';detail='This page reloads when it\'s back.';break;
}
return '<div class="upd-card new"><b>'+title+'</b>'+(detail?'<div class="upd-muted" style="margin-top:4px">'+detail+'</div>':'')
+'<div class="upd-bar'+(pct<0?' indet':'')+'"><div style="width:'+(pct<0?0:pct)+'%"></div></div></div>';
}
function startUpdate(){
var st=(D.print_stats&&D.print_stats.state)||'',printing=st==='printing'||st==='paused',win=updInfo&&updInfo.platform==='win32';
var msg=win?'BambuStudio will close, install the update and reopen by itself. This takes about a minute.\n\nSave your project first: if it has unsaved changes, BambuStudio asks before closing.':'';
if(printing)msg+=(msg?'\n\n':'')+'A print is running. It keeps going on the printer, but the Bridge restarts during the update.';
if(msg&&!confirm(msg+'\n\nUpdate now?'))return;
updTarget=updInfo?updInfo.latest:'';
var el=$('updateStatus');if(el)el.innerHTML=updateProgressHtml({state:'downloading',version:updTarget});
bridgeGET('/api/bridge/update_start',function(d){
if(!d){if(updInfo)updInfo.update={state:'failed',error:'The Bridge didn\'t answer.'};renderUpdate();return;}
if(d.error){updInfo.update=d.update&&UPD_BUSY[d.update.state]?d.update:{state:'failed',error:d.error};renderUpdate();if(UPD_BUSY[updInfo.update.state])startUpdatePoll();return;}
updInfo.update=d.update;renderUpdate();startUpdatePoll();
});
}
var updMissed=0;
function startUpdatePoll(){
if(updPollId)return;
updMissed=0;
updPollId=setInterval(function(){
bridgeGET('/api/bridge/update_status',function(d){
if(!d){ // Bridge restarting
updMissed++;
if(updInfo&&updInfo.update&&updInfo.update.state!=='restarting'&&updMissed>2){updInfo.update={state:'restarting',version:updTarget};renderUpdate();}
if(updMissed>120){clearInterval(updPollId);updPollId=null;updInfo.update={state:'failed',error:'The Bridge hasn\'t come back after 2 minutes. Check bridge.log, or reinstall from the release ZIP.'};renderUpdate();}
return;
}
updMissed=0;
if(updTarget&&d.current===updTarget){ // new version is running
clearInterval(updPollId);updPollId=null;
updInfo.update={state:'idle'};updInfo.lastResult={ok:true,version:updTarget,at:Date.now()};updInfo.newer=false;
setUpdateBadge(false);renderUpdate();
setTimeout(function(){location.reload();},1500);
return;
}
updInfo.update=d.update;if(d.lastResult)updInfo.lastResult=d.lastResult;
if(!UPD_BUSY[d.update.state]){clearInterval(updPollId);updPollId=null;}
renderUpdate();
});
},1000);
}
// Quiet check shortly after load: the About dot and the version pill
setTimeout(function(){checkUpdate(false);},4000);
