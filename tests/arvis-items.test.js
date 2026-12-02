// Accesorios de Arvis: estilo plano (sin contornos), bien ubicados y con capas correctas en todos los estados.
// Guarda una grilla de revisión visual en tests/out/arvis-items/grilla.png.
const {chromium}=require('playwright');
const path=require('path'),fs=require('fs');
(async()=>{
  const file=process.argv[2]||path.join(__dirname,'..','index.html');
  const out=process.argv[3]||path.join(__dirname,'out','arvis-items');
  fs.mkdirSync(out,{recursive:true});
  const itemsDir=path.join(__dirname,'..','icons','arvis','items');
  const b=await chromium.launch();
  const p=await b.newPage({viewport:{width:1500,height:900},reducedMotion:'reduce'});
  const res=[],errs=[];
  const ok=(name,cond,extra='')=>res.push((cond?'OK   ':'FALLA')+' '+name+(extra?'  → '+extra:''));
  p.on('pageerror',e=>errs.push('pageerror: '+e.message));
  p.on('console',m=>{if(m.type()==='error')errs.push('console: '+m.text())});
  p.on('requestfailed',r=>errs.push('no cargó: '+r.url()));
  try{
    await p.addInitScript(()=>{try{localStorage.setItem('entrenador-academico-tour-seen-v1','1')}catch(e){}});
    await p.goto('file://'+path.resolve(file));
    const items=await p.evaluate(()=>Object.entries(ARVIS_ITEMS).map(([id,it])=>({id,espacio:it.espacio,src:it.src,srcFront:it.srcFront||''})));
    const files=items.flatMap(it=>[it.src,it.srcFront].filter(Boolean));
    ok('todos los archivos de accesorios existen',files.every(f=>fs.existsSync(path.join(__dirname,'..',f))),files.filter(f=>!fs.existsSync(path.join(__dirname,'..',f))).join(', '));
    const svgs=fs.readdirSync(itemsDir).filter(f=>f.endsWith('.svg')).map(f=>[f,fs.readFileSync(path.join(itemsDir,f),'utf8')]);
    ok('los accesorios no usan contorno negro de borde (estilo plano como Arvis)',svgs.every(([,t])=>!/<g[^>]*stroke="#152234"/.test(t)),svgs.filter(([,t])=>/<g[^>]*stroke="#152234"/.test(t)).map(x=>x[0]).join(', '));
    ok('los accesorios se dibujan ya en su lugar (sin rotate)',svgs.every(([,t])=>!/rotate\(/.test(t)));
    ok('todos usan el mismo lienzo que Arvis (0 0 200 240)',svgs.every(([,t])=>/viewBox="0 0 200 240"/.test(t)));

    const capas=await p.evaluate(()=>{
      const div=document.createElement('div');document.body.appendChild(div);
      const z=el=>Number(getComputedStyle(el).zIndex)||0;
      div.innerHTML=arvisFigura('normal',120,'',{espalda:'mochila',cara:'lentes-sol',cabeza:'gorro-lana',mano:'taza-cafe'});
      const f=div.querySelector('.arvis-figura'),q=s=>f.querySelector(s);
      const r={
        back:q('.arvis-back')&&z(q('.arvis-back'))<z(q('.arvis-base')),
        front:q('.arvis-front')&&z(q('.arvis-front'))>z(q('.arvis-base')),
        orden:z(q('.arvis-cara'))<z(q('.arvis-cabeza'))&&z(q('.arvis-cabeza'))<z(q('.arvis-mano')),
        quieto:q('.arvis-base').getAttribute('src').includes('normal-quieto')
      };
      div.innerHTML=arvisFigura('estudiando',120,'',{cara:'lentes-sol',mano:'taza-cafe',cabeza:'birrete'});
      r.estudio=!div.querySelector('.arvis-cara')&&!div.querySelector('.arvis-mano')&&!!div.querySelector('.arvis-cabeza');
      div.innerHTML=arvisFigura('celebrando',120,'',{mano:'lapiz-gigante',espalda:'capa'});
      r.celebra=!div.querySelector('.arvis-mano')&&!!div.querySelector('.arvis-back')&&!div.querySelector('.arvis-front');
      div.innerHTML=arvisFigura('normal',120,'',{cabeza:'lentes-sol'});
      r.slotMalo=!div.querySelector('.arvis-item');
      div.remove();return r;
    });
    ok('la mochila va detrás del cuerpo y sus tirantes delante',capas.back&&capas.front);
    ok('orden de capas: cara < cabeza < mano',capas.orden);
    ok('con algo en la mano Arvis no saluda',capas.quieto);
    ok('estudiando oculta cara y mano, pero no la cabeza',capas.estudio);
    ok('celebrando oculta la mano; la capa no tiene parte delantera',capas.celebra);
    ok('un accesorio en un espacio equivocado no se dibuja',capas.slotMalo);

    // Grilla de revisión
    await p.evaluate(()=>{
      const estados=['normal','energia','cansado','preocupado','descansando','estudiando','celebrando'];
      const ids=[null,...Object.keys(ARVIS_ITEMS)];
      let h='<style>.ai-g{display:grid;grid-template-columns:110px repeat(7,1fr);gap:4px;padding:10px;font:12px system-ui;background:#f4f7fb}.ai-g>div{display:flex;align-items:center;justify-content:center;background:#fff;border-radius:8px;min-height:116px}.ai-g .arvis-figura{animation:none!important}</style><div class="ai-g" id="ai-grilla"><div></div>'+estados.map(e=>`<div><b>${e}</b></div>`).join('');
      ids.forEach(id=>{h+=`<div><b>${id||'(sin nada)'}</b></div>`;estados.forEach(e=>{h+=`<div>${arvisFigura(e,92,'',id?{[ARVIS_ITEMS[id].espacio]:id}:{})}</div>`})});
      document.body.innerHTML=h+'</div>';
    });
    await p.waitForFunction(()=>[...document.images].every(i=>i.complete));
    ok('todas las imágenes de la grilla cargan',await p.evaluate(()=>[...document.images].every(i=>i.complete&&i.naturalWidth>0)));
    await p.locator('#ai-grilla').screenshot({path:path.join(out,'grilla.png')});
    ok('guarda la grilla de revisión',fs.existsSync(path.join(out,'grilla.png')));
  }catch(e){res.push('ERROR DEL TEST '+e.message.split('\n')[0])}
  ok('sin errores de consola',errs.length===0,errs.join(' | '));
  console.log(res.join('\n'));
  await b.close();
  process.exit(res.some(r=>!r.startsWith('OK'))?1:0);
})();
