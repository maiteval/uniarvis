// Arvis animado: movimiento de la figura, reacción al tocarlo, versión quieta y Arvis en el pomodoro.
const {chromium}=require('playwright');
const path=require('path');
(async()=>{
  const file=process.argv[2]||path.join(__dirname,'..','index.html');
  const b=await chromium.launch();
  const p=await b.newPage({viewport:{width:1100,height:900}});
  const res=[],errs=[];
  const ok=(name,cond,extra='')=>res.push((cond?'OK   ':'FALLA')+' '+name+(extra?'  → '+extra:''));
  p.on('pageerror',e=>errs.push('pageerror: '+e.message));
  p.on('console',m=>{if(m.type()==='error')errs.push('console: '+m.text())});
  await p.addInitScript(()=>{try{localStorage.setItem('entrenador-academico-tour-seen-v1','1')}catch(e){}});
  await p.goto('file://'+path.resolve(file));
  const choice=p.locator('[data-focus-id="account-personal"]');if(await choice.count())await choice.click();
  if(await p.locator('#reg-name').count()){
    await p.fill('#reg-name','Prueba');await p.fill('#reg-career','Carrera');
    await p.locator('.hud-btn').click();
  }
  await p.evaluate(()=>{
    S=fresh();S.profile={name:'Prueba',career:'Carrera'};S.account.type='personal';
    S.courses=[{id:'c1',name:'Cálculo',difficulty:3,color:'#3b6df0',grades:[],share:false,passGrade:4,roundFinal:true}];
    S.lastPlan=today();save();go('inicio');
  });

  const clases=await p.evaluate(()=>['energia','normal','celebrando','estudiando','preocupado','cansado','descansando'].map(e=>{
    const d=document.createElement('div');d.innerHTML=arvisFigura(e,96);
    const f=d.querySelector('.arvis-figura');return f.classList.contains('arvis-e-'+e);
  }));
  ok('cada figura lleva la clase de su estado (arvis-e-*)',clases.every(Boolean),JSON.stringify(clases));

  const anim=await p.evaluate(()=>{
    const d=document.createElement('div');d.innerHTML=arvisFigura('celebrando',96);document.body.appendChild(d);
    const n=getComputedStyle(d.querySelector('.arvis-figura')).animationName;d.remove();return n;
  });
  ok('la figura celebrando salta (animación en el contenedor)',anim==='arvisSalto',anim);

  const quieto=await p.evaluate(()=>{
    const d=document.createElement('div');
    d.innerHTML=arvisFigura('normal',96,'',{cabeza:'',cara:'',espalda:'',mano:'taza-cafe'});
    const con=d.querySelector('img.arvis-base').getAttribute('src');
    d.innerHTML=arvisFigura('normal',96,'',{cabeza:'gorro-lana',cara:'',espalda:'',mano:''});
    const sin=d.querySelector('img.arvis-base').getAttribute('src');
    return {con,sin};
  });
  ok('con algo en la mano usa arvis-normal-quieto.svg (no saluda)',quieto.con==='icons/arvis/arvis-normal-quieto.svg'&&
    quieto.sin==='icons/arvis/arvis-normal.svg',JSON.stringify(quieto));

  await p.evaluate(()=>go('herramientas'));
  const pom=await p.evaluate(()=>{
    const c=document.querySelector('#arvis-estudiando'),i=c&&c.querySelector('img.arvis-base');
    return {hay:!!c,src:i&&i.getAttribute('src'),texto:c&&c.textContent.trim(),corriendo:pomCfg().running};
  });
  ok('el pomodoro sin iniciar ya muestra a Arvis estudiando',pom.hay&&!pom.corriendo&&
    pom.src==='icons/arvis/arvis-estudiando.svg'&&/Cuando quieras/.test(pom.texto||''),JSON.stringify(pom));

  const tick=await p.evaluate(async()=>{
    pomStart(true);
    const antes=document.querySelector('#arvis-estudiando img.arvis-base');
    pomodoroTick();pomodoroTick();
    const despues=document.querySelector('#arvis-estudiando img.arvis-base');
    const foco=document.querySelector('#arvis-foco img.arvis-base');
    const r={misma:!!antes&&antes===despues,foco:foco&&foco.getAttribute('src')};
    pomReset();if(typeof focusClose==='function')focusClose();
    return r;
  });
  ok('el reloj del pomodoro no vuelve a dibujar a Arvis cada segundo',tick.misma,JSON.stringify(tick));
  ok('la vista de foco del pomodoro muestra a Arvis estudiando',tick.foco==null||tick.foco==='icons/arvis/arvis-estudiando.svg',
    JSON.stringify(tick.foco));

  await p.evaluate(()=>go('inicio'));
  await p.locator('#arvis-inicio .arvis-tocable').click();
  const poke=await p.evaluate(()=>({poke:!!document.querySelector('#arvis-inicio .arvis-figura.arvis-poke'),tab}));
  await p.waitForTimeout(450);
  const llego=await p.evaluate(()=>tab==='arvis');
  ok('al tocar a Arvis reacciona y luego abre la personalización',poke.poke&&poke.tab!=='arvis'&&llego,JSON.stringify({poke,llego}));

  await p.emulateMedia({reducedMotion:'reduce'});
  await p.evaluate(()=>go('inicio'));
  const reducido=await p.evaluate(()=>getComputedStyle(document.querySelector('#arvis-inicio .arvis-figura')).animationName);
  await p.locator('#arvis-inicio .arvis-tocable').click();
  const inmediato=await p.evaluate(()=>tab==='arvis');
  ok('con movimiento reducido no hay animación y abre de inmediato',reducido==='none'&&inmediato,JSON.stringify({reducido,inmediato}));

  ok('sin errores de JavaScript',errs.length===0,errs.join(' || '));
  console.log(res.join('\n'));
  process.exitCode=res.some(x=>x.startsWith('FALLA'))?1:0;
  await b.close();
})().catch(e=>{console.error('ERROR DEL TEST',e);process.exit(1)});
