// Printing: "Sending to Printer" progress, Confirm Print (filament mapping, options) and Start Print progress.
function fmtMB(b){return (b/1048576).toFixed(1)+' MB';}
function closeUploadModal(){
var m=document.getElementById('uploadModal');if(m)m.remove();
if(uplCloseTimer){clearTimeout(uplCloseTimer);uplCloseTimer=null;}
if(uplSlowTimer){clearTimeout(uplSlowTimer);uplSlowTimer=null;}
}
function hideUploadModal(){uplHidden=uplLastId||-1;closeUploadModal();}
function showUploadModal(st){
if(!st)return;
if(st.id&&st.id!==uplLastId){uplLastId=st.id;uplHidden=0;}
if(uplHidden&&uplHidden===(st.id||-1)&&st.stage!=='failed')return;
var stage=st.stage;
if(stage==='done'&&!st.print){stage='done_only';}
else if(stage==='done'){stage='loading';}
var active=stage!=='done_only'&&stage!=='failed';
var label={receiving:t('upl_receiving'),processing:t('upl_processing'),uploading:t('upl_uploading'),loading:t('upl_loading'),done_only:t('upl_done'),failed:t('upl_failed')}[stage]||t('loading');
var pct=-1;
if((stage==='receiving'||stage==='uploading')&&st.total>0)pct=Math.min(100,Math.round(st.received/st.total*100));
if(stage==='done_only')pct=100;
var icon=active?'<div class="upl-spinner"></div>':(stage==='failed'?'<div class="upl-icon err">\u2715</div>':'<div class="upl-icon ok">\u2713</div>');
var fname=st.filename?String(st.filename).replace('gcodes/',''):'';
var cur=document.getElementById('uploadModal');
if(cur&&cur.dataset.stage===stage&&cur.dataset.file===fname&&cur.dataset.indet===String(pct<0)){
// Same stage: patch progress in place so the spinner/bar animations don't restart every tick
var fill=cur.querySelector('.upl-fill');if(fill&&pct>=0)fill.style.width=pct+'%';
var pd=cur.querySelector('.upl-prog');if(pd&&pct>=0)pd.innerHTML='<span>'+fmtMB(st.received||0)+' / '+fmtMB(st.total)+'</span><span>'+pct+'%</span>';
armUploadTimers(stage,active);return;
}
var html='<div class="modal modal-dark upl-modal"><h2>'+t('upl_title')+'</h2><div class="modal-body">';
html+='<div class="upl-row">'+icon+'<div><div class="upl-stage">'+escHtml(label)+'</div>'+(fname?'<div class="upl-file">'+escHtml(fname)+'</div>':'')+'</div></div>';
if(stage!=='failed'){
html+='<div class="upl-bar'+(pct<0?' indet':'')+'"><div class="upl-fill" style="width:'+(pct<0?0:pct)+'%"></div></div>';
if(pct>=0&&st.total>0)html+='<div class="upl-detail upl-prog"><span>'+fmtMB(st.received||0)+' / '+fmtMB(st.total)+'</span><span>'+pct+'%</span></div>';
}else{
html+='<div class="upl-err">'+escHtml(st.error||'')+'</div>';
}
html+='<div class="upl-detail" id="uplSlow" style="display:none">'+t('upl_slow')+'</div>';
html+='</div><div class="modal-actions">';
html+=active?'<button class="modal-btn modal-btn-cancel" onclick="hideUploadModal()">'+t('upl_hide')+'</button>':'<button class="modal-btn modal-btn-cancel" onclick="closeUploadModal()">'+t('upl_close')+'</button>';
html+='</div></div>';
var m=document.getElementById('uploadModal');
if(!m){m=document.createElement('div');m.className='modal-overlay';m.id='uploadModal';document.body.appendChild(m);}
var slowShown=document.getElementById('uplSlow')&&document.getElementById('uplSlow').style.display!=='none';
m.innerHTML=html;
m.dataset.stage=stage;m.dataset.file=fname;m.dataset.indet=String(pct<0);
if(slowShown&&active)document.getElementById('uplSlow').style.display='block';
armUploadTimers(stage,active);
}
function armUploadTimers(stage,active){
if(uplCloseTimer){clearTimeout(uplCloseTimer);uplCloseTimer=null;}
if(stage==='done_only')uplCloseTimer=setTimeout(closeUploadModal,1500);
// No event for a while while waiting (e.g. printer slow to answer metadata) → reassure + allow hiding
if(uplSlowTimer)clearTimeout(uplSlowTimer);
uplSlowTimer=active?setTimeout(function(){var e=document.getElementById('uplSlow');if(e)e.style.display='block';},20000):null;
}

function onPendingPrint(filename){
pendingFilePath=filename;
var name=filename.replace('gcodes/','');
showUploadModal({id:uplLastId,stage:'done',print:true,filename:filename});
loadPrintDialog(name);
}

function printFile(path){
pendingFilePath=path;
var name=path.replace('gcodes/','');
loadPrintDialog(name,function(){doPrintSimple(path);});
}

// Print task (loaded filament), Moonraker metadata and the bridge's own scan of
// the G-code (print_plan: which slicer filaments are really used + Spoolman temps).
// The scan is what decides the mapping rows: Moonraker's metadata can still be
// unparsed right after an upload, which used to show every project filament.
function loadPrintDialog(name,noTaskFallback){
bridgeGET('/server/files/config/snapmaker/print_task.json',function(d){
printTaskData=d||{};
if(!d&&noTaskFallback){noTaskFallback();return;}
var meta=null,plan=null,left=2,shown=false;
var go=function(){if(shown)return;shown=true;gcodeMeta=meta;printPlan=plan&&plan.ok?plan:null;showPrintDialog(name,printTaskData,gcodeMeta,printPlan);};
var one=function(){if(--left===0)go();};
bridgeGET('/server/files/metadata?filename='+encodeURIComponent(name),function(m){meta=m&&m.result?m.result:null;one();});
bridgeGET('/api/bridge/print_plan?filename='+encodeURIComponent(name),function(p){plan=p;one();});
setTimeout(go,20000);
});
}

function spoolTempLine(phys,row){
var sm=printPlan&&printPlan.spoolman;
if(!sm||!sm.enabled)return '';
var st=sm.tools&&sm.tools[phys];
if(!st)return t('spool_no_spool').replace('{n}',phys+1);
if(!st.nozzle)return t('spool_no_temp').replace('{name}',st.name||('#'+st.spoolId));
var txt=t('spool_temp').replace('{t}',st.nozzle);
if(st.bed)txt+=' \u00B7 '+t('spool_bed').replace('{t}',st.bed);
var u=(printPlan.used||[]).filter(function(x){return x.tool===row;})[0];
if(u&&u.nozzle&&u.nozzle!==st.nozzle)txt+=' ('+t('spool_slicer').replace('{t}',u.nozzle)+')';
return txt;
}

function showPrintDialog(name,task,meta,plan){
closeUploadModal();
var mFilTypes=task.filament_type||[];
var mFilColors=task.filament_color_rgba||[];
var mFilExist=task.filament_exist||[];
var mFilSub=task.filament_sub_type||[];
var gFilTypes=[],gFilColors=[],gFilUsed=[],gFilWeight=[];
var estTime=0,estWeight=0;
if(meta){
if(meta.filament_type){gFilTypes=typeof meta.filament_type==='string'?meta.filament_type.split(';'):meta.filament_type;}
if(meta.filament_colour){gFilColors=typeof meta.filament_colour==='string'?meta.filament_colour.split(';'):meta.filament_colour;}
if(meta.filament_used_mm){if(typeof meta.filament_used_mm==='string'){gFilUsed=meta.filament_used_mm.split(';').map(Number);}else if(Array.isArray(meta.filament_used_mm)){gFilUsed=meta.filament_used_mm;}else{gFilUsed=[meta.filament_used_mm];}}
if(meta.filament_weight){if(typeof meta.filament_weight==='string'){gFilWeight=meta.filament_weight.split(';').map(Number);}else if(Array.isArray(meta.filament_weight)){gFilWeight=meta.filament_weight;}else{gFilWeight=[meta.filament_weight];}}
if(meta.estimated_time){estTime=Math.round(meta.estimated_time);}
if(meta.filament_weight_total){estWeight=meta.filament_weight_total;}
}
// G-code slot count is dynamic (BambuStudio projects may define 8+ colors);
// physical slots stay 4 (U1 has 4 toolheads). Only slots actually used by
// the gcode get a mapping row; fall back to all typed slots if usage data
// is unavailable.
// The bridge's own scan of the G-code is authoritative for which filaments print
if(plan&&plan.used&&plan.used.length){
var pc=plan.projectCount||0;
plan.used.forEach(function(u){if(u.tool+1>pc)pc=u.tool+1;});
var pT=[],pC=[],pU=[];
for(var q=0;q<pc;q++){pT.push(gFilTypes[q]||'');pC.push(gFilColors[q]||'');pU.push(0);}
plan.used.forEach(function(u){if(u.type)pT[u.tool]=u.type;if(u.color)pC[u.tool]=u.color;pU[u.tool]=u.mm>0?u.mm:1;});
gFilTypes=pT;gFilColors=pC;gFilUsed=pU;
}
var gCount=Math.max(gFilTypes.length,gFilColors.length,gFilUsed.length);
var hasUsage=gFilUsed.some(function(v){return v&&v>0;});
mapRowIdx=[];
for(var i=0;i<gCount;i++){
if(hasUsage?(gFilUsed[i]&&gFilUsed[i]>0):!!gFilTypes[i])mapRowIdx.push(i);
}
filamentMap=[];
for(var k=0;k<gCount;k++)filamentMap.push(k%4);
var assigned={};
for(var r=0;r<mapRowIdx.length;r++){
i=mapRowIdx[r];
if(gFilTypes[i]){
var gCore=extractFilType(gFilTypes[i]);
var gHex='#'+hex6(gFilColors[i]);
var candidates=[];
for(var j=0;j<4;j++){
if(mFilTypes[j]&&extractFilType(mFilTypes[j])===gCore){
var mHex='#'+hex6(mFilColors[j]);
candidates.push({idx:j,dist:colorDist(gHex,mHex),assigned:j in assigned});
}
}
candidates.sort(function(a,b){if(a.assigned!==b.assigned)return a.assigned?1:-1;return a.dist-b.dist;});
if(candidates.length>0){filamentMap[i]=candidates[0].idx;assigned[candidates[0].idx]=true;}
}
}
if(dialogPicks.name!==name)dialogPicks={name:name,picks:{}};
for(var pk in dialogPicks.picks){if(mapRowIdx.indexOf(+pk)>=0)filamentMap[+pk]=dialogPicks.picks[pk];}
var html='<div class="modal-overlay" id="printModal" onclick="if(event.target===this&&!psBusy)closePrintModal(true)">';
html+='<div class="modal modal-dark">';
html+='<h2>'+t('confirm_print')+'</h2>';
html+='<div class="modal-body">';
html+='<div class="modal-section"><h3>'+t('gcode_info')+'</h3>';
html+='<div style="font-size:14px;color:#e0e0e0;margin-bottom:8px;word-break:break-all">'+escHtml(name)+'</div>';
html+='<div class="modal-meta">';
if(estTime>0){
var h=Math.floor(estTime/3600),m=Math.floor((estTime%3600)/60);
html+='<div class="modal-meta-item"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><polyline points="12,6 12,12 16,14"/></svg><span class="meta-val">'+(h>0?h+'h ':'')+m+'m</span> '+t('estimated_time')+'</div>';
}
if(estWeight>0){
html+='<div class="modal-meta-item"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/></svg><span class="meta-val">'+estWeight.toFixed(1)+'g</span> '+t('estimated_weight')+'</div>';
}
html+='</div>';
html+='</div>';
html+='<div class="modal-section"><h3>'+t('filament_mapping')+'</h3>';
for(var rr=0;rr<mapRowIdx.length;rr++){
i=mapRowIdx[rr];
var gType=gFilTypes[i]||'';
var gColor=gFilColors[i]||'#FFFFFF';
var used=gFilUsed[i]&&gFilUsed[i]>0;
var gWeight=gFilWeight&&gFilWeight[i]?gFilWeight[i]:0;
gHex='#'+hex6(gColor);
var pIdx=filamentMap[i];
var pType=mFilTypes[pIdx]||'';
var match=gType&&pType&&extractFilType(gType)===extractFilType(pType);
var cls=used?(match?'matched':'mismatched'):'';
html+='<div class="modal-map-row '+cls+'">';
html+='<span class="modal-map-label">#'+(i+1)+'</span>';
html+='<div class="modal-map-dot" style="background:'+gHex+'"></div>';
html+='<div class="modal-map-info"><div class="modal-map-type">'+escHtml(gType||'—')+'</div>';
if(used&&gWeight>0)html+='<div class="modal-map-sub">'+gWeight.toFixed(1)+'g</div>';
var tl=spoolTempLine(pIdx,i);
html+='<div class="modal-map-sub" id="mapTemp'+i+'"'+(tl?'':' style="display:none"')+'>'+escHtml(tl)+'</div>';
html+='</div>';
html+='<span class="modal-map-arrow">&#8594;</span>';
html+='<div class="map-dropdown" id="dd'+i+'">';
html+='<div class="map-dropdown-current" onclick="toggleDropdown('+i+')">';
html+='<div class="dd-dot" style="background:#'+hex6(mFilColors[pIdx])+'"></div>';
html+='<span class="dd-type">'+t('physical_slot')+' '+(pIdx+1)+': '+escHtml(mFilTypes[pIdx]||'')+(mFilSub[pIdx]?' ('+escHtml(mFilSub[pIdx])+')':'')+'</span>';
html+='<span class="dd-arrow">&#9660;</span>';
html+='</div>';
html+='<div class="map-dropdown-list" id="ddList'+i+'">';
for(j=0;j<4;j++){
var mT=mFilTypes[j]||'';
var mC=hex6(mFilColors[j]);
var mS=mFilSub[j]||'';
var mE=mFilExist[j];
var isMatch=gType&&mT&&extractFilType(gType)===extractFilType(mT);
var act=j===pIdx?' active':'';
html+='<div class="map-dropdown-item'+act+'" onclick="selectDropdown('+i+','+j+');event.stopPropagation()">';
html+='<div class="dd-dot" style="background:#'+mC+'"></div>';
html+='<span class="dd-type">'+t('physical_slot')+' '+(j+1)+': '+escHtml(mT)+(mS?' ('+escHtml(mS)+')':'')+(mE?'':' ['+t('filament_none')+']')+'</span>';
if(isMatch)html+='<span class="dd-match" style="color:#4caf50">&#10003;</span>';
html+='</div>';
}
html+='</div></div>';
if(used){
if(match)html+='<span class="modal-map-status ok" id="mapSt'+i+'">&#10003;</span>';
else html+='<span class="modal-map-status warn" id="mapSt'+i+'">&#9888;</span>';
}
html+='</div>';
}
html+='</div>';
html+='<div class="modal-section"><h3>'+t('print_options')+'</h3>';
html+='<div class="modal-opt-item"><input type="checkbox" id="optLevel" '+(task.auto_bed_leveling?'checked':'')+'><label for="optLevel">'+t('auto_level')+'</label></div>';
html+='<div class="modal-opt-item"><input type="checkbox" id="optFlow" '+(task.flow_calibrate?'checked':'')+'><label for="optFlow">'+t('flow_calibrate')+'</label></div>';
html+='<div class="modal-opt-item"><input type="checkbox" id="optTimelapse" '+(task.time_lapse_camera?'checked':'')+'><label for="optTimelapse">'+t('timelapse')+'</label></div>';
if(plan&&plan.spoolman&&plan.spoolman.enabled)html+='<div class="modal-opt-item" title="'+escHtml(t('spool_temps_hint'))+'"><input type="checkbox" id="optSpoolTemps" '+(spoolTempsPref()?'checked':'')+' onchange="setSpoolTempsPref(this.checked)"><label for="optSpoolTemps">'+t('spool_temps')+'</label></div>';
html+='<div class="modal-opt-item" id="plateRow" style="display:none"><label for="optPlate" style="margin-right:8px">Build plate</label><select id="optPlate" style="flex:1;padding:4px 6px;border-radius:6px"></select></div>';
html+='</div></div>';
html+='<div class="modal-actions">';
html+='<button class="modal-btn modal-btn-cancel" onclick="closePrintModal(true)">'+t('cancel')+'</button>';
html+='<button class="modal-btn modal-btn-print" id="btnDoPrint" onclick="doPrint()">'+t('start_print')+'</button>';
html+='</div></div></div>';
var old=document.getElementById('printModal');
if(old)old.remove();
document.body.insertAdjacentHTML('beforeend',html);
// BambuStudio always slices this printer for Textured PEI; the Bridge can
// re-target bed temperatures to the plate actually on the printer.
bridgeGET('/api/bridge/plate_options?filename='+encodeURIComponent(name),function(d){
if(!d||!d.ok||!d.plates)return;
var avail=d.plates.filter(function(p){return p.available;});
if(!avail.length)return;
var sel=document.getElementById('optPlate');if(!sel)return;
sel.innerHTML=avail.map(function(p){return '<option value="'+escHtml(p.id)+'"'+(p.id===d.default?' selected':'')+'>'+escHtml(p.name)+(p.bedTemp?' (bed '+p.bedTemp+'\u00b0C)':'')+'</option>';}).join('');
document.getElementById('plateRow').style.display='flex';
});
}

function refreshMapStatus(){
var gFilTypes=[];
if(gcodeMeta&&gcodeMeta.filament_type){gFilTypes=typeof gcodeMeta.filament_type==='string'?gcodeMeta.filament_type.split(';'):gcodeMeta.filament_type.slice();}
if(printPlan&&printPlan.used&&printPlan.used.length){
printPlan.used.forEach(function(u){if(u.type)gFilTypes[u.tool]=u.type;});
}
var mFilTypes=(printTaskData&&printTaskData.filament_type)||[];
for(var rr=0;rr<mapRowIdx.length;rr++){
var i=mapRowIdx[rr];
var st=document.getElementById('mapSt'+i);
var row=st?st.closest('.modal-map-row'):null;
if(!st||!row)continue;
var gType=gFilTypes[i]||'';
var pIdx=filamentMap[i];
var pType=mFilTypes[pIdx]||'';
var match=gType&&pType&&extractFilType(gType)===extractFilType(pType);
st.className='modal-map-status '+(match?'ok':'warn');
st.innerHTML=match?'&#10003;':'&#9888;';
row.className='modal-map-row '+(match?'matched':'mismatched');
}
}


// ── Self-update (About → Updates; server: updater.js, traps.md #169) ──
var updInfo=null,updPollId=null,updTarget='',updChecking=false;
var UPD_BUSY={downloading:1,extracting:1,launching:1,waiting:1,installing:1,restarting:1};
function toggleDropdown(idx){
var list=document.getElementById('ddList'+idx);
if(!list)return;
var isOpen=list.classList.contains('open');
document.querySelectorAll('.map-dropdown-list').forEach(function(el){el.classList.remove('open');});
if(!isOpen)list.classList.add('open');
}
function selectDropdown(idx,val){
filamentMap[idx]=val;
dialogPicks.picks[idx]=val;
var tmp=document.getElementById('mapTemp'+idx);
if(tmp){var tl=spoolTempLine(val,idx);tmp.textContent=tl;tmp.style.display=tl?'':'none';}
var dd=document.getElementById('dd'+idx);
if(!dd)return;
var cur=dd.querySelector('.map-dropdown-current');
var mColors=(printTaskData&&printTaskData.filament_color_rgba)||[];
var mTypes=(printTaskData&&printTaskData.filament_type)||[];
var mSubs=(printTaskData&&printTaskData.filament_sub_type)||[];
var mC=hex6(mColors[val]);
var mT=mTypes[val]||'';
var mS=mSubs[val]||'';
cur.querySelector('.dd-dot').style.background='#'+mC;
cur.querySelector('.dd-type').textContent=t('physical_slot')+' '+(val+1)+': '+mT+(mS?' ('+mS+')':'');
dd.querySelector('.map-dropdown-list').classList.remove('open');
dd.querySelectorAll('.map-dropdown-item').forEach(function(el,i){
el.classList.toggle('active',i===val);
});
refreshMapStatus();
}

function closePrintModal(cancel){
if(psTimer){clearInterval(psTimer);psTimer=null;}psBusy=false;
var m=document.getElementById('printModal');
if(m)m.remove();
if(cancel&&pendingFilePath)bridgePOST('/api/bridge/cancel_pending',null);
pendingFilePath='';
}

// ── Start Print progress inside the Confirm Print dialog (bridge print_start_progress events) ──
var psBusy=false,psState=null,psStageT0=0,psTimer=null,psSteps=[];
function psOnOffList(){
var o=[];
var lv=document.getElementById('optLevel'),fl=document.getElementById('optFlow'),tl=document.getElementById('optTimelapse');
o.push(t('auto_level')+': '+(lv&&lv.checked?t('on'):t('off')));
o.push(t('flow_calibrate')+': '+(fl&&fl.checked?t('on'):t('off')));
if(tl&&tl.checked)o.push(t('timelapse')+': '+t('on'));
return o.join(' \u00B7 ');
}
function psShow(steps){
psBusy=true;psFinished=false;psSteps=steps;psState={stage:'sending',step:0,steps:steps.length,frac:0};psStageT0=Date.now();
var m=document.getElementById('printModal');if(!m)return;
var acts=m.querySelector('.modal-actions');if(acts)acts.style.display='none';
m.querySelectorAll('.modal-body input,.modal-body select,.modal-body .modal-map-row').forEach(function(e){e.disabled=true;e.style.pointerEvents='none';});
var old=document.getElementById('psProg');if(old)old.remove();
var h='<div class="ps-prog" id="psProg"><div class="ps-head"><div class="upl-spinner" id="psIcon"></div><div class="ps-label" id="psLabel"></div><span class="upl-detail" id="psPct" style="margin:0"></span></div>';
h+='<div class="upl-bar"><div class="upl-fill" id="psFill" style="width:0"></div></div>';
h+='<div class="upl-detail"><span id="psDetail"></span><span id="psTime"></span></div>';
h+='<div class="ps-steps" id="psStepBar">'+steps.map(function(s){return '<span data-s="'+s+'">'+t('ps_s_'+s)+'</span>';}).join('')+'</div>';
h+='<div class="upl-err" id="psErr" style="display:none"></div></div>';
var modal=m.querySelector('.modal');modal.insertAdjacentHTML('beforeend',h);
modal.scrollTop=modal.scrollHeight;
if(psTimer)clearInterval(psTimer);psTimer=setInterval(psRender,1000);
psRender();
}
function onPrintStartProgress(d){
if(!psBusy||!d)return;
if(d.stage!==psState.stage)psStageT0=Date.now();
psState=d;
if(d.stage==='done')psFinish(true);
else if(d.stage==='failed')psFinish(false,d.error);
else psRender();
}
function psRender(){
var el=function(id){return document.getElementById(id);};
if(!psBusy||!el('psProg'))return;
var st=psState,stage=st.stage,steps=psSteps.length||1;
var label=t('ps_'+stage)||stage,detail='';
if(stage==='plate'){
var sel=document.getElementById('optPlate');if(sel&&sel.selectedIndex>=0)label+=': '+sel.options[sel.selectedIndex].text.replace(/\s*\(bed[^)]*\)\s*$/,'');
detail=st.detail==='read'?t('ps_plate_read'):st.detail==='apply'?t('ps_plate_apply'):st.detail==='upload'?t('ps_plate_upload'):t('ps_plate_check');
if((st.detail==='read'||st.detail==='upload')&&st.total>0)detail+=' \u2014 '+fmtMB(st.received||0)+' / '+fmtMB(st.total);
}else if(stage==='mapping'&&st.detail){
var mm=String(st.detail).match(/^map:([\d>,]*);used:([\d,]*)$/);
if(mm)detail=mm[1].split(',').map(function(p){var ab=p.split('>');return t('ps_map_detail').replace('{a}',ab[0]).replace('{b}',ab[1]);}).join(', ')+' \u00B7 '+t('ps_used').replace('{a}',mm[2]);
}else if(stage==='options')detail=psOnOffList();
else if(stage==='starting')detail=t('ps_waiting');
var idx=psSteps.indexOf(stage);
var pct=stage==='done'?100:stage==='sending'?2:Math.round(((Math.max(0,idx)+(st.frac||0))/steps)*100);
// "starting" has no measurable progress: creep toward the end of its slice so the bar visibly moves
if(stage==='starting'){var secs=(Date.now()-psStageT0)/1000;pct=Math.round(((steps-1)+Math.min(0.9,secs/(secs+5)))/steps*100);}
el('psLabel').textContent=label;
el('psDetail').textContent=detail;
el('psFill').style.width=pct+'%';
el('psPct').textContent=pct+'%';
var secs2=Math.floor((Date.now()-psStageT0)/1000);
el('psTime').textContent=(stage!=='done'&&stage!=='failed'&&secs2>=2)?secs2+'s':'';
var bar=el('psStepBar');
if(bar)bar.querySelectorAll('span').forEach(function(sp,i){var cls=stage==='done'||i<idx?'done':i===idx?'active':'';sp.className=cls;});
}
var psFinished=false;
function psFinish(ok,err){
if(!psBusy||psFinished)return;
psFinished=true;
if(psTimer){clearInterval(psTimer);psTimer=null;}
if(ok){
psState={stage:'done',frac:1};psRender();
var ic=document.getElementById('psIcon');if(ic)ic.outerHTML='<div class="upl-icon ok" id="psIcon" style="width:18px;height:18px;font-size:16px;line-height:18px">\u2713</div>';
var lb=document.getElementById('psLabel');if(lb)lb.textContent=t('ps_done');
setTimeout(function(){psBusy=false;closePrintModal();switchJobTab(0);},1200);
}else{
psBusy=false;
var m=document.getElementById('printModal');
var ic2=document.getElementById('psIcon');if(ic2)ic2.outerHTML='<div class="upl-icon err" id="psIcon" style="width:18px;height:18px;font-size:16px;line-height:18px">\u2715</div>';
var lb2=document.getElementById('psLabel');if(lb2)lb2.textContent=t('ps_failed');
var er=document.getElementById('psErr');if(er){er.style.display='block';er.textContent=err||'';}
var tm=document.getElementById('psTime');if(tm)tm.textContent='';
if(m){var acts=m.querySelector('.modal-actions');if(acts)acts.style.display='';
m.querySelectorAll('.modal-body input,.modal-body select,.modal-body .modal-map-row').forEach(function(e){e.disabled=false;e.style.pointerEvents='';});}
var btn=document.getElementById('btnDoPrint');if(btn){btn.disabled=false;btn.textContent=t('start_print');}
}
}

function doPrint(){
var btn=document.getElementById('btnDoPrint');
var ps=D.print_stats||{};
if(ps.state==='printing'||ps.state==='paused'){
alert(t('printer_busy')+' ('+ps.state+')');return;
}
btn.disabled=true;
var opts={
auto_bed_leveling:document.getElementById('optLevel').checked,
flow_calibrate:document.getElementById('optFlow').checked,
time_lapse_camera:document.getElementById('optTimelapse').checked
};
var plateSel=document.getElementById('optPlate');
var plateType=(plateSel&&document.getElementById('plateRow').style.display!=='none')?plateSel.value:'';
var stEl=document.getElementById('optSpoolTemps');
var spoolTemps=!!(stEl&&stEl.checked);
var mapTable=[];
for(var rr=0;rr<mapRowIdx.length;rr++){
var i=mapRowIdx[rr];
mapTable.push([i,filamentMap[i]]);
}
console.log('[Print] opts:',JSON.stringify(opts),'filamentMap:',JSON.stringify(filamentMap),'mapTable:',JSON.stringify(mapTable),'pendingFilePath:',pendingFilePath);
var steps=[];if(plateType||spoolTemps)steps.push('plate');if(mapTable.length)steps.push('mapping');steps.push('options','starting');
psShow(steps);
bridgeGET('/api/bridge/pending_print',function(d){
if(d&&d.filename&&(!pendingFilePath||d.filename===pendingFilePath||d.filename===pendingFilePath.replace(/^gcodes\//,''))){
console.log('[Print] pending_print path, filename:',d.filename);
bridgePOST('/api/bridge/confirm_print',Object.assign({},opts,{extruder_map_table:JSON.stringify(mapTable),plate_type:plateType,spoolman_temps:spoolTemps}),function(r){
if(r&&r.error)psFinish(false,r.error);
else if(!r)psFinish(false,t('print_failed'));
else psFinish(true);
});
}else{
console.log('[Print] start_local_print path, file:',pendingFilePath);
bridgePOST('/api/bridge/start_print',{path:pendingFilePath,auto_bed_leveling:opts.auto_bed_leveling?1:0,flow_calibrate:opts.flow_calibrate?1:0,time_lapse_camera:opts.time_lapse_camera?1:0,extruder_map_table:JSON.stringify(mapTable),plate_type:plateType,spoolman_temps:spoolTemps},function(r){
if(r&&r.error)psFinish(false,r.error);
else if(!r)psFinish(false,t('print_failed'));
else psFinish(true);
});
}
});
}

function doPrintSimple(path){
var ps=D.print_stats||{};
if(ps.state==='printing'||ps.state==='paused'){alert(t('printer_busy')+' ('+ps.state+')');return;}
if(rpcCall('printer.print.start',{filename:path}))switchJobTab(0);
}
