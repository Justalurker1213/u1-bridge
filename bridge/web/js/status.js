// Live printer status: WebSocket connection, status updates, filament cards, offline bar.
function selFil(i){if(typeof openFilamentEditor==='function')openFilamentEditor(i);}
function refreshCtrl(){queryStatus();}
function queryStatus(){
bridgeGET('/printer/objects/query?extruder&extruder1&extruder2&extruder3&heater_bed&fan&fan_generic+cavity_fan&gcode_move&print_stats&display_status&filament_feed+left&filament_feed+right&led+cavity_led&virtual_sdcard&motion_report&idle_timeout&machine_state_manager',function(d){
if(d&&d.result&&d.result.status)upd(d.result.status);
});
}
var statusPollId=null;
function refreshFil(){loadFilamentInfo();}

var _wsFailCount=0;
function showOfflineBar(show){
var bar=$('offlineBar');
if(bar){if(show)bar.classList.add('show');else bar.classList.remove('show');}
}
function restartBridge(){
  // Try JSONP first (works when bridge is alive but WS disconnected)
  bridgeGET('/api/bridge/restart',function(d){
    if(d&&d.ok){showOfflineBar(false);setTimeout(function(){location.reload();},2000);}
    else{alert(t('restart_failed'));}
  });
  // If still offline after 3s, bridge process is likely dead — show manual instructions
  setTimeout(function(){
    if($('offlineBar')&&$('offlineBar').classList.contains('show')){
      alert(t('restart_manual'));
    }
  },5000);
}
function openFluidd(){openExternal(window.location.origin+'/fluidd/');}

function connect(){
if(ws&&ws.readyState<=1)return;
try{
ws=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/websocket');
ws.onopen=function(){console.log('[Bridge] WS connected');$('connStatus').textContent=t('online');_wsFailCount=0;showOfflineBar(false);ws.send(JSON.stringify({jsonrpc:"2.0",method:"printer.objects.subscribe",params:{objects:{toolhead:null,extruder:null,extruder1:null,extruder2:null,extruder3:null,heater_bed:null,print_stats:null,system_stats:null,display_status:null,fan:null,"fan_generic cavity_fan":null,"filament_feed left":null,"filament_feed right":null,filament_parameters:null,gcode_move:null,"led cavity_led":null,virtual_sdcard:null,motion_report:null,idle_timeout:null,machine_state_manager:null}},id:1}));bridgeGET('/api/bridge/pending_print',function(d){if(d&&d.filename)onPendingPrint(d.filename);else if(d&&d.upload&&d.upload.stage!=='done')showUploadModal(d.upload);});if(statusPollId)clearInterval(statusPollId);statusPollId=setInterval(queryStatus,2000);};
ws.onmessage=function(e){try{var m=JSON.parse(e.data);if(m.method==='notify_status_update')upd(m.params[0]);if(m.method==='notify_proc_stat_update')updSys(m.params[0]);if(m.method==='notify_bridge_event'){var evt=m.params[0],data=m.params[1]||{};if(evt==='pending_print'&&data.filename)onPendingPrint(data.filename);if(evt==='upload_progress')showUploadModal(data);if(evt==='print_start_progress')onPrintStartProgress(data);}if(m.result&&m.result.status)upd(m.result.status);if(m.id&&m.id===camRpcId){if(m.error){console.error('[Cam] RPC error:',m.error);showCamErr(t('cam_unavail'),'RPC: '+m.error.message);}else{console.log('[Cam] RPC ok, id='+m.id);}camRpcId=null;}}catch(err){console.error('[Bridge] WS message parse error:',err);}};
ws.onclose=function(){console.warn('[Bridge] WS closed, reconnecting in 3s');$('connStatus').textContent=t('reconnecting');_wsFailCount++;if(_wsFailCount>=3)showOfflineBar(true);if(statusPollId){clearInterval(statusPollId);statusPollId=null;}rt=setTimeout(connect,3000);};
ws.onerror=function(e){console.error('[Bridge] WS error:',e);$('connStatus').textContent=t('ws_error');};
}catch(e){_wsFailCount++;if(_wsFailCount>=3)showOfflineBar(true);rt=setTimeout(connect,3000);}
}

function upd(d){
for(var k in d){
if(D[k])Object.assign(D[k],d[k]);
else{var base=k.split(' ')[0];if(D[base])Object.assign(D[base],d[k]);}
}
var exts=[D.extruder,D.extruder1,D.extruder2,D.extruder3];
var ps=D.print_stats,ds=D.display_status;

for(var i=0;i<4;i++){
var e=exts[i];
if(e&&e.temperature!=null){$('t'+i+'Val').textContent=e.temperature.toFixed(0)+'/'+(e.target||0)+'°C';}
}
$('bedVal').textContent=(D.heater_bed.temperature!=null?D.heater_bed.temperature.toFixed(0):'--')+'/'+(D.heater_bed.target||0)+'°C';

if(D.fan.speed!=null){var f1=Math.round(D.fan.speed*100);$('fan1Val').textContent=f1+'%';$('fan1Slider').value=f1;}
if(D['fan_generic cavity_fan']&&D['fan_generic cavity_fan'].speed!=null){var f2=Math.round(D['fan_generic cavity_fan'].speed*100);$('fan2Val').textContent=f2+'%';$('fan2Slider').value=f2;}

if(D.gcode_move&&D.gcode_move.speed_factor!=null){var sp=Math.round(D.gcode_move.speed_factor*100);$('speedVal').textContent=sp+'%';document.querySelectorAll('[data-speed]').forEach(function(btn){btn.classList.remove('active');if(parseInt(btn.dataset.speed)===sp)btn.classList.add('active');});}

if(D['led cavity_led']&&D['led cavity_led'].white!=null){var ledOn=D['led cavity_led'].white>0;$('lightOn').className='tbtn'+(ledOn?' active':'');$('lightOff').className='tbtn'+(ledOn?'':' active');}

if(ps.state){
var s=ps.state;
$('jobName').textContent=ps.filename||t('idle');
if(s==='printing'){
var p=ds&&ds.progress!=null?(ds.progress*100).toFixed(0):'0';
$('jobPct').textContent=p+'%';$('jobBar').style.width=p+'%';
$('btnPause').style.display='inline-block';$('btnResume').style.display='none';$('btnCancel').style.display='inline-block';$('btnStart').style.display='none';
}else if(s==='paused'){
$('jobPct').textContent=t('paused');$('jobBar').style.width=(ds&&ds.progress?ds.progress*100:0)+'%';
$('btnPause').style.display='none';$('btnResume').style.display='inline-block';$('btnCancel').style.display='inline-block';$('btnStart').style.display='none';
}else{
var label=s==='complete'?t('complete'):s==='cancelled'?t('cancelled'):s==='error'?t('error'):t('idle');
$('jobPct').textContent=label;$('jobBar').style.width=s==='complete'?'100%':'0';
$('btnPause').style.display='none';$('btnResume').style.display='none';$('btnCancel').style.display='none';$('btnStart').style.display='inline-block';
}
if(ps.total_duration){var h=Math.floor(ps.total_duration/3600),m=Math.floor((ps.total_duration%3600)/60);$('jobTime').textContent=h+'h '+m+'m';}
if(ps.info&&ps.info.current_layer!=null){$('jobLayer').textContent=ps.info.current_layer+'/'+ps.info.total_layer;}
}
var devSt=getDeviceStatus();
$('jobStatusBadge').className='job-status-badge '+devSt.cls;
$('jobStatusText').textContent=t(devSt.key);
updFil();
if(typeof updToolheadPanel==='function')updToolheadPanel();
}

var filTypes=[],filColors=[],filSubTypes=[],filVendors=[];
function loadFilamentInfo(){
bridgeGET('/server/files/config/snapmaker/print_task.json',function(d){
if(!d)return;
filTypes=d.filament_type||[];
filColors=d.filament_color_rgba||[];
filSubTypes=d.filament_sub_type||[];
filVendors=d.filament_vendor||[];
updFil();
});
}
function updFil(){
var fl=D['filament_feed left'],fr=D['filament_feed right'];
var feeds={};
if(fl){if(fl.extruder0)feeds[0]=fl.extruder0;if(fl.extruder1)feeds[1]=fl.extruder1;}
if(fr){if(fr.extruder2)feeds[2]=fr.extruder2;if(fr.extruder3)feeds[3]=fr.extruder3;}

for(var i=0;i<4;i++){
var feed=feeds[i];
var detText='--',stateText='--',ftype='--';
if(feed){
detText=feed.filament_detected?t('loaded'):t('empty');
stateText=(feed.channel_state||'--').replace(/_/g,' ');
}
if(filTypes[i])ftype=filTypes[i]+(filSubTypes[i]?' '+filSubTypes[i]:'');
$('fil'+i+'type').textContent=ftype;
$('fil'+i+'det').textContent=detText;
$('fil'+i+'state').textContent=stateText;
if(filColors[i]){
var c=filColors[i];
var hex=/^#?[0-9a-fA-F]{6}/.test(c)?'#'+hex6(c):'';
if(hex){var fn=$('fil'+i).querySelector('.fil-num'),rgb=hexToRgb(hex);fn.style.background=hex;fn.style.color=(0.299*rgb[0]+0.587*rgb[1]+0.114*rgb[2])>160?'#333':'#fff';}
}else if(feed&&feed.filament_detected){
var colors=['#ff5722','#333','#8d6e63','#607d8b'];
try{$('fil'+i).querySelector('.fil-num').style.background=colors[i];}catch(e){}
}
}
}

function updSys(d){}
