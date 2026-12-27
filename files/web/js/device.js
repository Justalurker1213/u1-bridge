// Device tab: tabs, camera, temperatures and motion controls, print job, file list, color matching.
function switchTab(tab){
  document.querySelectorAll('.nav-item').forEach(function(el){
    el.classList.remove('active');
    if(el.dataset.tab===tab) el.classList.add('active');
  });
  $('device-content').style.display=tab==='device'?'grid':'none';
  $('fluidd-content').style.display=tab==='fluidd'?'block':'none';
  $('debug-content').style.display=tab==='debug'?'flex':'none';
  $('about-content').style.display=tab==='about'?'block':'none';
  $('gcvt-content').style.display=tab==='gcvt'?'block':'none';
  $('spools-content').style.display=tab==='spools'?'block':'none';
  $('assistant-content').style.display=tab==='assistant'?'block':'none';
  if(tab==='spools'){var fr=$('spoolsFrame');if(!fr.src||fr.src.indexOf('/spoolman')<0)fr.src='/spoolman?embedded=1';}
  if(tab==='debug') loadDebugLogs();
  if(tab==='about'){$('aboutVer').textContent=$('devVer').textContent;$('updCur').textContent=$('aboutVer').textContent;checkUpdate(false);}
  if(tab==='gcvt') gcvtInit();
  if(tab==='assistant') asOpen();
}

var camRpcId=null;
function camRpc(method){
if(ws&&ws.readyState===1){
var id=Date.now();
camRpcId=id;
ws.send(JSON.stringify({jsonrpc:"2.0",method:method,params:{req_id:id},id:id}));
console.log('[Cam] RPC sent: '+method+', id='+id);
}else{
console.warn('[Cam] RPC failed: WS not ready, method='+method);
}
}
function camStartMonitor(){
bridgeGET('/api/bridge/cam_start_monitor',function(d){
if(d&&d.ok){
console.log('[Cam] start_monitor ok (server-side)');
if(d.url){camDynamicUrl=d.url;console.log('[Cam] dynamic URL: '+camDynamicUrl);}
}else if(d&&d.error){console.warn('[Cam] start_monitor error:',d.error);}
});
}
function camStopMonitor(){
bridgeGET('/api/bridge/cam_stop_monitor',function(d){
if(d&&d.ok){console.log('[Cam] stop_monitor ok (server-side)');}
else if(d&&d.error){console.warn('[Cam] stop_monitor error:',d.error);}
});
}
function toggleCam(){
camOn=!camOn;
if(camOn){
if(camProbing){camOn=false;showCamErr(t('detecting'),'');return;}
if(!camAvail){camOn=false;showCamErr(t('cam_unavail'),'');return;}
$('camPlay').style.display='none';$('camOffText').style.display='none';$('camErr').style.display='none';
camErrCount=0;
camStartMonitor();
pollCam();
camPollId=setInterval(pollCam,1000);
}else{
if(camPollId){clearInterval(camPollId);camPollId=null;}
camStopMonitor();
$('camImg').src='';$('camImg').style.display='none';$('camPlay').style.display='flex';$('camOffText').style.display='block';$('camOffText').textContent=camAvail?t('cam_off'):t('cam_unavail');$('camErr').style.display='none';
}
}
var camDynamicUrl=null;
function pollCam(){
var sep=camDynamicUrl&&camDynamicUrl.indexOf('?')>=0?'&':'?';
var url=camDynamicUrl?camDynamicUrl+sep+'_t='+Date.now():'/api/bridge/cam_snapshot?_t='+Date.now();
var img=new Image();
img.onload=function(){
$('camImg').src=url;
$('camImg').style.display='block';
camFrameOk();
};
img.onerror=function(){
var img2=new Image();
var url2='/server/files/camera/monitor.jpg?_t='+Date.now();
img2.onload=function(){
$('camImg').src=url2;
$('camImg').style.display='block';
camFrameOk();
};
img2.onerror=function(){camFrameErr();};
img2.src=url2;
};
img.src=url;
}
function camFrameOk(){camErrCount=0;}
function camFrameErr(){camErrCount++;if(camErrCount>=5){if(camPollId){clearInterval(camPollId);camPollId=null;}camOn=false;showCamErr(t('cam_unavail'),'');}}
function showCamErr(msg,hint){$('camPlay').style.display='none';$('camOffText').style.display='none';$('camErr').style.display='block';$('camErrMsg').textContent=msg;$('camErrHint').textContent=hint;}

function selTool(i,el){selToolIdx=i;setTimeout(function(){if(typeof updToolheadPanel==='function')updToolheadPanel();},0);document.querySelectorAll('.temp-item').forEach(function(t){t.classList.remove('active')});$('tItem'+i).classList.add('active');if(el){el.parentElement.querySelectorAll('.tool-tab').forEach(function(t){t.classList.remove('active')});el.classList.add('active');}}
function setStep(v,el){step=v;if(el){el.parentElement.querySelectorAll('.step-tab').forEach(function(t){t.classList.remove('active')});el.classList.add('active');}}
// Same speeds as Snapmaker Orca's device panel: XY F3600, Z F1800
function move(a,d){
if(typeof dxIsPrinting==='function'&&dxIsPrinting()){if(typeof dxToast==='function')dxToast('Not available while printing');return;}
gcode('G91\nG1 '+a+(step*d).toFixed(1)+(a==='Z'?' F1800':' F3600')+'\nG90');
}
function homeAll(){
if(typeof dxIsPrinting==='function'&&dxIsPrinting()){if(typeof dxToast==='function')dxToast('Not available while printing');return;}
gcode('G28');
}
function setToolTemp(i){var v=parseInt($('t'+i+'Set').value);if(isNaN(v))return;rpcCall("printer.control.extruder_temp",{temp:v,index:i});}
function setBedTemp(){var v=parseInt($('bedSet').value);if(isNaN(v))return;rpcCall("printer.control.bed_temp",{temp:v});}
function setLight(on){rpcCall("printer.control.led",{name:"cavity_led",white:on?1:0,red:on?1:0,green:on?1:0,blue:on?1:0});}
function setFan(name,pct){if(name==='fan'){rpcCall("printer.control.main_fan",{speed:pct});}else{rpcCall("printer.control.generic_fan",{name:name.replace('fan_generic ',''),speed:pct});}}
function setSpeed(pct){rpcCall("printer.control.print_speed",{percentage:pct});$('speedVal').textContent=pct+'%';document.querySelectorAll('[data-speed]').forEach(function(btn){btn.classList.remove('active');if(parseInt(btn.dataset.speed)===pct)btn.classList.add('active');});}
var _fanSliderTimers={};
function onFanSlider(name,val){val=parseInt(val);if(name==='fan'){$('fan1Val').textContent=val+'%';}else{$('fan2Val').textContent=val+'%';}if(_fanSliderTimers[name])clearTimeout(_fanSliderTimers[name]);_fanSliderTimers[name]=setTimeout(function(){setFan(name,val);},150);}
var ACTION_CODE_MAP={1:'st_homing2',2:'st_pei_detect',128:'st_resuming',129:'st_paused',130:'st_resuming2',131:'st_auto_reload',132:'st_check_tool',133:'st_auto_load2',134:'st_preextrude',135:'st_auto_unload',136:'st_bed_detect',192:'st_clean_nozzle',193:'st_clean_nozzle',194:'st_clean_nozzle',195:'st_clean_nozzle',196:'st_cal_toolhead',197:'st_cal_toolhead',198:'st_cal_toolhead',199:'st_cal_toolhead',200:'st_wiping',201:'st_cool_nozzle',256:'st_leveling',320:'st_cal_flow',321:'st_cal_flow',322:'st_cal_flow',323:'st_cal_flow',384:'st_cal_vib',512:'st_reset_pos',513:'st_sample_height',514:'st_adjust_wheels',515:'st_recheck',576:'st_auto_load',640:'st_unloading',704:'st_manual_load',768:'st_extruder_dock_cal',769:'st_check_park',770:'st_check_pick',832:'st_homing'};
var MAIN_STATE_MAP={0:'idle',1:'st_working',2:'st_xyz_cal',3:'st_bed_cal',4:'st_flow_cal',5:'st_vib_cal',6:'st_updating',7:'error',8:'st_spring',9:'st_auto_load',10:'st_unloading',11:'st_manual_load',12:'st_dock_cal',13:'st_homing',14:'st_offline'};
function getDeviceStatus(){
var ms=D.machine_state_manager||{};
var mainState=ms.main_state;
var actionCode=ms.action_code;
if(actionCode&&ACTION_CODE_MAP[actionCode])return{key:ACTION_CODE_MAP[actionCode],cls:'working'};
if(mainState!=null&&MAIN_STATE_MAP[mainState])return{key:MAIN_STATE_MAP[mainState],cls:mainState===0?'idle':mainState===7?'error':mainState===14?'idle':'working'};
var ps=D.print_stats||{};
if(ps.state==='printing')return{key:'printing',cls:'working'};
if(ps.state==='paused')return{key:'paused',cls:'paused'};
if(ps.state==='complete')return{key:'complete',cls:'complete'};
return{key:'idle',cls:'idle'};
}
function rpcCall(method,params){if(ws&&ws.readyState===1){ws.send(JSON.stringify({jsonrpc:"2.0",method:method,params:params,id:Date.now()}));return true;}else{alert(t('reconnecting'));return false;}}
function pausePrint(){gcode('PAUSE');}
function resumePrint(){gcode('RESUME');}
function cancelPrint(){if(confirm('Stop print?'))gcode('CANCEL_PRINT');}
function startPrint(){switchJobTab(1);}
function gcode(c){if(ws&&ws.readyState===1){ws.send(JSON.stringify({jsonrpc:"2.0",method:"printer.gcode.script",params:{script:c},id:Date.now()}));return true;}else{alert(t('reconnecting'));return false;}}

function switchJobTab(i){
$('jobStatus').style.display=i===0?'block':'none';
$('jobFiles').style.display=i===1?'block':'none';
$('jobHistory').style.display=i===2?'block':'none';
$('jobTabBtn0').style.color=i===0?'var(--primary)':'var(--text3)';
$('jobTabBtn1').style.color=i===1?'var(--primary)':'var(--text3)';
$('jobTabBtn2').style.color=i===2?'var(--primary)':'var(--text3)';
if(i===1)loadFiles();
if(i===2&&typeof loadHistory==='function')loadHistory();
}

function loadFiles(){
$('fileList').innerHTML='<div style="color:var(--text3);font-size:15px;padding:28px;text-align:center">'+t('loading')+'</div>';
bridgeGET('/server/files/list?root=gcodes',function(d){
if(!d||!d.result){$('fileList').innerHTML='<div style="color:var(--danger);font-size:15px;padding:28px;text-align:center">'+t('failed_files')+'</div>';return;}
var files=d.result||[];
files.sort(function(a,b){return(b.modified||0)-(a.modified||0)});
var html='';
files.slice(0,50).forEach(function(f){
var name=escHtml(f.path.replace('gcodes/',''));
var sz=f.size?(f.size/1048576).toFixed(1)+'MB':'';
html+='<div class="file-item" data-path="'+escHtml(f.path)+'" onclick="printFile(this.dataset.path)">';
html+='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>';
html+='<span class="fname">'+name+'</span><span style="font-size:13px;color:var(--text3);margin-left:6px">'+sz+'</span></div>';
});
$('fileList').innerHTML=html||'<div style="color:var(--text3);font-size:15px;padding:28px;text-align:center">'+t('no_files')+'</div>';
});
}

var pendingFilePath='';
var printTaskData=null;
var filamentMap=[0,1,2,3];
var mapRowIdx=[];
var gcodeMeta=null;
var printPlan=null;
// Manual filament picks survive the dialog being redrawn for the same file (traps.md #168)
var dialogPicks={name:'',picks:{}};
function spoolTempsPref(){try{return localStorage.getItem('spoolmanTemps')!=='0';}catch(_){return true;}}
function setSpoolTempsPref(on){try{localStorage.setItem('spoolmanTemps',on?'1':'0');}catch(_){}}
var FILAMENT_TYPES=['PLA','PETG','TPU','ABS','ASA','PA','PC','PVA','HIPS','PP','PEI','PEEK','PET','NYLON','CPE','FLEX'];
function extractFilType(s){if(!s)return '';var u=s.toUpperCase();for(var k=0;k<FILAMENT_TYPES.length;k++){if(u.indexOf(FILAMENT_TYPES[k])>=0)return FILAMENT_TYPES[k];}return u;}
function hexToRgb(h){h=h.replace('#','');if(h.length>6)h=h.substring(0,6);var n=parseInt(h,16);return[(n>>16)&255,(n>>8)&255,n&255];}
function rgbToLab(r,g,b){r/=255;g/=255;b/=255;r=r>0.04045?Math.pow((r+0.055)/1.055,2.4):r/12.92;g=g>0.04045?Math.pow((g+0.055)/1.055,2.4):g/12.92;b=b>0.04045?Math.pow((b+0.055)/1.055,2.4):b/12.92;var x=(r*0.4124564+g*0.3575761+b*0.1804375)/0.95047,y=(r*0.2126729+g*0.7151522+b*0.0721750)/1.00000,z=(r*0.0193339+g*0.1191920+b*0.9503041)/1.08883;x=x>0.008856?Math.pow(x,1/3):(7.787*x)+16/116;y=y>0.008856?Math.pow(y,1/3):(7.787*y)+16/116;z=z>0.008856?Math.pow(z,1/3):(7.787*z)+16/116;return[116*y-16,500*(x-y),200*(y-z)];}
function ciede2000(lab1,lab2){var L1=lab1[0],a1=lab1[1],b1=lab1[2],L2=lab2[0],a2=lab2[1],b2=lab2[2];var C1=Math.sqrt(a1*a1+b1*b1),C2=Math.sqrt(a2*a2+b2*b2);var Cab=(C1+C2)/2;var G=0.5*(1-Math.sqrt(Math.pow(Cab,7)/(Math.pow(Cab,7)+Math.pow(25,7))));var a1p=a1*(1+G),a2p=a2*(1+G);var C1p=Math.sqrt(a1p*a1p+b1*b1),C2p=Math.sqrt(a2p*a2p+b2*b2);var h1p=Math.atan2(b1,a1p);if(h1p<0)h1p+=2*Math.PI;var h2p=Math.atan2(b2,a2p);if(h2p<0)h2p+=2*Math.PI;var dLp=L2-L1;var dCp=C2p-C1p;var dhp;if(C1p*C2p===0){dhp=0;}else if(Math.abs(h2p-h1p)<=Math.PI){dhp=h2p-h1p;}else if(h2p-h1p>Math.PI){dhp=h2p-h1p-2*Math.PI;}else{dhp=h2p-h1p+2*Math.PI;}var dHp=2*Math.sqrt(C1p*C2p)*Math.sin(dhp/2);var Lbp=(L1+L2)/2;var Cbp=(C1p+C2p)/2;var hbp;if(C1p*C2p===0){hbp=h1p+h2p;}else if(Math.abs(h1p-h2p)<=Math.PI){hbp=(h1p+h2p)/2;}else if(h1p+h2p<2*Math.PI){hbp=(h1p+h2p+2*Math.PI)/2;}else{hbp=(h1p+h2p-2*Math.PI)/2;}var T=1-0.17*Math.cos(hbp-Math.PI/6)+0.24*Math.cos(2*hbp)+0.32*Math.cos(3*hbp+Math.PI/30)-0.20*Math.cos(4*hbp-63*Math.PI/180);var SL=1+0.015*(Lbp-50)*(Lbp-50)/Math.sqrt(20+(Lbp-50)*(Lbp-50));var SC=1+0.045*Cbp;var SH=1+0.015*Cbp*T;var RT;if(Math.abs(hbp-275*Math.PI/180)<=25*Math.PI/180){var RC=2*Math.sqrt(Math.pow(Cbp,7)/(Math.pow(Cbp,7)+Math.pow(25,7)));var dTheta=30*Math.PI/180*Math.exp(-Math.pow((hbp*180/Math.PI-275)/25,2));RT=-Math.sin(2*dTheta)*RC;}else{RT=0;}return Math.sqrt(Math.pow(dLp/SL,2)+Math.pow(dCp/SC,2)+Math.pow(dHp/SH,2)+RT*(dCp/SC)*(dHp/SH));}
function colorDist(a,b){var ra=hexToRgb(a),rb=hexToRgb(b);return ciede2000(rgbToLab(ra[0],ra[1],ra[2]),rgbToLab(rb[0],rb[1],rb[2]));}

// ── "Sending to printer" loading dialog (bridge upload_progress events) ──
var uplHidden=0,uplCloseTimer=null,uplSlowTimer=null,uplLastId=0;
