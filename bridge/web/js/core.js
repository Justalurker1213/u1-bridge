// Shared helpers: JSONP calls to the Bridge (BambuStudio's webview blocks
// fetch/XHR, so requests are <script> loads), escaping, strings, element lookup.
document.addEventListener('click',function(e){
if(!e.target.closest('.map-dropdown')){
document.querySelectorAll('.map-dropdown-list').forEach(function(el){el.classList.remove('open');});
}
});
var ws=null,rt=null,camOn=false,camAvail=false,camProbing=true,camPollId=null,camErrCount=0,step=10,selToolIdx=0;
var swReady=(function(){
if(!('serviceWorker' in navigator))return Promise.resolve();
return navigator.serviceWorker.getRegistrations().then(function(regs){
var unregPromises=regs.map(function(reg){return reg.unregister();});
return Promise.all(unregPromises).then(function(){
if(regs.length>0)console.log('[Bridge] Unregistered '+regs.length+' Service Worker(s)');
});
}).catch(function(e){console.warn('[Bridge] SW cleanup error:',e);});
})();
var INIT_DATA=null;
function onInitData(d){
INIT_DATA=d;
if(!d||!d.result||!d.result.status)return;
for(var k in d.result.status){if(D[k])Object.assign(D[k],d.result.status[k]);}
loadFilamentInfo();
upd({});
$('connStatus').textContent='Online';
}
var _jscb=0;
function loadJS(url,cb){
var cbName='_jscb'+(_jscb++);
var s=document.createElement('script');
// Cleanup both the global callback and the <script> tag to prevent DOM leak
var cleanup=function(){
  try{delete window[cbName];}catch(_){window[cbName]=undefined;}
  if(s.parentNode)s.parentNode.removeChild(s);
};
window[cbName]=function(d){cleanup();cb(d);};
s.src=url+(url.indexOf('?')>=0?'&':'?')+'cb='+cbName;
s.onerror=function(){cleanup();cb(null);};
document.head.appendChild(s);
}
// Colors from G-code / printer data go into style attributes: hex digits only
function hex6(c){var m=/^#?([0-9a-fA-F]{6})/.exec(String(c||''));return m?m[1]:'FFFFFF';}
function escHtml(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');}
function bridgeGET(path,cb){
if(path.indexOf('/api/bridge/')===0||path.indexOf('/api/gcode/')===0){
var jsPath=path.indexOf('?')>=0?path.replace('?','.js?'):path+'.js';
loadJS(jsPath,cb);
}else{
loadJS('/api/bridge/proxy.js?path='+encodeURIComponent(path),cb);
}
}
function bridgePOST(path,body,cb){
var qs='';
if(body){
var parts=[];
for(var k in body){
var v=body[k];
parts.push(encodeURIComponent(k)+'='+(typeof v==='boolean'?(v?'1':'0'):encodeURIComponent(String(v))));
}
qs=parts.join('&');
}
var url=path+'.js'+(qs?'?'+qs:'');
loadJS(url,cb||function(){});
}
function openExternal(url){
try{window.open(url,'_blank');}catch(e){}
bridgeGET('/api/bridge/open_external?url='+encodeURIComponent(url),function(d){
if(d&&d.error)console.warn('openExternal failed:',d.error);
});
}
var D={extruder:{},extruder1:{},extruder2:{},extruder3:{},heater_bed:{},toolhead:{},print_stats:{},system_stats:{},display_status:{},fan:{},'fan_generic cavity_fan':{},'filament_feed left':{},'filament_feed right':{},filament_parameters:{},gcode_move:{},'led cavity_led':{},virtual_sdcard:{},motion_report:{},idle_timeout:{},machine_state_manager:{}};
var toolNames=['extruder','extruder1','extruder2','extruder3'];
function t(k){return STRINGS[k]||k;}
// Fill elements marked data-i18n (text) / data-i18n-ph (placeholder) from STRINGS
function applyStrings(){
document.querySelectorAll('[data-i18n]').forEach(function(el){
var k=el.getAttribute('data-i18n');
if(STRINGS[k])el.textContent=STRINGS[k];
});
document.querySelectorAll('[data-i18n-ph]').forEach(function(el){
var k=el.getAttribute('data-i18n-ph');
if(STRINGS[k])el.placeholder=STRINGS[k];
});
}
function $(id){return document.getElementById(id)}
