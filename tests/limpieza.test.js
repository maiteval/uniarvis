// Saludo sin nombres genéricos, avisos agrupados en Hoy y avisos flotantes que no tapan botones.
// Uso: node tests/limpieza.test.js <url-o-ruta-al-html>
const {chromium}=require('playwright');
const path=require('path');
(async()=>{
  const file=process.argv[2]||path.join(__dirname,'..','index.html');
  const url=/^https?:\/\//.test(file)?file:'file://'+path.resolve(file);
  const b=await chromium.launch();
  const p=await b.newPage({viewport:{width:1100,height:900}});
  const res=[],errs=[];
  const ok=(name,cond,extra='')=>res.push((cond?'OK   ':'FALLA')+' '+name+(extra?'  → '+extra:''));
  p.on('pageerror',e=>errs.push('pageerror: '+e.message));
  p.on('console',m=>{if(m.type()==='error')errs.push('console: '+m.text())});
  p.on('dialog',d=>d.accept());
  await p.addInitScript(()=>{try{localStorage.setItem('entrenador-academico-tour-seen-v1','1')}catch(e){}});
  await p.goto(url);

  // Registro
  const choice=p.locator('[data-focus-id="account-personal"]');if(await choice.count())await choice.click();
  if(await p.locator('#reg-name').count()){
    await p.fill('#reg-name','Ana María');await p.fill('#reg-career','Medicina');
    await p.locator('.hud-btn').click();
  }

  // Saludo
  let h=await p.textContent('.home-head h2');
  ok('saluda con el primer nombre',h.trim()==='Hola, Ana',h);
  h=await p.evaluate(()=>{S.profile.name='';S.profile.nickname='';save();go('inicio');return document.querySelector('.home-head h2').textContent});
  ok('sin nombre dice solo "Hola"',h.trim()==='Hola',h);
  h=await p.evaluate(()=>{S.profile.name='Estudiante UdeC';save();go('inicio');return document.querySelector('.home-head h2').textContent});
  ok('no saluda con el nombre genérico "Estudiante"',h.trim()==='Hola',h);
  const inst=await p.evaluate(()=>{S.profile.name=institutionDemoName('juan.perez@udec.cl');return displayName()});
  ok('en modo institucional el nombre sale del correo',inst==='Juan',inst);
  await p.evaluate(()=>{S.profile.name='Ana María';save()});

  // Avisos agrupados
  const g=await p.evaluate(()=>{
    const one=hoyAvisosHtml(['<div class="banner">A</div>','','  ']);
    const three=hoyAvisosHtml(['<div class="banner">A</div>','<div class="banner">B</div>','<div class="banner">C</div>']);
    return {one,three};
  });
  ok('con un solo aviso no hay grupo',!g.one.includes('hoy-avisos')&&g.one.includes('>A<'),g.one);
  ok('con tres avisos quedan en un bloque con el título del primero',g.three.includes('id="hoy-avisos"')&&g.three.includes('3 avisos')&&g.three.includes('>C<'),g.three.replace(/\s+/g,' ').slice(0,200));
  const tit=await p.evaluate(()=>hoyAvisoTitulo('<div class="banner"><b>Llevas 7 días seguidos estudiando</b> El descanso…</div>'));
  ok('el resumen muestra el título del aviso más importante',tit==='Llevas 7 días seguidos estudiando',tit);

  await p.evaluate(()=>loadDemo());
  await p.waitForFunction(()=>S.courses.length>0);
  await p.setViewportSize({width:390,height:800});
  await p.evaluate(()=>{S.lastBackup=addDays(today(),-20);S.backupSnooze=null;save();go('hoy');window.scrollTo(0,0)});
  const hoy=await p.evaluate(()=>{
    const d=document.querySelector('#hoy-avisos'),plan=document.querySelector('#plan-hoy-title');
    return {grupo:!!d,abierto:d?d.open:null,resumen:d?d.querySelector('summary').textContent:'',planTop:plan?Math.round(plan.getBoundingClientRect().top):-1,alto:innerHeight};
  });
  ok('en Hoy los avisos extra quedan agrupados y cerrados',hoy.grupo&&hoy.abierto===false&&/\d+ avisos/.test(hoy.resumen),JSON.stringify(hoy));
  ok('en móvil el plan del día se ve sin bajar',hoy.planTop>0&&hoy.planTop<hoy.alto-80,JSON.stringify(hoy));
  await p.click('#hoy-avisos summary');
  const abierto=await p.evaluate(()=>{go('hoy');return document.querySelector('#hoy-avisos').open});
  ok('el grupo sigue abierto tras volver a dibujar la pantalla',abierto===true);

  // Aviso flotante
  await p.setViewportSize({width:1100,height:900});
  await p.evaluate(()=>{go('inicio');toast('Un aviso largo de prueba que antes tapaba la tarjeta de Ajustes del inicio.')});
  const pe=await p.evaluate(()=>getComputedStyle(document.querySelector('#toast')).pointerEvents);
  ok('el aviso flotante no bloquea clics',pe==='none',pe);
  await p.locator('.home-card').filter({hasText:'Ajustes'}).click({timeout:3000});
  ok('se puede tocar Ajustes con un aviso en pantalla',/#\/ajustes/.test(p.url()),p.url());
  await p.evaluate(()=>undoable('Cambio de prueba',()=>{S.profile.nickname='Anita'}));
  const undo=await p.evaluate(()=>getComputedStyle(document.querySelector('#toast .toast-undo')).pointerEvents);
  ok('el botón Deshacer sí se puede tocar',undo==='auto',undo);
  await p.click('#toast .toast-undo');
  ok('Deshacer funciona',await p.evaluate(()=>S.profile.nickname!=='Anita'));

  ok('sin errores de JavaScript',errs.length===0,errs.join(' || '));
  console.log(res.join('\n'));
  process.exitCode=res.some(x=>x.startsWith('FALLA'))?1:0;
  await b.close();
})().catch(e=>{console.error('ERROR DEL TEST',e);process.exit(1)});
