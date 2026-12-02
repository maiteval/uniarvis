/* U.A.R.V.I.S. · Chat de Arvis con IA real (modo Personal).
   Las respuestas las genera Google Gemini a través de la Edge Function "arvis-chat" de Supabase:
   la clave de Gemini vive solo en Supabase, nunca en este código.
   Se envía SOLO lo que arma iaContexto(): ramos y notas, próximas fechas y tareas de hoy y mañana.
   Nunca se envía el check-in, la energía, el ánimo, el sueño, el diario, el nombre, el correo ni la carrera.
   Arvis no cambia nada por su cuenta: propone y el estudiante confirma (chatRunProposal). */
const IA_FN='/functions/v1/arvis-chat',IA_TIMEOUT=20000,IA_CTX_MAX=6000;
const IA_TIPOS=['evaluacion','entrega','control','otro'];
const IA_DIAS=['domingo','lunes','martes','miércoles','jueves','viernes','sábado'];

// El chat con IA real es solo del modo Personal (el Institucional usa ArvisIA simulada).
const iaRealModo=()=>!(typeof isInstitutional==='function'&&isInstitutional());
const iaRealConfigurado=()=>typeof socialRealConfigured==='function'&&socialRealConfigured();
const iaConsentida=()=>!!(S&&S.settings&&S.settings.iaConsent);
const iaSesion=()=>iaRealConfigurado()&&!(typeof socialDemoActive==='function'&&socialDemoActive())&&!!socialAuth();
const iaFechaOk=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&fmt(parse(d))===d;
const iaCorta=(s,n)=>String(s==null?'':s).replace(/\s+/g,' ').trim().slice(0,n);

function iaContexto(){
  const t0=today(),man=addDays(t0,1),lim=addDays(t0,21);
  const ctx={
    hoy:t0,diaSemana:IA_DIAS[parse(t0).getDay()],
    ramos:S.courses.slice(0,15).map(c=>({id:c.id,nombre:iaCorta(c.name,60),
      notaAprobacion:Number.isFinite(c.passGrade)?c.passGrade:4,
      notas:(c.grades||[]).slice(0,12).map(g=>{const o={nombre:iaCorta(g.name,40),ponderacion:g.weight};if(g.score!=null)o.nota=g.score;return o})})),
    fechas:S.events.filter(e=>e.date>=t0&&e.date<=lim).sort((a,b)=>a.date.localeCompare(b.date)).slice(0,25)
      .map(e=>({id:e.id,ramoId:e.courseId,titulo:iaCorta(e.title,80),fecha:e.date,tipo:e.type})),
    tareas:S.tasks.filter(t=>t.date===t0||t.date===man).slice(0,20)
      .map(t=>({id:t.id,ramoId:t.courseId,titulo:iaCorta(t.title,80),minutos:t.minutes,fecha:t.date,hecha:!!t.done})),
    capacidadHoyMin:typeof capFor==='function'?capFor(t0):null,
    minutosHechosHoy:typeof doneToday==='function'?doneToday():null
  };
  // Si no cabe, se recortan primero las tareas de mañana, luego las fechas más lejanas y las notas.
  const largo=()=>JSON.stringify(ctx).length;
  while(largo()>IA_CTX_MAX){
    const iMan=ctx.tareas.map(t=>t.fecha).lastIndexOf(man);
    if(iMan>=0)ctx.tareas.splice(iMan,1);
    else if(ctx.fechas.length>5)ctx.fechas.pop();
    else{const r=ctx.ramos.find(x=>x.notas.length);if(r)r.notas.pop();else if(ctx.ramos.length>1)ctx.ramos.pop();else break}
  }
  return ctx;
}

// Historial para la IA: solo texto de la conversación real (sin los mensajes locales de bienvenida o permiso).
function iaHistorial(msgs){
  return (msgs||[]).filter(m=>!m.local&&(m.from==='yo'||m.from==='arvis')&&m.text)
    .slice(-11,-1).map(m=>({rol:m.from==='yo'?'usuario':'arvis',texto:iaCorta(m.text,400)}));
}

// Convierte una propuesta de la IA al formato de chatProposals, validándola contra los datos reales.
function iaPropuesta(p){
  if(!p||typeof p!=='object')return null;
  const t0=today();
  if(p.tipo==='agregarFecha'){
    if(!course(p.ramoId)||!iaFechaOk(p.fecha)||p.fecha<t0)return null;
    const title=iaCorta(p.titulo,120)||'Evaluación',type=IA_TIPOS.indexOf(p.tipoFecha)>=0?p.tipoFecha:'evaluacion';
    return {kind:'addEvent',label:`Agregar «${title}» el ${dshort(p.fecha)}`,data:{courseId:p.ramoId,title,date:p.fecha,type}};
  }
  if(p.tipo==='moverFecha'){
    const e=S.events.find(x=>x.id===p.fechaId);
    if(!e||!iaFechaOk(p.fecha)||p.fecha<t0||p.fecha===e.date)return null;
    return {kind:'moveEvent',label:`Mover «${iaCorta(e.title,60)}» al ${dshort(p.fecha)}`,data:{eventId:e.id,date:p.fecha}};
  }
  if(p.tipo==='eliminarFecha'){
    const e=S.events.find(x=>x.id===p.fechaId);
    if(!e)return null;
    return {kind:'delEvent',label:`Eliminar «${iaCorta(e.title,60)}»`,data:{eventId:e.id}};
  }
  if(p.tipo==='marcarTarea'){
    const t=S.tasks.find(x=>x.id===p.tareaId);
    if(!t||t.done)return null;
    return {kind:'doneTask',label:`Marcar «${iaCorta(t.title,60)}» como hecha`,data:{taskId:t.id}};
  }
  return null;
}

async function iaFetch(body){
  if(!(await socialEnsureToken()))return {status:401};
  const ctl=typeof AbortController==='function'?new AbortController():null;
  const timer=ctl?setTimeout(()=>ctl.abort(),IA_TIMEOUT):null;
  try{
    const h=socialHeaders(true);h['Content-Type']='application/json';
    const r=await fetch(socialBase()+IA_FN,{method:'POST',headers:h,body:JSON.stringify(body),signal:ctl?ctl.signal:undefined});
    let j=null;try{j=await r.json()}catch(e){}
    return {status:r.status,j};
  }catch(e){return {status:0}}
  finally{if(timer)clearTimeout(timer)}
}

const IA_PERMISO='Para responderte uso Gemini, la IA de Google. Le envío tus ramos, notas, próximas fechas y tareas de hoy; nunca tu check-in, ánimo, sueño ni diario. En la versión gratuita Google puede usar lo que escribes para mejorar sus productos, así que no escribas datos muy personales.';
function iaPedirPermiso(){
  return {texto:IA_PERMISO,local:true,acciones:[{label:'Acepto',fn:'iaAceptar',boton:'pri'},{label:'Ahora no',fn:'iaRechazar',boton:'sec'}]};
}
function iaAceptar(){
  S.settings.iaConsent=today();save();
  chatSay({estado:'celebrando',local:true,sugerir:true,texto:'¡Gracias! Pregúntame lo que quieras sobre tu semana, tus fechas o tus notas.'});
}
function iaRechazar(){
  chatSay({local:true,texto:'Sin problema: no envié nada. Si cambias de opinión, escríbeme de nuevo.'});
}
function iaRetirarPermiso(){
  S.settings.iaConsent=null;save();
  if(typeof chatMsgs!=='undefined'){chatMsgs=[];chatProposals={}}
  render();
}

// Cerebro del chat en modo Personal. Devuelve el mismo formato que ArvisIA.chat().
async function iaRealChat(mensaje,historial){
  if(!iaRealConfigurado())return {local:true,texto:'El chat con IA no está configurado en esta copia de la app.'};
  if(!iaSesion())return {local:true,texto:'Para conversar conmigo necesitas iniciar sesión en Social (la misma cuenta de Amigos).',acciones:[{label:'Ir a Amigos',go:'amigos'}]};
  if(!iaConsentida())return {...iaPedirPermiso(),texto:'Antes de responderte necesito tu permiso. '+IA_PERMISO};
  const {status,j}=await iaFetch({mensaje:iaCorta(mensaje,400),historial:iaHistorial(historial),contexto:iaContexto()});
  if(status===200&&j&&typeof j.texto==='string'&&j.texto.trim()){
    const props=(Array.isArray(j.propuestas)?j.propuestas:[]).map(iaPropuesta).filter(Boolean).slice(0,3);
    const estado=typeof ARVIS_MENSAJES!=='undefined'&&ARVIS_MENSAJES[j.estado]?j.estado:'normal';
    return {texto:iaCorta(j.texto,1200),estado,propuesta:props[0]||null,masPropuestas:props.slice(1)};
  }
  if(status===401)return {local:true,texto:'Tu sesión venció. Inicia sesión de nuevo en Amigos para seguir conversando.',acciones:[{label:'Ir a Amigos',go:'amigos'}]};
  if(status===429)return {local:true,estado:'descansando',texto:'Llegamos al límite de mensajes de hoy. Mañana seguimos.'};
  return {local:true,texto:'No pude conectarme ahora. Intenta en un rato.'};
}
