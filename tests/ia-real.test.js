// Chat de Arvis con IA real (modo Personal): sesión, permiso, datos enviados, propuestas y errores.
// La Edge Function de Supabase se simula con page.route: nunca se llama a Gemini de verdad.
const {chromium}=require('playwright');
const fs=require('fs');

(async()=>{
  const base=process.argv[2],tmp=process.argv[3]||'tests/out/ia-real';fs.mkdirSync(tmp,{recursive:true});
  const b=await chromium.launch();
  const res=[],errs=[],external=[],llamadas=[];
  const ok=(n,c,x='')=>res.push((c?'OK   ':'FALLA')+' '+n+(x?'  → '+x:''));
  const local=new URL(base).origin;
  let respuesta={status:200,body:{texto:'Hola',estado:'normal',propuestas:[]}};
  const ctx=await b.newContext({serviceWorkers:'block',viewport:{width:1100,height:850}});
  await ctx.addInitScript(()=>{try{localStorage.setItem('entrenador-academico-tour-seen-v1','1')}catch(e){}});
  await ctx.route('**/*',r=>{
    let u;try{u=new URL(r.request().url())}catch(e){return r.continue()}
    if(u.origin===local||!/^https?:$/.test(u.protocol))return r.continue();
    if(/\.supabase\.co$/.test(u.hostname)&&u.pathname==='/functions/v1/arvis-chat'){
      const q=r.request();
      llamadas.push({headers:q.headers(),body:JSON.parse(q.postData()||'{}')});
      return r.fulfill({status:respuesta.status,contentType:'application/json',body:JSON.stringify(respuesta.body)});
    }
    if(/\.supabase\.co$/.test(u.hostname))return r.fulfill({status:200,contentType:'application/json',body:'[]'});
    external.push(u.href);return r.abort();
  });
  const p=await ctx.newPage();
  p.on('pageerror',e=>errs.push('pageerror: '+e.message));
  p.on('console',m=>{if(m.type()==='error'&&!/Failed to load resource/.test(m.text()))errs.push('console: '+m.text())});
  await p.goto(base);
  await p.evaluate(()=>{
    S=fresh();S.profile={name:'Ana',career:'Ingeniería',university:''};S.account.type='personal';
    S.courses=[{id:'c1',name:'Cálculo Numérico',difficulty:3,color:'#3b6df0',grades:[{id:'g1',name:'C1',weight:30,score:4.5}],share:false,passGrade:4,roundFinal:true},
      {id:'c2',name:'Termodinámica',difficulty:3,color:'#e0693a',grades:[],share:false,passGrade:4,roundFinal:true}];
    S.events=[{id:'e1',courseId:'c2',title:'Certamen 1',date:addDays(today(),4),type:'evaluacion'}];
    S.wellbeing.diary=[{date:today(),mood:3,energy:3,sleep:3,tags:[],note:'SECRETO_DIARIO',ts:1}];
    replanAll();save();go('inicio');
  });

  const last=()=>p.locator('.chat-msg.arvis').last().innerText();
  const send=async m=>{await p.fill('#chat-input',m);await p.press('#chat-input','Enter')};
  const settled=async()=>{await p.waitForFunction(()=>!chatBusy&&!document.querySelector('.chat-typing'),null,{timeout:8000});await p.waitForTimeout(40)};
  const say=async m=>{await send(m);await settled();return last()};

  ok('modo Personal muestra el chat con IA real',await p.locator('#chat-fab').count()===1);
  await p.click('#chat-fab');await p.waitForSelector('#chat-panel');
  const head=await p.locator('#chat-panel').innerText();
  ok('el panel avisa que usa Gemini y no envía bienestar',/IA · Gemini/.test(head)&&/nunca tu bienestar/.test(head),head.slice(0,160));
  ok('sin sesión pide iniciar sesión en Social',/iniciar sesión en Social/.test(await last()));
  const sinSesion=await say('¿Qué tengo hoy?');
  ok('sin sesión no se llama a la IA',llamadas.length===0&&/iniciar sesión/.test(sinSesion),sinSesion);

  await p.evaluate(()=>{
    localStorage.setItem('entrenador-academico-social-v1',JSON.stringify({access_token:'TOKEN_PRUEBA',refresh_token:'r',
      expires_at:Math.floor(Date.now()/1000)+86400,user_id:'00000000-0000-0000-0000-000000000001',email:'ana@correo.cl'}));
    SOC_AUTH=null;chatToggle(false);chatMsgs=[];chatProposals={};
  });
  await p.click('#chat-fab');await p.waitForSelector('#chat-panel');
  ok('con sesión y sin permiso muestra la tarjeta de permiso',/Para responderte uso Gemini/.test(await last())&&
    await p.locator('.chat-msg.arvis').last().locator('button',{hasText:'Acepto'}).count()===1);
  const antes=await say('hola');
  ok('sin permiso no se envía nada',llamadas.length===0&&/necesito tu permiso/.test(antes),antes.slice(0,80));
  await p.locator('.chat-msg.arvis').last().locator('button',{hasText:'Acepto'}).click();
  ok('aceptar guarda el permiso',await p.evaluate(()=>S.settings.iaConsent===today()));

  const f5=await p.evaluate(()=>addDays(today(),5));
  respuesta={status:200,body:{texto:'Tienes el Certamen 1 de Termodinámica en 4 días.',estado:'preocupado',propuestas:[
    {tipo:'agregarFecha',ramoId:'c1',titulo:'Control 2',fecha:f5,tipoFecha:'control'},
    {tipo:'agregarFecha',ramoId:'NO_EXISTE',titulo:'X',fecha:f5,tipoFecha:'control'},
    {tipo:'moverFecha',fechaId:'e1',fecha:'2020-01-01'}]}};
  const nEv=await p.evaluate(()=>S.events.length);
  const r1=await say('¿Qué tengo esta semana?');
  const env=llamadas[0]||{headers:{},body:{}},txt=JSON.stringify(env.body);
  ok('envía el mensaje con el token de la sesión',llamadas.length===1&&env.headers.authorization==='Bearer TOKEN_PRUEBA'&&!!env.headers.apikey&&
    env.body.mensaje==='¿Qué tengo esta semana?');
  ok('el contexto trae ramos, notas y fechas',env.body.contexto&&env.body.contexto.ramos.length===2&&env.body.contexto.ramos[0].notas[0].nota===4.5&&
    env.body.contexto.fechas.some(e=>e.id==='e1'),txt.slice(0,200));
  ok('NO envía bienestar, nombre, carrera ni correo',!/SECRETO_DIARIO|mood|energy|sleep|diary|wellbeing|checkin|Ingenier|ana@correo/i.test(txt)&&!/\bAna\b/.test(txt),txt.slice(0,300));
  ok('el historial no incluye los mensajes de permiso ni el que no se envió',Array.isArray(env.body.historial)&&
    !/Gemini|permiso|hola/.test(JSON.stringify(env.body.historial)),JSON.stringify(env.body.historial));
  ok('muestra la respuesta de la IA con su cara',/Certamen 1/.test(r1)&&
    (await p.locator('.chat-msg.arvis').last().locator('img.arvis-base').getAttribute('src'))==='icons/arvis/arvis-preocupado.svg');
  const botones=await p.locator('.chat-msg.arvis button',{hasText:'Agregar «Control 2»'}).count();
  const otros=await p.locator('.chat-msg.arvis button',{hasText:/Agregar «X»|Mover/}).count();
  ok('solo la propuesta válida aparece y no se aplica sola',botones===1&&otros===0&&await p.evaluate(n=>S.events.length===n,nEv),JSON.stringify({botones,otros}));
  await p.locator('.chat-msg.arvis button',{hasText:'Agregar «Control 2»'}).click();
  ok('al confirmar se agrega la fecha',await p.evaluate(f=>S.events.some(e=>e.courseId==='c1'&&e.title==='Control 2'&&e.date===f&&e.type==='control'),f5));

  respuesta={status:200,body:{texto:'Te sugiero repasar Cálculo.',estado:'estudiando',propuestas:[]}};
  await say('¿Y después?');
  const h2=(llamadas[1]||{body:{}}).body.historial||[];
  ok('el historial lleva la conversación real',h2.length>=2&&h2[0].rol==='usuario'&&/esta semana/.test(h2[0].texto)&&h2.some(m=>m.rol==='arvis'&&/Certamen 1/.test(m.texto)),JSON.stringify(h2));

  respuesta={status:429,body:{error:'limite'}};
  ok('límite diario: mensaje amable',/límite de mensajes de hoy/.test(await say('otra')));
  respuesta={status:500,body:{error:'ia'}};
  ok('error del servidor: mensaje de reintento',/No pude conectarme/.test(await say('otra más')));
  respuesta={status:401,body:{error:'sin_sesion'}};
  ok('sesión rechazada: pide iniciar sesión de nuevo',/sesión venció/.test(await say('y ahora')));

  await p.evaluate(()=>{chatToggle(false);go('tema')});
  ok('Ajustes muestra el permiso del chat con IA',await p.locator('#ia-ajustes input[type=checkbox]').isChecked());
  await p.locator('#ia-ajustes input[type=checkbox]').click();await p.waitForTimeout(100);
  ok('retirar el permiso lo borra',await p.evaluate(()=>S.settings.iaConsent===null)&&
    /Aún no has dado permiso/.test(await p.locator('#ia-ajustes').innerText()));
  ok('el permiso sobrevive a un respaldo',await p.evaluate(()=>{S.settings.iaConsent='2026-12-01';const c=cleanState(JSON.parse(JSON.stringify(S)));return c.settings.iaConsent==='2026-12-01'&&validState(c)===null}));

  const nLl=llamadas.length;
  await p.evaluate(async()=>{linkInstitution('udec','ana@udec.cl',await makeInstAuth('Clave1234'));instSessionSet();render()});
  ok('al pasar a Institucional se borra la conversación de la IA real',await p.evaluate(()=>chatMsgs.length===0&&chatOpen===false));
  await p.click('#chat-fab');await p.waitForSelector('#chat-panel');
  await say('¿Qué tengo hoy?');
  ok('Institucional sigue con la IA simulada (no llama a la función)',llamadas.length===nLl&&/IA · demo/.test(await p.locator('#chat-panel').innerText()));

  ok('sin otras peticiones externas',external.length===0,external.slice(0,3).join(' | '));
  ok('sin errores en consola',errs.length===0,errs.join(' | '));
  console.log(res.join('\n'));
  process.exitCode=res.some(x=>x.startsWith('FALLA'))?1:0;
  await b.close();
})().catch(e=>{console.error('ERROR DEL TEST',e);process.exit(1)});
