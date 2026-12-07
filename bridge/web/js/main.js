// Startup: runs last, once every other script has loaded.
(function(){var img=new Image();img.onload=function(){camAvail=true;camProbing=false;$('camOffText').textContent=t('cam_off');};img.onerror=function(){var img2=new Image();img2.onload=function(){camAvail=true;camProbing=false;$('camOffText').textContent=t('cam_off');};img2.onerror=function(){camAvail=false;camProbing=false;$('camOffText').textContent=t('cam_unavail');};img2.src='/server/files/camera/monitor.jpg?_probe='+Date.now();};img.src='/api/bridge/cam_snapshot?_probe='+Date.now();})();

(function(){
$('connStatus').textContent=t('detecting');
var s=document.createElement('script');
s.src='/api/bridge/init-data.js';
s.onerror=function(){$('connStatus').textContent='Script load failed from '+location.origin;};
document.head.appendChild(s);
})();

bridgeGET('/api/bridge/config',function(d){
if(d&&d.upstream){
$('devIp').textContent=d.upstream.replace(/^https?:\/\//,'');
}else if(d&&d.printer_host){
$('devIp').textContent=d.printer_host+':'+(d.printer_port||80);
}
if(d&&d.version){
$('devVer').textContent='v'+d.version;
}
});

applyStrings();
connect();

var dbgAutoInterval=null;
