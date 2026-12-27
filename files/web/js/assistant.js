// Assistant page: checks the model on BambuStudio's plate, compares orientations
// and slices, and makes filament profiles. The work happens in the Bridge
// (lib/assistant.js); this page starts one job at a time and polls it.
var AS={
  timer:null,       // status polling while the page is open
  status:null,      // last status: { studio, autosaveOff, plate, plateError }
  error:'',         // why the page can't be used at all (e.g. opened from another device)
  job:null,         // running job
  message:null,     // { text, bad }
  object:0,         // object number on the plate
  goal:'clean',
  stamp:'',         // which snapshot of the plate the results below belong to
  check:null,checkId:0,ticks:{},
  faceDown:null,    // chosen orientation, null = as it is
  orient:null,orientId:0,orientRows:[],
  rows:null,rowsFor:'',
  project:null,
  filaments:null,filamentMsg:null
};

function asGet(name,args,cb){
  var parts=[];
  for(var k in args)parts.push(encodeURIComponent(k)+'='+encodeURIComponent(args[k]));
  bridgeGET('/api/bridge/assistant/'+name+(parts.length?'?'+parts.join('&'):''),cb);
}

function asOpen(){
  asRender();
  asPoll();
  if(!AS.timer)AS.timer=setInterval(function(){
    if($('assistant-content').style.display==='none'){clearInterval(AS.timer);AS.timer=null;return;}
    if(!document.hidden&&!AS.job)asPoll();
  },4000);
}

function asPoll(){
  asGet('status',{},function(d){
    if(!d){AS.error=t('as_no_bridge');return asRender();}
    if(!d.ok){AS.error=d.error;return asRender();}
    var first=!AS.status;
    AS.error='';
    AS.status=d;
    var objects=d.plate?d.plate.objects:[];
    if(!objects.some(function(o){return o.index===AS.object;}))AS.object=objects.length?objects[0].index:0;
    // Page reloaded: pick up a job that is still running, or the last check
    if(first&&d.job&&(d.job.state==='running'||(d.job.state==='done'&&d.job.kind==='check'&&d.plate&&d.job.stamp===d.plate.stamp))){
      AS.object=d.job.args.object;
      if(d.job.args.goal)AS.goal=d.job.args.goal;
      asJob(d.job);
    }
    asRender();
  });
}

// ─── Jobs ───
function asStart(kind,args,fresh){
  if(AS.job)return;
  args.object=AS.object;
  var plate=AS.status&&AS.status.plate;
  var stamp=!fresh||(plate&&AS.stamp===plate.stamp)?AS.stamp:'';
  AS.message=null;
  AS.job={kind:kind,step:t('as_starting')};
  asRender();
  asGet('start',{kind:kind,args:JSON.stringify(args),stamp:stamp},function(d){
    if(!d||!d.ok){AS.job=null;AS.message={text:d?d.error:t('as_no_bridge'),bad:true};asRender();asPoll();return;}
    asJob(d.job);
  });
}

function asJob(j){
  if(j.stamp!==AS.stamp){
    AS.stamp=j.stamp;
    AS.check=null;AS.orient=null;AS.orientRows=[];AS.rows=null;AS.project=null;AS.faceDown=null;
  }
  if(j.kind==='compare'){
    if(AS.rowsFor==='orient')AS.orientRows=j.rows;else AS.rows=j.rows;
  }
  if(j.state==='running'){
    AS.job=j;
    asRender();
    setTimeout(function(){asGet('job',{},function(d){
      if(d&&d.ok&&d.job)asJob(d.job);
      else{AS.job=null;AS.message={text:t('as_no_bridge'),bad:true};asRender();}
    });},600);
    return;
  }
  AS.job=null;
  if(j.state==='failed')AS.message={text:j.error,bad:true};
  if(j.state==='cancelled')AS.message={text:t('as_cancelled')};
  if(j.state==='done'){
    if(j.kind==='check'){
      AS.check=j.result;AS.checkId=j.id;AS.faceDown=j.args.faceDown;AS.rows=null;AS.project=null;
      AS.ticks={};
      j.result.suggestions.forEach(function(s){AS.ticks[s.key]=true;});
    }
    if(j.kind==='orient'){AS.orient=j.result.orientations;AS.orientId=j.id;AS.orientRows=[];}
    if(j.kind==='project')AS.project=j.result;
  }
  asRender();
  var show=j.state==='done'&&$({check:'asResults',orient:'asOrientations'}[j.kind]);
  if(show)show.scrollIntoView({behavior:'smooth',block:'start'});
}

function asCancel(){asGet('cancel',{},function(){});}

// ─── Buttons ───
function asCheck(){asStart('check',{goal:AS.goal},true);}
function asOrient(){asStart('orient',{},true);}
function asPickObject(v){
  AS.object=parseInt(v,10)||0;
  AS.check=null;AS.orient=null;AS.orientRows=[];AS.rows=null;AS.project=null;AS.faceDown=null;AS.message=null;
  asRender();
}
function asGoal(g){
  AS.goal=g;
  if(AS.check)asStart('check',{goal:g,faceDown:AS.faceDown});
  else asRender();
}
function asUse(i){asStart('check',{goal:AS.goal,faceDown:AS.orient[i].faceDown});}
function asTick(i,on){AS.ticks[AS.check.suggestions[i].key]=on;AS.project=null;asRender();}

function asTicked(){
  var out={};
  if(AS.check)AS.check.suggestions.forEach(function(s){if(AS.ticks[s.key])out[s.key]=s.value;});
  return out;
}

function asPlateOf(){
  var o=AS.status&&AS.status.plate&&AS.status.plate.objects.filter(function(x){return x.index===AS.object;})[0];
  return o?o.plate:0;
}

function asCompare(){
  var ticked=asTicked(),any=Object.keys(ticked).length>0;
  var v=[{label:t('as_v_now')}];
  if(AS.faceDown)v.push({label:t('as_v_turned'),faceDown:AS.faceDown});
  if(any)v.push({label:t(AS.faceDown?'as_v_turned_changes':'as_v_changes'),faceDown:AS.faceDown,settings:ticked});
  AS.rowsFor='check';AS.rows=[];
  asStart('compare',{variants:v,plate:asPlateOf()});
}

function asSliceOrientations(){
  AS.rowsFor='orient';AS.orientRows=[];
  asStart('compare',{plate:asPlateOf(),variants:AS.orient.map(function(o,i){
    return {label:t('as_option')+' '+(i+1),faceDown:o.faceDown,settings:{enable_support:o.needsSupport?'1':'0'}};
  })});
}

function asProject(){
  var p=AS.status&&AS.status.plate;
  asStart('project',{faceDown:AS.faceDown,settings:asTicked(),title:(p&&p.title)||AS.check.name});
}

// ─── Drawing ───
function asTime(s){
  var m=Math.round(s/60);
  return m<60?m+' min':Math.floor(m/60)+' h '+(m%60)+' min';
}

function asRowText(r){
  if(r.failed)return '<span class="as-bad">'+escHtml(r.failed)+'</span>';
  return '<b>'+asTime(r.seconds)+'</b>, '+escHtml(r.grams)+' g'+(r.supportGrams?' ('+escHtml(r.supportGrams)+' g '+t('as_support')+')':'');
}

function asSource(){
  var s=AS.status,p=s.plate,h='<div class="as-card"><h3>'+t('as_plate')+'</h3>';
  if(!s.studio)h+='<p class="as-note as-warn">'+t('as_no_studio')+'</p>';
  if(!p||!p.objects.length){
    var why=s.plateError?escHtml(s.plateError):t(s.autosaveOff?'as_autosave_off':p?'as_empty':'as_none');
    return h+'<p class="as-note">'+why+'</p></div>';
  }
  h+='<div class="as-row"><label for="asObject">'+t('as_model')+'</label><select id="asObject" onchange="asPickObject(this.value)"'+(AS.job?' disabled':'')+'>';
  p.objects.forEach(function(o){
    h+='<option value="'+o.index+'"'+(o.index===AS.object?' selected':'')+'>'+escHtml(o.name)+(p.plates>1&&o.plate?' ('+t('as_on_plate')+' '+o.plate+')':'')+'</option>';
  });
  h+='</select></div><div class="as-row"><label>'+t('as_goal')+'</label><div class="as-seg">';
  ['clean','strong','fast'].forEach(function(g){
    h+='<button class="'+(AS.goal===g?'active':'')+'" onclick="asGoal(\''+g+'\')"'+(AS.job?' disabled':'')+'>'+t('as_goal_'+g)+'</button>';
  });
  h+='</div></div><div class="as-actions"><button class="ai-btn ai-btn-primary" id="asCheckBtn" onclick="asCheck()"'+(AS.job?' disabled':'')+'>'+t('as_check')+'</button>'+
    '<button class="ai-btn ai-btn-outline" id="asOrientBtn" onclick="asOrient()"'+(AS.job?' disabled':'')+'>'+t('as_orient')+'</button></div>';
  h+='<p class="as-note">'+(p.title?'<b>'+escHtml(p.title)+'</b> &middot; ':'')+escHtml(p.process)+' &middot; '+escHtml(p.filaments.filter(function(f,i,a){return a.indexOf(f)===i;}).join(', '))+'<br>'+t('as_lag')+'</p>';
  return h+'</div>';
}

function asProgress(){
  var h='';
  if(AS.job)h+='<div class="as-card as-busy"><span class="as-spin"></span><span id="asStep">'+escHtml(AS.job.step||t('as_starting'))+'</span><span class="spacer"></span><button class="tbtn" onclick="asCancel()">'+t('cancel')+'</button></div>';
  if(AS.message)h+='<div class="as-card as-note'+(AS.message.bad?' as-bad':'')+'" id="asMessage">'+escHtml(AS.message.text)+'</div>';
  var p=AS.status.plate;
  if(!AS.job&&AS.stamp&&(AS.check||AS.orient)&&p&&p.stamp!==AS.stamp)h+='<div class="as-card as-note as-warn" id="asStale">'+t('as_stale')+'</div>';
  return h;
}

function asResults(){
  var c=AS.check;
  if(!c)return '';
  var h='<div class="as-card" id="asResults"><h3>'+escHtml(c.name)+(AS.faceDown?' ('+t('as_turned')+')':'')+'</h3><div class="as-cols"><div class="as-pic"><img alt="'+t('as_pic')+'" src="/api/bridge/assistant/picture?id='+AS.checkId+'&n=0">'+
    '<div class="as-legend"><span><i style="background:#e23d3d"></i>'+t('as_red')+'</span><span><i style="background:#f59e0b"></i>'+t('as_orange')+'</span><span><i style="background:#3b82f6"></i>'+t('as_blue')+'</span></div></div><div class="as-text">';
  h+='<p class="as-note">'+c.size.map(escHtml).join(' &times; ')+' mm</p>';
  if(!c.findings.length)h+='<p class="as-good">'+t('as_ok')+'</p>';
  c.findings.forEach(function(f){
    h+='<div class="as-find as-'+(f.level==='problem'?'bad':f.level==='warning'?'warn':'info')+'">'+escHtml(f.what)+(f.fix?'<small>'+escHtml(f.fix)+'</small>':'')+'</div>';
  });
  h+='<h4>'+t('as_suggest')+'</h4>';
  if(!c.suggestions.length)h+='<p class="as-note">'+t('as_nothing')+'</p>';
  c.suggestions.forEach(function(s,i){
    h+='<label class="as-tick"><input type="checkbox" onchange="asTick('+i+',this.checked)"'+(AS.ticks[s.key]?' checked':'')+(AS.job?' disabled':'')+'><span><b>'+escHtml(s.label)+'</b>: '+(s.from?escHtml(s.from)+' &rarr; ':'')+escHtml(s.to)+'<small>'+escHtml(s.why)+'</small></span></label>';
  });
  h+='</div></div>';
  var changed=!!AS.faceDown||Object.keys(asTicked()).length>0;
  if(AS.rows&&AS.rows.length){
    h+='<table class="as-table" id="asRows"><tr><th></th><th>'+t('as_time')+'</th><th>'+t('as_filament')+'</th><th>'+t('as_of_support')+'</th><th>'+t('as_layers')+'</th></tr>';
    AS.rows.forEach(function(r){
      h+='<tr><td>'+escHtml(r.label)+'</td>'+(r.failed?'<td colspan="4" class="as-bad">'+escHtml(r.failed)+'</td>':'<td>'+asTime(r.seconds)+'</td><td>'+escHtml(r.grams)+' g</td><td>'+escHtml(r.supportGrams)+' g</td><td>'+escHtml(r.layers)+'</td>')+'</tr>';
      (r.notes||[]).forEach(function(n){h+='<tr class="as-rownote"><td colspan="5">'+escHtml(n)+'</td></tr>';});
    });
    h+='</table>';
  }
  if(changed){
    h+='<div class="as-actions"><button class="ai-btn ai-btn-outline" id="asCompareBtn" onclick="asCompare()"'+(AS.job?' disabled':'')+'>'+t('as_compare')+'</button>'+
      '<button class="ai-btn ai-btn-primary" id="asProjectBtn" onclick="asProject()"'+(AS.job?' disabled':'')+'>'+t('as_open')+'</button></div><p class="as-note">'+t('as_open_hint')+'</p>';
  }
  if(AS.project){
    h+='<div class="as-find as-info" id="asDone">'+t('as_opened')+'<small>'+escHtml(AS.project.file)+'</small>';
    AS.project.notes.forEach(function(n){h+='<small>'+escHtml(n)+'</small>';});
    h+='</div>';
  }
  return h+'</div>';
}

function asOrientations(){
  if(!AS.orient)return '';
  var h='<div class="as-card" id="asOrientations"><h3>'+t('as_orientations')+'</h3><p class="as-note">'+t('as_orient_hint')+'</p><div class="as-options">';
  AS.orient.forEach(function(o,i){
    var used=!!AS.check&&JSON.stringify(o.faceDown)===JSON.stringify(AS.faceDown);
    h+='<div class="as-option'+(used?' active':'')+'"><img alt="" src="/api/bridge/assistant/picture?id='+AS.orientId+'&n='+i+'"><b>'+t('as_option')+' '+(i+1)+(o.current?' ('+t('as_now')+')':'')+'</b>'+
      '<span>'+(o.fits?t('as_overhang')+': '+escHtml(o.overhang)+' mm&sup2;':'<span class="as-bad">'+t('as_no_fit')+'</span>')+'</span>'+
      '<span>'+t('as_contact')+': '+escHtml(o.contact)+' mm&sup2;</span><span>'+t('as_height')+': '+escHtml(o.size[2])+' mm</span>'+
      (AS.orientRows[i]?'<span class="as-sliced">'+asRowText(AS.orientRows[i])+'</span>':'')+
      '<button class="tbtn" onclick="asUse('+i+')"'+(AS.job||used?' disabled':'')+'>'+t(used?'as_used':'as_use')+'</button></div>';
  });
  return h+'</div><div class="as-actions"><button class="ai-btn ai-btn-outline" id="asSliceBtn" onclick="asSliceOrientations()"'+(AS.job?' disabled':'')+'>'+t('as_slice_all')+'</button></div></div>';
}

function asRender(){
  var el=$('asMain');
  if(AS.error)el.innerHTML='<div class="as-card as-note">'+escHtml(AS.error)+'</div>';
  else if(!AS.status)el.innerHTML='<div class="as-card as-note">'+t('loading')+'</div>';
  else{
    var html=asSource()+asProgress()+asOrientations()+asResults();
    // Redrawing on every poll would close an open dropdown
    if(html!==AS.html){AS.html=html;el.innerHTML=html;}
    $('asFilaments').style.display='';
    return;
  }
  AS.html='';
  $('asFilaments').style.display='none';
}

// ─── Filament profiles ───
var AS_FIELDS=['nozzle','nozzle_first','bed','flow','max_flow'];

function asLoadFilaments(keep){
  asGet('filaments',{},function(d){
    if(!d||!d.ok){AS.filamentMsg={text:d?d.error:t('as_no_bridge'),bad:true};return asFilamentForm();}
    AS.filaments=d.filaments;
    if(!keep)AS.filamentMsg=null;
    asFilamentForm();
  });
}

function asFilamentToggle(open){if(open&&!AS.filaments)asLoadFilaments();}

function asFilamentForm(){
  var h='';
  if(AS.filaments){
    h='<div class="as-form"><label>'+t('as_f_base')+'<select id="asFBase" onchange="asFilamentBase()">';
    AS.filaments.forEach(function(f,i){h+='<option value="'+i+'">'+escHtml(f.name)+'</option>';});
    h+='</select></label><label>'+t('as_f_name')+'<input id="asF_name" maxlength="80" placeholder="Overture PLA Pro"></label><label>'+t('as_f_vendor')+'<input id="asF_vendor" maxlength="60" placeholder="Overture"></label>';
    AS_FIELDS.forEach(function(k){h+='<label>'+t('as_f_'+k)+'<input id="asF_'+k+'" type="number" step="any"></label>';});
    h+='</div><div class="as-actions"><button class="ai-btn ai-btn-primary" id="asFMake" onclick="asMakeFilament()">'+t('as_f_make')+'</button></div>';
  }
  if(AS.filamentMsg)h+='<p class="as-note'+(AS.filamentMsg.bad?' as-bad':' as-good')+'" id="asFMsg">'+escHtml(AS.filamentMsg.text)+'</p>';
  $('asFilamentBody').innerHTML=h;
  if(AS.filaments&&AS.filaments.length)asFilamentBase();
}

function asFilamentBase(){
  var f=AS.filaments[$('asFBase').value];
  AS_FIELDS.forEach(function(k){$('asF_'+k).value=f.now[k];});
}

function asMakeFilament(){
  var f=AS.filaments[$('asFBase').value],args={base:f.name,name:$('asF_name').value,vendor:$('asF_vendor').value};
  // Only what differs from the profile it starts from
  AS_FIELDS.forEach(function(k){var v=$('asF_'+k).value.trim();if(v&&v!==f.now[k])args[k]=v;});
  $('asFMake').disabled=true;
  asGet('make_filament',args,function(d){
    $('asFMake').disabled=false;
    if(!d||!d.ok){
      AS.filamentMsg={text:d?d.error:t('as_no_bridge'),bad:true};
      // Keep what was typed: only the message changes
      var m=$('asFMsg');
      if(!m){m=document.createElement('p');m.id='asFMsg';$('asFilamentBody').appendChild(m);}
      m.className='as-note as-bad';
      m.textContent=AS.filamentMsg.text;
      return;
    }
    AS.filamentMsg={text:d.name+': '+t('as_f_done')};
    asLoadFilaments(true);
  });
}
