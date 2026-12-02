// Estudiar juntos: dos personas en dos navegadores comparten una sala de pomodoro.
// Supabase se simula aquí con page.route y un estado en memoria compartido por ambas páginas.
const {chromium}=require('playwright');
const fs=require('fs');

(async()=>{
  const base=process.argv[2],tmp=process.argv[3];
  fs.mkdirSync(tmp,{recursive:true});
  const b=await chromium.launch();
  const res=[],errs=[];
  const ok=(n,c,x='')=>res.push((c?'OK   ':'FALLA')+' '+n+(x?'  → '+x:''));
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const waitFor=async(fn,ms=12000)=>{const end=Date.now()+ms;while(Date.now()<end){try{if(await fn())return true}catch(e){}await sleep(100)}return false};
  const SUPA='https://juntos.supabase.co';
  const A='aaaaaaaa-1111-4111-8111-111111111111',B='bbbbbbbb-2222-4222-8222-222222222222';
  const TOKENS={'tk-A':A,'tk-B':B};

  /* ---------- Supabase simulado (misma lógica que los RPCs de schema.sql) ---------- */
  const DB={profiles:{},rooms:[],members:[],seq:0,advances:0};
  DB.profiles[A]={id:A,display_name:'Ana',friend_code:'ANAAAAAA'};
  DB.profiles[B]={id:B,display_name:'Beto',friend_code:'BETOBETO'};
  const bodies=[];
  const friends=u=>u===A?[B]:u===B?[A]:[];
  const phaseMs=(r,ph)=>(ph==='focus'?r.focus_min:ph==='short'?r.short_min:r.long_min)*60000;
  const member=(rid,u)=>DB.members.find(m=>m.room_id===rid&&m.user_id===u);
  const SLOTS=['cabeza','cara','espalda','mano'];
  const cleanArvis=a=>{const o={};if(a&&typeof a==='object'&&!Array.isArray(a))for(const k of SLOTS)if(typeof a[k]==='string'&&/^[a-z0-9-]{0,40}$/.test(a[k]))o[k]=a[k];return o};
  const state=r=>({room:Object.assign({},r,{ends_at_ms:r.ends_at}),
    members:DB.members.filter(m=>m.room_id===r.id&&m.status!=='left').map(m=>({user_id:m.user_id,display_name:DB.profiles[m.user_id].display_name,
      status:m.status,online:m.status==='joined'&&Date.now()-m.last_seen<20000,arvis:m.arvis})),server_now:Date.now()});
  const closeIfEmpty=rid=>{const r=DB.rooms.find(x=>x.id===rid);if(r&&!DB.members.some(m=>m.room_id===rid&&m.status==='joined')){r.status='closed';r.running=false;r.ends_at=null}};
  function rpc(name,me,body){
    const joined=rid=>{const m=member(rid,me);return m&&m.status==='joined'};
    const room=rid=>DB.rooms.find(x=>x.id===rid);
    if(name==='create_pomodoro_room'){
      const guests=[...new Set(body.invitees||[])].filter(x=>x&&x!==me);
      if(guests.some(g=>friends(me).indexOf(g)<0))return [400,{message:'Solo puedes invitar a tus amigos.'}];
      const r={id:'room-'+(++DB.seq),host:me,title:body.title,course_name:body.course_name,focus_min:body.focus_min,short_min:body.short_min,
        long_min:body.long_min,long_every:body.long_every,phase:'focus',cycle:0,running:false,ends_at:null,left_ms:body.focus_min*60000,
        last_action:'created',last_actor:me,status:'open',updated_at:new Date().toISOString()};
      DB.rooms.push(r);
      DB.members.push({room_id:r.id,user_id:me,status:'joined',last_seen:Date.now(),arvis:{}});
      guests.forEach(g=>DB.members.push({room_id:r.id,user_id:g,status:'invited',last_seen:0,arvis:{}}));
      return [200,state(r)];
    }
    if(name==='join_room'){
      const r=room(body.room_id),m=r&&member(r.id,me);
      if(!m)return [400,{message:'No tienes invitación a esa sala.'}];
      if(r.status!=='open')return [400,{message:'Esa sala ya terminó.'}];
      m.status='joined';m.last_seen=Date.now();return [200,state(r)];
    }
    if(name==='leave_room'){const m=member(body.room_id,me);if(m)m.status='left';closeIfEmpty(body.room_id);return [204,null]}
    if(name==='room_sync'){
      if(!joined(body.room_id))return [400,{message:'Ya no estás en esta sala.'}];
      const m=member(body.room_id,me);m.last_seen=Date.now();m.arvis=cleanArvis(body.arvis);
      return [200,state(room(body.room_id))];
    }
    if(name==='room_control'){
      if(!joined(body.room_id))return [400,{message:'Ya no estás en esta sala.'}];
      const r=room(body.room_id),a=body.action,now=Date.now();
      if(a==='start'||a==='resume'){if(!r.running){r.ends_at=now+Math.max(r.left_ms,1000);r.running=true}}
      else if(a==='pause'){if(r.running){r.left_ms=Math.max(0,r.ends_at-now);r.ends_at=null;r.running=false}}
      else if(a==='skip'){r.phase=r.phase==='focus'?'short':'focus';r.left_ms=phaseMs(r,r.phase);r.ends_at=r.running?now+r.left_ms:null}
      else if(a==='reset'){r.left_ms=phaseMs(r,r.phase);r.ends_at=null;r.running=false}
      else return [400,{message:'Acción no válida.'}];
      r.last_action=a;r.last_actor=me;r.updated_at=new Date().toISOString();
      return [200,state(r)];
    }
    if(name==='room_advance'){
      if(!joined(body.room_id))return [400,{message:'Ya no estás en esta sala.'}];
      const r=room(body.room_id),now=Date.now();
      if(r.status==='open'&&r.running&&r.ends_at<=now&&r.phase===body.expected_phase&&r.cycle===body.expected_cycle){
        DB.advances++;
        if(r.phase==='focus'){r.cycle++;r.phase=r.cycle%r.long_every===0?'long':'short'}else r.phase='focus';
        r.left_ms=phaseMs(r,r.phase);r.running=true;r.ends_at=now+r.left_ms;r.last_action='advance';r.last_actor=null;r.updated_at=new Date().toISOString();
      }
      return [200,state(r)];
    }
    if(name==='my_rooms'){
      const invites=DB.members.filter(m=>m.user_id===me&&m.status==='invited').map(m=>DB.rooms.find(r=>r.id===m.room_id))
        .filter(r=>r&&r.status==='open').map(r=>({room_id:r.id,host:r.host,host_name:DB.profiles[r.host].display_name,title:r.title,course_name:r.course_name}));
      const cur=DB.members.find(m=>m.user_id===me&&m.status==='joined'&&DB.rooms.find(r=>r.id===m.room_id&&r.status==='open'));
      return [200,{invites,current:cur?cur.room_id:null}];
    }
    if(name==='close_room'){const r=room(body.room_id);if(!r||r.host!==me)return [400,{message:'Solo quien creó la sala puede terminarla.'}];r.status='closed';return [204,null]}
    return [404,{message:'rpc no simulado '+name}];
  }
  async function handle(route){
    const req=route.request(),u=new URL(req.url()),p=u.pathname,method=req.method();
    let body=null;try{body=req.postDataJSON()}catch(e){}
    if(body!=null)bodies.push({path:p,body});
    const tk=String(req.headers()['authorization']||'').replace(/^Bearer /,''),me=TOKENS[tk];
    const json=(s,o)=>route.fulfill({status:s,contentType:'application/json',body:o==null?'':JSON.stringify(o)});
    if(!req.headers()['apikey'])return json(401,{message:'No API key found in request'});
    if(p.startsWith('/rest/v1/')&&!me)return json(401,{message:'JWT expired'});
    if(p==='/rest/v1/profiles'&&method==='GET'){
      const id=u.searchParams.get('id')||'';
      const ids=id.startsWith('eq.')?[id.slice(3)]:(id.match(/[0-9a-f-]{36}/g)||[]);
      return json(200,ids.map(x=>DB.profiles[x]).filter(Boolean));
    }
    if(p==='/rest/v1/friendships'&&method==='GET')return json(200,[{id:'f1',requester:A,addressee:B,status:'accepted',created_at:new Date().toISOString()}]);
    if(['/rest/v1/study_sessions','/rest/v1/session_invites','/rest/v1/shared_events'].includes(p))return json(200,method==='GET'?[]:null);
    if(p.startsWith('/rest/v1/rpc/')&&method==='POST'){const [s,o]=rpc(p.slice(13),me,body||{});return s===204?route.fulfill({status:204,body:''}):json(s,o)}
    return json(404,{message:'no simulado '+p});
  }

  const contexts=[];
  async function person(token,name,equip){
    const ctx=await b.newContext({serviceWorkers:'block'});contexts.push(ctx);
    await ctx.addInitScript(([tk,uid])=>{try{
      localStorage.setItem('entrenador-academico-tour-seen-v1','1');
      localStorage.setItem('entrenador-academico-social-v1',JSON.stringify({access_token:tk,refresh_token:'rf',expires_at:Math.floor(Date.now()/1000)+36000,user_id:uid,email:uid+'@x.cl'}));
    }catch(e){}},[token,TOKENS[token]]);
    await ctx.route('**/js/config.js',r=>r.fulfill({contentType:'text/javascript',body:`const SUPABASE_URL='${SUPA}';const SUPABASE_ANON_KEY='sb_publishable_test';`}));
    await ctx.route(SUPA+'/**',handle);
    const p=await ctx.newPage();
    p.on('pageerror',e=>errs.push(name+' pageerror: '+e.message));
    p.on('console',m=>{if(m.type()==='error')errs.push(name+' console: '+m.text())});
    p.on('dialog',d=>d.accept());
    await p.goto(base);
    const choice=p.locator('[data-focus-id="account-personal"]');if(await choice.count())await choice.click();
    if(await p.locator('#reg-name').count()){await p.fill('#reg-name',name);await p.fill('#reg-career','Ingeniería');await p.locator('.hud-btn').click()}
    await p.evaluate(eq=>{
      const a=S.settings.arvis;a.equipados=eq;a.desbloqueados=Object.values(eq);
      S.courses.push({id:'c-calc',name:'Cálculo III',color:'#3b82f6',difficulty:3});
      S.tools.pomodoro.focusMin=25;save();
    },equip);
    await p.evaluate(()=>go('juntos'));
    await waitFor(()=>p.evaluate(()=>SOC.ready&&SOC.friends.length===1));
    return p;
  }

  const pa=await person('tk-A','Ana',{cabeza:'birrete'});
  const pb=await person('tk-B','Beto',{espalda:'capa'});
  ok('ambas personas ven Estudiar juntos con su amigo',(await pa.textContent('#app')).includes('Crear una sala')&&(await pb.textContent('#app')).includes('Crear una sala'));

  // 1. Ana crea la sala e invita a Beto
  await pa.fill('#jun-title','Repaso certamen');await pa.fill('#jun-course','Cálculo III');
  await pa.check('input[name="jun-guest"]');
  await pa.click('[data-focus-id="jun-create"]');
  ok('Ana queda en la sala',await waitFor(()=>pa.evaluate(()=>!!(JUN.room&&JUN.room.title==='Repaso certamen'))));
  const create=bodies.find(x=>x.path.endsWith('/create_pomodoro_room'));
  ok('la sala usa la configuración de pomodoro e invita solo a Beto',!!create&&create.body.focus_min===25&&JSON.stringify(create.body.invitees)===JSON.stringify([B]),JSON.stringify(create&&create.body));

  // 2. Beto recibe la invitación (forzamos la revisión que normalmente ocurre cada 30 s)
  await pb.evaluate(()=>{JUN.lastInvites=0;junTick()});
  ok('Beto ve la invitación flotante de Ana',await waitFor(async()=>(await pb.locator('#jun-invite:not([hidden])').count())>0&&(await pb.textContent('#jun-invite')).includes('Ana')));
  ok('la invitación también aparece en la vista',await waitFor(async()=>(await pb.textContent('#app')).includes('Te invitaron a estudiar')));
  await pb.click('#jun-invite >> text=Unirme');
  ok('Beto entra a la sala',await waitFor(()=>pb.evaluate(()=>!!JUN.room&&tab==='juntos')));

  // 3. Ambos ven dos Arvis, cada uno con sus accesorios
  ok('Ana ve a Beto con su capa',await waitFor(async()=>(await pa.locator(`.jun-arvis[data-member="${B}"] img[src*="capa"]`).count())>0));
  ok('Beto ve a Ana con su birrete',await waitFor(async()=>(await pb.locator(`.jun-arvis[data-member="${A}"] img[src*="birrete"]`).count())>0));
  ok('dos Arvis en cada pantalla',(await pa.locator('.jun-arvis').count())===2&&(await pb.locator('.jun-arvis').count())===2);

  // 4. Ana inicia y Beto ve el mismo reloj
  await pa.click('[data-focus-id="jun-start"]');
  ok('Beto ve el reloj corriendo',await waitFor(()=>pb.evaluate(()=>!!(JUN.room&&JUN.room.running)),6000));
  const ra=await pa.evaluate(()=>junRemaining(JUN.room)),rb=await pb.evaluate(()=>junRemaining(JUN.room));
  ok('ambos relojes coinciden (menos de 2 s)',Math.abs(ra-rb)<2000,`${ra} vs ${rb}`);
  ok('Arvis estudiando durante el foco',(await pb.locator('.jun-arvis .arvis-e-estudiando').count())===2);
  ok('Beto ve quién inició',await waitFor(async()=>(await pb.textContent('.jun-last')).includes('Ana inició el reloj')));

  // 5. Beto pausa y Ana lo ve
  await pb.click('[data-focus-id="jun-pause"]');
  ok('Ana ve la pausa',await waitFor(()=>pa.evaluate(()=>JUN.room&&!JUN.room.running),6000));
  ok('Ana ve que Beto pausó',await waitFor(async()=>(await pa.textContent('.jun-last')).includes('Beto pausó')));

  // 6. El pomodoro individual queda bloqueado mientras Ana está en la sala
  await pa.evaluate(()=>go('herramientas'));
  ok('pomodoro individual bloqueado dentro de la sala',(await pa.locator('.jun-solo-lock').count())===1&&await pa.locator('[data-focus-id="pom-start"]').isDisabled());
  await pa.evaluate(()=>{pomStart(true)});
  ok('pomStart no arranca el reloj individual',!(await pa.evaluate(()=>pomCfg().running)));
  await pa.evaluate(()=>go('juntos'));

  // 7. Fin del foco: ambos llaman a room_advance, pero avanza una sola vez y cuenta para los dos
  await pb.click('[data-focus-id="jun-start"]');
  await waitFor(()=>pa.evaluate(()=>!!(JUN.room&&JUN.room.running)),6000);
  const before=await Promise.all([pa,pb].map(p=>p.evaluate(()=>pomCfg().completed||0)));
  const room=DB.rooms.find(r=>r.status==='open');room.ends_at=Date.now()+1500;
  await Promise.all([pa,pb].map(p=>p.evaluate(()=>{JUN.lastSync=0;junTick()})));
  ok('la fase avanza a descanso en ambas pantallas',await waitFor(async()=>(await pa.evaluate(()=>JUN.room.phase))==='short'&&(await pb.evaluate(()=>JUN.room.phase))==='short',9000));
  ok('el servidor avanzó una sola vez',DB.advances===1,String(DB.advances));
  const after=await Promise.all([pa,pb].map(p=>p.evaluate(()=>pomCfg().completed||0)));
  ok('el foco cuenta para los logros de cada uno',after[0]===before[0]+1&&after[1]===before[1]+1,JSON.stringify([before,after]));
  ok('los minutos se registran en el ramo con el mismo nombre',await pa.evaluate(()=>S.sessions.some(s=>s.courseId==='c-calc'&&s.minutes===25)));
  ok('Arvis celebran juntos',(await pa.textContent('#app')).includes('¡Ciclo terminado juntos!'));
  await sleep(300);
  ok('el foco no se cuenta dos veces',(await pa.evaluate(()=>pomCfg().completed||0))===after[0]);

  // 8. Pantalla completa
  await pa.click('[data-focus-id="jun-full"]');
  ok('pantalla completa con los dos Arvis',await waitFor(async()=>(await pa.locator('.focus-overlay .jun-arvis').count())===2));
  await pa.keyboard.press('Escape');

  // 9. Beto sale y su Arvis desaparece para Ana
  await pb.click('text=Salir de la sala');
  ok('Beto vuelve a la vista para crear salas',await waitFor(async()=>(await pb.textContent('#app')).includes('Crear una sala')));
  ok('el Arvis de Beto desaparece para Ana',await waitFor(async()=>(await pa.locator(`.jun-arvis[data-member="${B}"]`).count())===0,8000));
  ok('Herramientas se desbloquea para Beto',await pb.evaluate(()=>{go('herramientas');return !document.querySelector('.jun-solo-lock')}));

  // 10. Privacidad: nada de bienestar ni del ánimo de Arvis viaja al servidor
  const banned=/energy|energia|mood|animo|ánimo|sleep|sueno|diary|diario|checkin|wellbeing|bienestar|notas|grades|calific|estado/i;
  const offenders=[];
  const walk=(o,pth)=>{if(o&&typeof o==='object')for(const k of Object.keys(o)){if(banned.test(k))offenders.push(pth+'.'+k);walk(o[k],pth+'.'+k)}};
  bodies.forEach(x=>walk(x.body,x.path));
  ok('ningún cuerpo de petición contiene datos de bienestar ni el ánimo de Arvis',offenders.length===0,offenders.slice(0,5).join(' '));
  const syncs=bodies.filter(x=>x.path.endsWith('/room_sync'));
  ok('room_sync solo envía la sala y los accesorios',syncs.length>0&&syncs.every(x=>Object.keys(x.body).sort().join()==='arvis,room_id'&&Object.keys(x.body.arvis).every(k=>['cabeza','cara','espalda','mano'].includes(k))));

  /* ---------- Modo demo: sin red ---------- */
  const ctx=await b.newContext({serviceWorkers:'block'});contexts.push(ctx);
  await ctx.addInitScript(()=>{try{localStorage.setItem('entrenador-academico-tour-seen-v1','1')}catch(e){}});
  await ctx.route('**/js/config.js',r=>r.fulfill({contentType:'text/javascript',body:"const SUPABASE_URL='';const SUPABASE_ANON_KEY='';"}));
  const pd=await ctx.newPage(),local=new URL(base).origin,external=[];
  pd.on('pageerror',e=>errs.push('demo pageerror: '+e.message));
  pd.on('request',r=>{try{const u=new URL(r.url());if(/^https?:$/.test(u.protocol)&&u.origin!==local)external.push(r.url())}catch(e){}});
  await pd.goto(base);
  const ch=pd.locator('[data-focus-id="account-personal"]');if(await ch.count())await ch.click();
  if(await pd.locator('#reg-name').count()){await pd.fill('#reg-name','Demo');await pd.fill('#reg-career','X');await pd.locator('.hud-btn').click()}
  await pd.evaluate(()=>go('juntos'));
  ok('sin sesión explica que hay que entrar a Amigos',(await pd.textContent('#app')).includes('Ir a Amigos'));
  await pd.evaluate(()=>go('amigos'));await pd.click('text=Probar con datos de ejemplo');
  await pd.fill('#soc-email','a@b.cl');await pd.fill('#soc-pass','12345678');await pd.locator('form.soc-flow button[type=submit]').click();
  await pd.waitForSelector('#soc-name');await pd.fill('#soc-name','Demo');await pd.click('text=Crear mi perfil');
  await waitFor(()=>pd.evaluate(()=>SOC.ready));
  await pd.evaluate(()=>{go('juntos');JUN.lastInvites=0;junTick()});
  ok('demo: llega la invitación de Camila',await waitFor(async()=>(await pd.textContent('#app')).includes('Camila')));
  await pd.click('#app >> text=Unirme');
  ok('demo: sala de Camila con dos Arvis',await waitFor(async()=>(await pd.locator('.jun-arvis').count())===2));
  await pd.click('text=Salir de la sala');
  await waitFor(async()=>(await pd.locator('input[name="jun-guest"]').count())>0);
  await pd.check('input[name="jun-guest"] >> nth=0');
  await pd.click('[data-focus-id="jun-create"]');
  ok('demo: un amigo de ejemplo se une solo',await waitFor(()=>pd.evaluate(()=>JUN.members.filter(m=>m.status==='joined').length===2),8000));
  ok('demo: ninguna petición de red',external.length===0,external.slice(0,3).join(' '));

  ok('sin errores de JavaScript',errs.length===0,errs.slice(0,3).join(' | '));
  for(const c of contexts)await c.close();
  await b.close();
  console.log(res.join('\n'));
  if(res.some(r=>r.startsWith('FALLA')))process.exitCode=1;
})().catch(e=>{console.error('ERROR DEL TEST:',e);process.exit(1)});
