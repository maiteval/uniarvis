/* U.A.R.V.I.S. · Estudiar juntos: una sala de pomodoro compartida con amigos.
   El servidor (Supabase, o la capa demo) guarda el estado del reloj: fase, ciclo, si corre y la hora
   exacta de término. Cada participante consulta ese estado cada 3 s (room_sync) y dibuja la cuenta
   regresiva localmente, corrigiendo la diferencia entre su reloj y el del servidor.
   De Arvis solo viajan los accesorios equipados. Nunca su ánimo, la energía ni el check-in. */
const JUN_KEY='entrenador-academico-juntos-v1';
const JUN_SYNC_MS=3000,JUN_INVITES_MS=30000,JUN_SLOTS=['cabeza','cara','espalda','mano'];
const JUN_ACTION_LABEL={start:'inició el reloj',resume:'reanudó',pause:'pausó',skip:'saltó la fase',reset:'reinició la fase'};
const junBlank=()=>({roomId:'',room:null,members:[],skew:0,invites:[],current:'',busy:false,error:'',msg:'',
  syncing:false,lastSync:0,lastInvites:0,advKey:'',celebrateUntil:0,focusSeen:{},counted:{},inviteSeen:{},lastActionSig:'',sig:''});
let JUN=junBlank();
let junTicker=null;

/* ---------- Persistencia mínima (fuera de S: no entra en respaldos ni en el cifrado) ---------- */
function junLoadLocal(){
  try{
    const raw=JSON.parse(localStorage.getItem(JUN_KEY)||'null');
    if(raw&&typeof raw.roomId==='string'&&/^[\w-]{1,64}$/.test(raw.roomId)){
      JUN.roomId=raw.roomId;
      (Array.isArray(raw.counted)?raw.counted:[]).forEach(c=>{if(Number.isInteger(c))JUN.counted[c]=true});
    }
  }catch(e){}
}
function junSaveLocal(){
  try{
    if(!JUN.roomId){localStorage.removeItem(JUN_KEY);return}
    localStorage.setItem(JUN_KEY,JSON.stringify({roomId:JUN.roomId,counted:Object.keys(JUN.counted).map(Number).slice(-50)}));
  }catch(e){}
}

/* ---------- Utilidades ---------- */
const juntosReady=()=>typeof socialConfigured==='function'&&socialConfigured()&&typeof socialAuth==='function'&&!!socialAuth();
const juntosActive=()=>juntosReady()&&!!JUN.roomId;
const junMe=()=>{const a=typeof socialAuth==='function'&&socialAuth();return a?a.user_id:''};
const junNow=()=>Date.now()+JUN.skew;
const junDuration=(r,ph)=>((ph||r.phase)==='focus'?r.focus_min:(ph||r.phase)==='short'?r.short_min:r.long_min)*60000;
const junRemaining=r=>!r?0:(r.running&&r.ends_at_ms!=null?Math.max(0,Number(r.ends_at_ms)-junNow()):Math.max(0,Number(r.left_ms)||0));
const junCount=r=>r.phase==='focus'?(r.cycle%r.long_every)+1:(r.phase==='long'?r.long_every:(r.cycle%r.long_every)||r.long_every);
const junPhaseText=r=>`${POM_PHASES[r.phase]||r.phase} · ${junCount(r)} de ${r.long_every}`;
const junName=m=>m.user_id===junMe()?'Tú':(m.display_name||'Alguien');
const junVisible=()=>typeof document==='undefined'||!document.hidden;
// Solo accesorios conocidos y en su espacio correcto (sirve para lo que envío y para lo que recibo).
function junSafeEquip(a){
  const out={};
  if(!a||typeof a!=='object'||Array.isArray(a))return out;
  JUN_SLOTS.forEach(slot=>{
    const id=a[slot],item=typeof id==='string'&&typeof ARVIS_ITEMS!=='undefined'&&ARVIS_ITEMS[id];
    if(item&&item.espacio===slot)out[slot]=id;
  });
  return out;
}
const junMyEquip=()=>junSafeEquip(typeof arvisConfig==='function'?arvisConfig().equipados:null);
const junRpc=(name,body)=>socialFetch('/rest/v1/rpc/'+name,{method:'POST',body:body||{}});
const junErr=e=>typeof socialMessage==='function'?socialMessage(e):String(e&&e.message||e);
const junOnScreen=()=>(typeof tab!=='undefined'&&tab==='juntos')||(typeof focusKind==='function'&&focusKind()==='juntos');
// Redibuja solo lo que muestra la sala. El formulario de crear sala conserva lo que se estaba escribiendo.
// "all" también redibuja Herramientas (el pomodoro individual se bloquea o desbloquea al entrar o salir).
function junRerender(all){
  const t=typeof tab!=='undefined'?tab:'';
  if(typeof render==='function'&&(t==='juntos'||(all&&(t==='herramientas'||t==='amigos')))){
    const keep={};
    ['jun-title','jun-course'].forEach(id=>{const el=document.getElementById(id);if(el)keep[id]=el.value});
    const checked=[...document.querySelectorAll('input[name="jun-guest"]:checked')].map(x=>x.value);
    const focused=document.activeElement&&document.activeElement.id;
    render();
    Object.keys(keep).forEach(id=>{const el=document.getElementById(id);if(el)el.value=keep[id]});
    checked.forEach(v=>{const el=document.querySelector('input[name="jun-guest"][value="'+CSS.escape(v)+'"]');if(el)el.checked=true});
    if(focused&&keep[focused]!=null){const el=document.getElementById(focused);if(el)el.focus()}
  }
  if(typeof focusKind==='function'&&focusKind()==='juntos'&&typeof focusRender==='function')focusRender();
}

/* ---------- Aplicar el estado que devuelve el servidor ---------- */
function junApply(st,sentAt){
  if(!st||!st.room)return;
  const r=st.room,prev=JUN.room,me=junMe();
  if(st.server_now!=null){
    const rtt=sentAt?Math.max(0,Date.now()-sentAt):0;
    JUN.skew=Number(st.server_now)+rtt/2-Date.now();
  }
  if(r.status!=='open'){junEnded('La sala terminó.');return}
  JUN.roomId=r.id;JUN.room=r;
  const members=Array.isArray(st.members)?st.members:[];
  // Avisos de quién entra.
  if(prev&&prev.id===r.id){
    const before=new Set(JUN.members.filter(m=>m.status==='joined').map(m=>m.user_id));
    members.filter(m=>m.status==='joined'&&!before.has(m.user_id)&&m.user_id!==me).forEach(m=>toast(`${m.display_name||'Alguien'} se unió a la sala.`));
  }
  JUN.members=members;
  // ¿Quién cambió el reloj? (solo avisamos cambios de otras personas)
  const actionSig=r.last_action+'|'+r.updated_at;
  if(JUN.lastActionSig&&actionSig!==JUN.lastActionSig&&r.last_actor&&r.last_actor!==me&&JUN_ACTION_LABEL[r.last_action]){
    const who=members.find(m=>m.user_id===r.last_actor);
    toast(`${who?who.display_name:'Alguien'} ${JUN_ACTION_LABEL[r.last_action]}.`);
  }
  JUN.lastActionSig=actionSig;
  // Un foco cuenta para mí si estuve en la sala mientras corría.
  if(r.phase==='focus'&&r.running)JUN.focusSeen[r.cycle]=true;
  if(prev&&prev.id===r.id&&r.cycle>prev.cycle){
    for(let c=prev.cycle;c<r.cycle;c++){
      if(JUN.focusSeen[c]&&!JUN.counted[c])junCountFocus(c);
    }
  }
  junSaveLocal();
  const sig=JSON.stringify([r.phase,r.cycle,r.running,r.status,r.last_action,r.updated_at,
    members.map(m=>[m.user_id,m.status,m.online,JSON.stringify(m.arvis||{})])]);
  if(sig!==JUN.sig){JUN.sig=sig;junRerender()}
}
// Los focos de la sala cuentan igual que los individuales: total, minutos del día o del ramo y logros.
function junCountFocus(cycle){
  JUN.counted[cycle]=true;
  const r=JUN.room;if(!r)return;
  const p=pomCfg();
  p.completed=(p.completed||0)+1;
  const c=r.course_name&&S.courses.find(x=>norm(x.name)===norm(r.course_name));
  if(c)S.sessions.push({id:uid(),date:today(),courseId:c.id,minutes:r.focus_min});
  else junAddMinutes(p,r.focus_min);
  save();
  if(p.sound&&typeof beep==='function')beep();
  if(typeof metricsTrack==='function')metricsTrack('pomodoro_completado');
  if(typeof logrosRevisar==='function')logrosRevisar('pomodoro');
  JUN.celebrateUntil=Date.now()+4500;
  toast('¡Ciclo terminado juntos!');
  junRerender();
  setTimeout(junRerender,4600);
}
function junAddMinutes(p,min){
  const d=today();
  if(p.todayDate!==d){p.todayDate=d;p.todayMinutes=0}
  p.todayMinutes=(p.todayMinutes||0)+min;
}
function junEnded(msg){
  const had=!!JUN.roomId;
  const keep={invites:JUN.invites,inviteSeen:JUN.inviteSeen,lastInvites:JUN.lastInvites};
  JUN=Object.assign(junBlank(),keep);
  junSaveLocal();
  if(typeof focusKind==='function'&&focusKind()==='juntos'&&typeof focusClose==='function')focusClose();
  if(had&&msg)toast(msg);
  junRerender(true);
}

/* ---------- Red ---------- */
async function junSync(){
  if(!juntosActive()||JUN.syncing)return;
  JUN.syncing=true;const t0=Date.now();
  try{
    const st=await junRpc('room_sync',{room_id:JUN.roomId,arvis:junMyEquip()});
    if(JUN.error){JUN.error='';junRerender()}
    junApply(st,t0);
  }catch(e){
    const m=junErr(e);
    if(/ya no est|termin|invitaci/i.test(m))junEnded('Ya no estás en la sala.');
    else if(!JUN.error){JUN.error='Reconectando…';junRerender()}
  }finally{JUN.syncing=false;JUN.lastSync=Date.now()}
}
async function junCheckInvites(){
  if(!juntosReady())return;
  JUN.lastInvites=Date.now();
  try{
    const res=await junRpc('my_rooms',{});
    const inv=Array.isArray(res&&res.invites)?res.invites:[];
    const changed=JSON.stringify(inv.map(i=>i.room_id))!==JSON.stringify(JUN.invites.map(i=>i.room_id));
    JUN.invites=inv;
    inv.filter(i=>!JUN.inviteSeen[i.room_id]).forEach(i=>{JUN.inviteSeen[i.room_id]=true;junShowInvite(i)});
    if(res&&res.current&&!JUN.roomId){JUN.roomId=res.current;junSaveLocal();junSync()}
    if(changed)junRerender();
  }catch(e){
    // Si el servidor aún no tiene las funciones de salas, no insistimos cada 30 s: lo avisamos en la vista.
    if(/^Falta actualizar/.test(junErr(e))){JUN.schemaMsg=junErr(e);JUN.lastInvites=Date.now()+3600000;junRerender()}
  }
}
async function junAdvance(){
  const r=JUN.room;if(!r)return;
  const key=r.id+'|'+r.phase+'|'+r.cycle;
  if(JUN.advKey===key)return;
  JUN.advKey=key;
  const t0=Date.now();
  try{junApply(await junRpc('room_advance',{room_id:r.id,expected_phase:r.phase,expected_cycle:r.cycle}),t0)}
  catch(e){JUN.advKey=''}
}

/* ---------- Reloj: un solo intervalo de 1 s ---------- */
function junTick(){
  if(JUN.roomId&&!juntosReady()){junEnded('');return}   // cerró sesión o salió del modo demo
  if(!juntosReady()){junHideInvite();return}
  const now=Date.now();
  if(junVisible()&&now-JUN.lastInvites>=JUN_INVITES_MS)junCheckInvites();
  if(!JUN.roomId)return;
  if(junVisible()&&now-JUN.lastSync>=JUN_SYNC_MS)junSync();
  const r=JUN.room;if(!r)return;
  if(r.running&&junRemaining(r)<=0)junAdvance();
  const left=junRemaining(r),total=junDuration(r)||1;
  document.querySelectorAll('[data-jun-time]').forEach(el=>{el.textContent=pomClock(left)});
  document.querySelectorAll('[data-jun-phase]').forEach(el=>{el.textContent=junPhaseText(r)});
  document.querySelectorAll('[data-jun-progress]').forEach(el=>{el.style.setProperty('--f',`${100-left/total*100}%`)});
}
function junStart(){
  junLoadLocal();
  if(!junTicker)junTicker=setInterval(junTick,1000);
  if(typeof document!=='undefined')document.addEventListener('visibilitychange',()=>{if(!document.hidden){JUN.lastSync=0;JUN.lastInvites=0;junTick()}});
}

/* ---------- Acciones ---------- */
function junPauseSolo(){
  const p=typeof pomCfg==='function'&&pomCfg();
  if(p&&p.running&&typeof pomPause==='function'){pomPause();toast('Pausé tu pomodoro individual: ahora el reloj es el de la sala.')}
}
async function junCreate(opts){
  if(!juntosReady()||JUN.busy)return;
  const o=opts||{};
  const title=o.title!=null?o.title:socialVal('jun-title'),courseName=o.course_name!=null?o.course_name:socialVal('jun-course');
  const invitees=o.invitees||[...document.querySelectorAll('input[name="jun-guest"]:checked')].map(x=>x.value);
  if(!invitees.length&&!o.allowAlone)return toast('Elige al menos un amigo para invitar.');
  const p=pomCfg();
  JUN.busy=true;JUN.msg='';junRerender();
  const t0=Date.now();
  try{
    const st=await junRpc('create_pomodoro_room',{title:String(title||'').trim().slice(0,80),course_name:String(courseName||'').trim().slice(0,120),
      focus_min:p.focusMin,short_min:p.shortMin,long_min:p.longMin,long_every:p.longEvery,invitees});
    JUN.counted={};JUN.focusSeen={};JUN.sig='';JUN.lastActionSig='';
    junPauseSolo();
    junApply(st,t0);
    toast('Sala creada. Cuando tus amigos se unan, verás a sus Arvis aquí.');
    if(typeof go==='function'&&typeof tab!=='undefined'&&tab!=='juntos')go('juntos');
  }catch(e){JUN.msg=junErr(e)}
  finally{JUN.busy=false;junRerender(true)}
}
// Desde una sesión de estudio: invita a quienes participan en ella (que sean mis amigos).
function junFromSession(sessionId){
  const s=(typeof socialSessionFields==='function'?socialSessionFields():[]).find(x=>x.id===sessionId);
  if(!s)return toast('No encontramos esa sesión.');
  const me=junMe(),friendIds=new Set((SOC.friends||[]).map(f=>f.id));
  const people=[s.host].concat((s.invites||[]).filter(i=>i.status==='accepted').map(i=>i.user_id))
    .filter(id=>id&&id!==me&&friendIds.has(id));
  junCreate({title:s.title||'',course_name:s.course_name||'',invitees:[...new Set(people)],allowAlone:true});
}
async function junJoin(roomId){
  if(!juntosReady()||JUN.busy)return;
  JUN.busy=true;junHideInvite();
  const t0=Date.now();
  try{
    const st=await junRpc('join_room',{room_id:roomId});
    JUN.counted={};JUN.focusSeen={};JUN.sig='';JUN.lastActionSig='';
    JUN.invites=JUN.invites.filter(i=>i.room_id!==roomId);
    junPauseSolo();
    junApply(st,t0);
    if(typeof go==='function'&&typeof tab!=='undefined'&&tab!=='juntos')go('juntos');
  }catch(e){toast(junErr(e));JUN.invites=JUN.invites.filter(i=>i.room_id!==roomId)}
  finally{JUN.busy=false;junRerender(true)}
}
async function junDecline(roomId){
  junHideInvite();
  JUN.invites=JUN.invites.filter(i=>i.room_id!==roomId);junRerender();
  try{await junRpc('leave_room',{room_id:roomId})}catch(e){}
}
async function junControl(action){
  if(!juntosActive()||JUN.busy)return;
  JUN.busy=true;
  const t0=Date.now();
  try{junApply(await junRpc('room_control',{room_id:JUN.roomId,action}),t0);JUN.lastActionSig=JUN.room?JUN.room.last_action+'|'+JUN.room.updated_at:''}
  catch(e){toast(junErr(e))}
  finally{JUN.busy=false;junRerender()}
}
async function junLeave(){
  if(!JUN.roomId)return;
  const id=JUN.roomId;
  try{await junRpc('leave_room',{room_id:id})}catch(e){}
  junEnded('Saliste de la sala. Lo que estudiaron juntos ya quedó contado.');
}
async function junClose(){
  if(!JUN.roomId)return;
  if(typeof askConfirm==='function'&&!await askConfirm({title:'Terminar la sala',text:'La sala se cerrará para todas las personas.',okLabel:'Terminar'}))return;
  try{await junRpc('close_room',{room_id:JUN.roomId})}catch(e){return toast(junErr(e))}
  junEnded('Terminaste la sala.');
}

/* ---------- Invitación flotante (visible en cualquier pantalla) ---------- */
function junShowInvite(i){
  if(typeof document==='undefined'||JUN.roomId)return;
  let box=document.getElementById('jun-invite');
  if(!box){box=document.createElement('div');box.id='jun-invite';box.className='jun-invite';box.setAttribute('role','status');document.body.appendChild(box)}
  const what=[i.title,i.course_name].filter(Boolean).join(' · ');
  box.innerHTML=`<p><b>${esc(i.host_name||'Un amigo')}</b> te invita a estudiar juntos${what?`: ${esc(what)}`:''}.</p>
    <div class="row"><button class="btn" type="button" onclick="junJoin('${esc(i.room_id)}')">Unirme</button>
    <button class="btn sec" type="button" onclick="junHideInvite()">Ahora no</button></div>`;
  box.hidden=false;
}
function junHideInvite(){const box=typeof document!=='undefined'&&document.getElementById('jun-invite');if(box){box.hidden=true;box.innerHTML=''}}

/* ---------- Vistas ---------- */
function junArvisRow(size){
  const r=JUN.room,me=junMe(),celebrating=Date.now()<JUN.celebrateUntil;
  const estado=celebrating?'celebrando':(r.phase==='focus'?(r.running?'estudiando':'normal'):'descansando');
  const joined=JUN.members.filter(m=>m.status==='joined');
  return `<div class="jun-arvis-row" aria-label="Arvis de quienes están en la sala">${joined.map(m=>{
    const eq=m.user_id===me?junMyEquip():junSafeEquip(m.arvis),on=m.user_id===me||m.online;
    return `<figure class="jun-arvis${on?'':' off'}" data-member="${esc(m.user_id)}">${arvisFigura(on?estado:'descansando',size,'',eq)}
      <figcaption>${esc(junName(m))}${on?'':'<br><span class="mute">se desconectó</span>'}</figcaption></figure>`;
  }).join('')}</div>${celebrating?'<p class="jun-celebra" role="status">¡Ciclo terminado juntos!</p>':''}`;
}
function junLastActionText(){
  const r=JUN.room;if(!r||!JUN_ACTION_LABEL[r.last_action]||!r.last_actor)return r&&r.last_action==='auto_pause'?'El reloj quedó en pausa porque nadie estaba conectado.':'';
  const m=JUN.members.find(x=>x.user_id===r.last_actor);
  return `${r.last_actor===junMe()?'Tú':(m?m.display_name:'Alguien')} ${JUN_ACTION_LABEL[r.last_action]}.`;
}
function junControlsHtml(prefix,bare){
  const r=JUN.room,dis=JUN.busy?'disabled':'';
  const main=r.running?`<button class="btn" ${dis} data-focus-id="${prefix}-pause" onclick="junControl('pause')">Pausar</button>`
    :`<button class="btn" ${dis} data-focus-id="${prefix}-start" onclick="junControl('${r.left_ms<junDuration(r)?'resume':'start'}')">${r.left_ms<junDuration(r)?'Reanudar':'Iniciar'}</button>`;
  const btns=`${main}
    <button class="btn sec" ${dis} data-focus-id="${prefix}-skip" onclick="junControl('skip')">Saltar fase</button>
    <button class="btn sec" ${dis} data-focus-id="${prefix}-reset" onclick="junControl('reset')">Reiniciar</button>`;
  return bare?btns:`<div class="pom-actions">${btns}</div>`;
}
function junRoomHtml(){
  const r=JUN.room,me=junMe();
  if(!r)return `<div class="card"><h2>Estudiar juntos</h2><div class="empty">Conectando con la sala…</div>
    <div class="row"><button class="btn sec" onclick="junLeave()">Salir de la sala</button></div></div>`;
  const what=[r.title,r.course_name].filter(Boolean).join(' · ');
  const waiting=JUN.members.filter(m=>m.status==='invited');
  return `<div class="card jun-room">
    <div class="row" style="justify-content:space-between;align-items:flex-start">
      <div><h2 style="margin:0">Estudiar juntos</h2>${what?`<p class="mute" style="margin:4px 0 0">${esc(what)}</p>`:''}</div>
      <span class="tag soc-ok">${JUN.members.filter(m=>m.status==='joined').length} en la sala</span></div>
    ${JUN.error?`<div class="banner info" role="status">${esc(JUN.error)}</div>`:''}
    ${junArvisRow(96)}
    ${waiting.length?`<p class="mute">Esperando a: ${waiting.map(m=>esc(m.display_name)).join(', ')}</p>`:''}
    <div class="stats"><div class="stat pom-clock"><b data-jun-time>${pomClock(junRemaining(r))}</b><span class="mute" data-jun-phase>${esc(junPhaseText(r))}</span>
      <div class="pom-bar" data-jun-progress style="--f:0%" aria-hidden="true"></div></div></div>
    ${junControlsHtml('jun')}
    <p class="mute jun-last" aria-live="polite">${esc(junLastActionText())}</p>
    <div class="row"><button class="btn sec" data-focus-id="jun-full" onclick="junFocusOpen()">Pantalla completa</button>
      <button class="btn sec" onclick="junLeave()">Salir de la sala</button>
      ${r.host===me?'<button class="btn del" onclick="junClose()">Terminar para todos</button>':''}</div>
    <p class="mute" style="margin-bottom:0">Foco ${r.focus_min} min · descanso ${r.short_min} min · descanso largo ${r.long_min} min cada ${r.long_every} focos. Cualquiera puede iniciar o pausar. Cada foco terminado cuenta para tus logros y tu registro${r.course_name?' (en el ramo con el mismo nombre, si lo tienes)':''}.</p>
  </div>`;
}
function junFocusHtml(){
  const r=JUN.room;
  if(!r)return '<div class="empty">La sala terminó.</div>';
  return `<div class="focus-pom jun-focus">${junArvisRow(110)}
    <b class="focus-pom-clock" data-jun-time>${pomClock(junRemaining(r))}</b>
    <div class="focus-pom-phase" data-jun-phase>${esc(junPhaseText(r))}</div>
    <div class="pom-bar" data-jun-progress style="--f:0%" aria-hidden="true"></div>
    <div class="focus-actions">${junControlsHtml('jun-focus',true)}</div>
    <p class="mute jun-last">${esc(junLastActionText())}</p>
  </div>`;
}
function junFocusOpen(){
  if(typeof focusOpen!=='function'||!JUN.room)return;
  if(focusKind()==='juntos'){focusRender();return}
  focusOpen({kind:'juntos',title:'Estudiar juntos',content:junFocusHtml});
}
function junInvitesHtml(){
  if(!JUN.invites.length)return '';
  return `<div class="card"><h3>Te invitaron a estudiar</h3>${JUN.invites.map(i=>`<div class="task"><span style="flex:1"><b>${esc(i.host_name||'Un amigo')}</b>${[i.title,i.course_name].filter(Boolean).length?' · '+esc([i.title,i.course_name].filter(Boolean).join(' · ')):''}</span>
    <button class="btn" onclick="junJoin('${esc(i.room_id)}')">Unirme</button>
    <button class="btn sec" onclick="junDecline('${esc(i.room_id)}')">Ahora no</button></div>`).join('')}</div>`;
}
function junCreateHtml(){
  const p=pomCfg(),friends=SOC.friends||[];
  return `<div class="card"><h3>Crear una sala</h3>
    <p class="mute" style="margin-top:0">Todos ven el mismo reloj y el Arvis de cada uno estudia junto a los demás. Se usa tu configuración de pomodoro: foco ${p.focusMin} min, descanso ${p.shortMin} min y descanso largo ${p.longMin} min cada ${p.longEvery} focos.</p>
    <div class="row"><input id="jun-title" maxlength="80" placeholder="¿Qué van a estudiar? (opcional)" style="flex:2;min-width:200px">
      <input id="jun-course" list="jun-courses" maxlength="120" placeholder="Ramo (opcional)" style="flex:1;min-width:160px">
      <datalist id="jun-courses">${S.courses.map(c=>`<option value="${esc(c.name)}">`).join('')}</datalist></div>
    <p class="mute" style="margin:10px 0 6px">Invitar a (hasta 7):</p>
    <div class="soc-checks">${friends.map(f=>`<label class="soc-check"><input type="checkbox" name="jun-guest" value="${esc(f.id)}"> ${esc(f.display_name)}</label>`).join('')||'<span class="mute">Aún no tienes amigos. Agrégalos en <b>Social → Amigos</b>.</span>'}</div>
    ${JUN.msg?`<div class="banner info" role="alert">${esc(JUN.msg)}</div>`:''}
    <div class="row" style="margin-top:10px"><button class="btn" data-focus-id="jun-create" ${JUN.busy||!friends.length?'disabled':''} onclick="junCreate()">Crear sala e invitar</button></div>
  </div>`;
}
function viewJuntos(){
  const help=typeof screenHelp==='function'?screenHelp('juntos'):'';
  if(!juntosReady()){
    return `${help}<div class="card"><h2>Estudiar juntos</h2>
      <p>Haz pomodoros en tiempo real con tus amigos: todos ven el mismo reloj y sus Arvis estudian juntos.</p>
      <p class="mute">Para usarlo necesitas iniciar sesión en Amigos${typeof socialRealConfigured==='function'&&!socialRealConfigured()?' o probar el modo demo':''}.</p>
      <div class="row"><button class="btn" onclick="go('amigos')">Ir a Amigos</button></div></div>`;
  }
  if(JUN.roomId)return help+(typeof socialDemoBanner==='function'?socialDemoBanner():'')+junRoomHtml();
  return `${help}${typeof socialDemoBanner==='function'?socialDemoBanner():''}${JUN.schemaMsg?`<div class="banner go" role="alert">${esc(JUN.schemaMsg)}</div>`:''}${junInvitesHtml()}${junCreateHtml()}
    <p class="mute">${typeof socialDemoActive==='function'&&socialDemoActive()?'En el modo demo los amigos y la sala son de ejemplo y nada sale de este navegador.':'Al servidor van la sala, quién participa, el estado del reloj y los accesorios de tu Arvis.'} El ánimo de Arvis, tu energía, el check-in y tus notas <b>nunca</b> se envían.</p>`;
}
// Aviso en Herramientas cuando el pomodoro individual está bloqueado por la sala.
function juntosPomodoroBanner(){
  if(!juntosActive())return '';
  return `<div class="banner info jun-solo-lock">Estás en una sala con amigos: el reloj compartido reemplaza a tu pomodoro individual.
    <div class="row" style="margin-top:6px"><button class="btn sec" onclick="go('juntos')">Ir a la sala</button></div></div>`;
}
function juntosOpenTab(){
  if(!juntosReady())return;
  if(typeof socialOpenTab==='function'&&!(SOC.friends||[]).length)socialOpenTab();
  JUN.lastInvites=0;JUN.lastSync=0;junTick();
}
junStart();
