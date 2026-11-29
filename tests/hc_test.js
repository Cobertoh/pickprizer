const {chromium}=require('playwright');const {makeWorld}=require('./simleague.js');const W=makeWorld(4,0,Date.now());
(async()=>{const b=await chromium.launch();const pg=await b.newPage({viewport:{width:430,height:900}});const errs=[];pg.on('pageerror',e=>errs.push(e.message));
 await pg.route('**/p?u=*',r=>{const t=new URL(r.request().url()).searchParams.get('u');if(t.includes('news.google'))return r.fulfill({body:'<rss/>'});const m=W.mock(t);r.fulfill({status:m.__status||200,body:JSON.stringify(m),contentType:'application/json'})});
 await pg.goto('http://127.0.0.1:47821/');await pg.evaluate(()=>{localStorage.clear();localStorage.setItem('pp_sport','nba');localStorage.setItem('pp_nodirect','1')});await pg.reload();
 await pg.waitForFunction(()=>/NBA ·/.test(document.querySelector('#status').textContent),null,{timeout:300000});
 const st=await pg.evaluate(()=>({n:ALL.length,scen:ALL.filter(p=>p.scen).length,hc:ALL.filter(p=>p.hc).length,
   sigs:Object.entries(ALL.flatMap(p=>(p.hc?.sigs||[]).map(s=>s.k)).reduce((a,k)=>(a[k]=(a[k]||0)+1,a),{})),
   verdicts:ALL.filter(p=>p.best).map(hcVerdict).reduce((a,k)=>(a[k]=(a[k]||0)+1,a),{}),
   playByType:ALL.filter(p=>p.best&&hcVerdict(p)==='Play').reduce((a,p)=>(a[p.type]=(a[p.type]||0)+1,a),{})}));
 console.log(JSON.stringify(st));
 await pg.evaluate(()=>{store.set('bshow','hc');goTab('board');render()});await pg.waitForTimeout(400);
 console.log('hc board count',await pg.evaluate(()=>document.querySelectorAll('#out .pick').length));
 await pg.evaluate(()=>{const p=ALL.find(p=>p.scen&&p.hc&&p.best);openPick(p)});await pg.waitForTimeout(400);
 console.log((await pg.evaluate(()=>document.querySelector('#modal').innerText)).slice(0,2200));
 await pg.screenshot({path:'/tmp/shot_hc.png',fullPage:true});
 console.log('errors',errs.length?errs:'none');await b.close()})();
