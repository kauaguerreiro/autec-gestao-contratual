/* Autec — Caça-prejuízo: compara as notas fiscais (XML) e os valores pagos com o que o contrato manda pagar.
   Só olha contratos a pagar. Aponta POSSÍVEIS perdas; quem decide é a pessoa.
   Notas: DATA.vendors[espaço][cnpj].notas (o arquivo XML não é guardado, só estes campos).
   Decisões: f.caca[mês] no contrato e sh.caca[linha|mês] na planilha = {s, v, at}. */

const CP_TIPO={acima:'Acima do contrato',reaj:'Reajuste fora do combinado',dupla:'Cobrança repetida',vencido:'Contrato já terminado'};
const CP_ST={open:'Para conferir',cob:'Cobrados',rec:'Recuperados',ok:'Está certo'};
const CP_CLIENTE=/contratante|tomador|cliente|comprador|locat[aá]ri/i;
const CP_MAX_NOTAS=5000;
let CP={list:[]};

// ── leitura do XML ──
const cpEl=(n,tag)=>n?[...n.getElementsByTagNameNS('*',tag)][0]||null:null;
/** Texto do primeiro caminho encontrado: 'emit/CNPJ' procura CNPJ dentro de emit. */
function cpTxt(n,...paths){ for(const p of paths){ let e=n; for(const t of p.split('/')) e=cpEl(e,t); const v=e?.textContent.trim(); if(v) return v; } return ''; }
const cpNum=s=>{ s=String(s||'').trim(); if(/,\d{1,2}$/.test(s)) s=s.replace(/\./g,'').replace(',','.'); const n=Number(s); return Number.isFinite(n)?n:0; };
function cpDay(s){ s=String(s||'').trim(); let m=s.match(/^(\d{4})-(\d{2})-(\d{2})/); if(m) return m[0]; m=s.match(/^(\d{2})\/(\d{2})\/(\d{4})/); if(m) return `${m[3]}-${m[2]}-${m[1]}`; m=s.match(/^(\d{4})(\d{2})(\d{2})/); return m?`${m[1]}-${m[2]}-${m[3]}`:''; }
/** Lê NF-e, NFS-e nacional, NFS-e das prefeituras (ABRASF) e NFS-e de São Paulo. */
function cpParse(text){
  const doc=new DOMParser().parseFromString(text,'text/xml'), all=t=>[...doc.getElementsByTagNameNS('*',t)];
  if(all('parsererror').length) return {notas:[],canc:0};
  const notas=[]; let canc=0;
  const add=(id,n,cnpj,name,dt,comp,v)=>{ cnpj=cnpjKey(cnpj); dt=cpDay(dt); comp=cpDay(comp).slice(0,7); n=String(n||'').replace(/^0+(?=.)/,'').slice(0,40);
    if(cnpj.length<11||!dt||!(v>0)) return; notas.push({id:String(id||`${cnpj}-${n}-${dt}`).replace(/[^\w.-]/g,'').slice(0,80),n,cnpj,name:String(name||'').slice(0,200),dt,comp,v:Math.round(v*100)/100}); };
  all('infNFe').forEach(x=>{ // produtos
    const st=cpTxt(doc,'protNFe/cStat'); if(st&&st!=='100'&&st!=='150'){ canc++; return; }
    add((x.getAttribute('Id')||'').replace(/^NFe/,''),cpTxt(x,'ide/nNF'),cpTxt(x,'emit/CNPJ','emit/CPF'),cpTxt(x,'emit/xNome'),cpTxt(x,'ide/dhEmi','ide/dEmi'),'',cpNum(cpTxt(x,'ICMSTot/vNF'))); });
  all('infNFSe').forEach(x=>add((x.getAttribute('Id')||'').replace(/^NFS/,''),cpTxt(x,'nNFSe'),cpTxt(x,'emit/CNPJ','emit/CPF','prest/CNPJ','prest/CPF'),cpTxt(x,'emit/xNome','prest/xNome'),cpTxt(x,'dhEmi','dhProc'),cpTxt(x,'dCompet'),cpNum(cpTxt(x,'vServPrest/vServ','vLiq'))));
  all('InfNfse').forEach(x=>{ // prefeituras
    let p=x.parentNode; while(p&&!/^CompNfse$/i.test(p.localName||'')) p=p.parentNode;
    if(p&&(cpEl(p,'NfseCancelamento')||cpEl(p,'InfConfirmacaoCancelamento'))){ canc++; return; }
    const c=cpTxt(x,'PrestadorServico/Cnpj','Prestador/Cnpj','PrestadorServico/Cpf','Prestador/Cpf'), n=cpTxt(x,'Numero');
    add(`${cnpjKey(c)}-${n}-${cpTxt(x,'CodigoVerificacao')}`,n,c,cpTxt(x,'PrestadorServico/RazaoSocial','Prestador/RazaoSocial'),cpTxt(x,'DataEmissao'),cpTxt(x,'Competencia'),cpNum(cpTxt(x,'ValorServicos','ValorLiquidoNfse'))); });
  all('NFe').filter(x=>cpEl(x,'ChaveNFe')).forEach(x=>{ // São Paulo
    if(/^C/i.test(cpTxt(x,'StatusNFe'))){ canc++; return; }
    const c=cpTxt(x,'CPFCNPJPrestador/CNPJ','CPFCNPJPrestador/CPF'), n=cpTxt(x,'ChaveNFe/NumeroNFe');
    add(`${cnpjKey(c)}-${n}-${cpTxt(x,'ChaveNFe/CodigoVerificacao')}`,n,c,cpTxt(x,'RazaoSocialPrestador'),cpTxt(x,'DataEmissaoNFe'),cpTxt(x,'DataFatoGeradorNFe'),cpNum(cpTxt(x,'ValorServicos'))); });
  return {notas,canc};
}
async function cpRead(file){
  const buf=await file.arrayBuffer(), head=new TextDecoder('latin1').decode(buf.slice(0,200));
  let enc=(head.match(/encoding=["']([\w-]+)["']/i)||[])[1]||'utf-8';
  try{ return new TextDecoder(enc).decode(buf); }catch(e){ return new TextDecoder().decode(buf); }
}

// ── notas guardadas ──
function cpNotas(){ const out=[]; Object.entries(DATA.vendors||{}).forEach(([top,V])=>Object.entries(V||{}).forEach(([cnpj,v])=>(v?.notas||[]).forEach(o=>out.push({...o,cnpj,name:v.name||'',top,o})))); return out; }
function cpPut(top,nota){
  const V=DATA.vendors[top]=DATA.vendors[top]||{}, v=V[nota.cnpj]=V[nota.cnpj]||{docs:[]};
  v.docs=v.docs||[]; if(!v.name&&nota.name) v.name=nota.name; v.notas=v.notas||[]; if(v.notas.length>=CP_MAX_NOTAS) return false;
  const {id,n,dt,comp,v:val}=nota; v.notas.push({id,n,dt,...(comp?{comp}:{}),v:val}); return true;
}
function cpDrop(ids){
  Object.entries(DATA.vendors||{}).forEach(([top,V])=>{ if(!canEditFolder(top)) return; Object.entries(V).forEach(([c,v])=>{ if(!v?.notas) return; v.notas=v.notas.filter(n=>!ids.has(n.id)); if(!v.notas.length) delete v.notas; if(!v.notas&&!(v.docs||[]).length&&c[0]!=='_') delete V[c]; }); if(!Object.keys(V).length) delete DATA.vendors[top]; });
  saveData();
}

// ── a que contrato a nota pertence ──
const cpSame=(a,b)=>a===b||(a.length===14&&b.length===14&&a.slice(0,8)===b.slice(0,8)); // matriz e filiais
const cpRef=x=>x.f?'f:'+x.f.id:`s:${x.sh.id}:${shRowKey(x.sh,x.row,x.i)}`;
const cpNextM=(k,n=1)=>{ const [y,m]=k.split('-').map(Number), t=y*12+m-1+n; return `${Math.floor(t/12)}-${pad2(t%12+1)}`; };
const cpMes=k=>`${pad2(+k.slice(5,7))}/${k.slice(0,4)}`;
/** Contratos a pagar, com fornecedor, término e valor esperado por mês. */
function cpContracts(){
  return finItems().filter(x=>x.side==='out').map(x=>{
    const g=gestaoRef(x.f?{file:x.f.id}:{sheet:x.sh.id,row:x.i})||{}; let sup=[], own=[];
    if(x.f){ const L=(x.f.cnpj||[]).map((c,i)=>({k:cnpjKey(c),cli:x.f.partyRoles?.[i]?CP_CLIENTE.test(x.f.partyRoles[i]):i===0})).filter(c=>c.k.length>=11);
      sup=L.filter(c=>!c.cli).map(c=>c.k); own=L.filter(c=>c.cli).map(c=>c.k); if(!sup.length&&L.length===1&&!x.f.partyRoles?.length){ sup=own; own=[]; } }
    else if(x.cnpj.length>=11) sup=[x.cnpj];
    let end=x.end; if(x.f){ const d=chainOf(x.f).find(q=>q.contractType==='Distrato'); if(d&&finIso(d.startDate)&&(!end||d.startDate<end)) end=d.startDate; }
    const mon=x.ev.filter(e=>!e.once).sort((a,b)=>a.key.localeCompare(b.key)); let since=x.start, last=null;
    const steps=mon.map((e,i)=>{ if(i&&Math.abs(e.prev-last)>0.009) since=e.due; last=e.prev; return {k:e.key,v:e.prev,since}; });
    return {x,ref:cpRef(x),sup,own,end,g,steps,once:x.ev.filter(e=>e.once).map(e=>e.prev)};
  });
}
function cpExpect(c,k){
  if(!c.steps.length||(c.x.start&&k<c.x.start.slice(0,7))) return null;
  return c.steps.find(s=>s.k===k)||(k<c.steps[0].k?c.steps[0]:c.steps.filter(s=>s.k<k).pop());
}
/** Contrato da nota: o escolhido pela pessoa ou o único que combina. */
function cpMatch(n,C){
  if(n.c){ const m=C.find(c=>c.ref===n.c); if(m) return {m}; }
  let L=C.filter(c=>c.sup.some(s=>cpSame(s,n.cnpj)));
  if(!L.length&&n.name){ const nm=shCleanName(n.name); if(nm) L=C.filter(c=>!c.sup.length&&c.x.party&&shCleanName(c.x.party)===nm); }
  if(L.length<2) return {m:L[0]||null};
  const k=n.comp||n.dt.slice(0,7), live=L.filter(c=>(!c.x.start||c.x.start.slice(0,7)<=k)&&(!c.end||c.end.slice(0,7)>=k)); if(live.length===1) return {m:live[0]};
  const eq=(live.length?live:L).filter(c=>{ const e=cpExpect(c,k); return (e&&Math.abs(e.v-n.v)<=e.v*.005)||c.once.some(v=>Math.abs(v-n.v)<=v*.005); });
  return eq.length===1?{m:eq[0]}:{m:null,many:L};
}

// ── as regras ──
/** Compara o mês. Devolve {t,v,why,est}, null se está certo ou {skip} se não dá para comparar. */
function cpCheck(c,k,notas,certo){
  const T=finSum(notas,n=>n.v), e0=cpExpect(c,k), plural=notas.length>1;
  const by=new Map(); notas.forEach(n=>by.set(n.v,(by.get(n.v)||0)+1)); const rep=[...by].filter(([,q])=>q>1).reduce((t,[v,q])=>t+v*(q-1),0);
  const dup=v=>({t:'dupla',v,why:`${notas.length} notas em ${cpMes(k)}, com valor igual. Confira se são do mesmo serviço.`});
  if(!e0) return rep?dup(rep):{skip:c.x.why||'Nota anterior ao início do contrato'};
  // só com a data de emissão, a nota pode ser do serviço do mês anterior: vale o maior dos dois
  const prev=certo?null:cpExpect(c,cpNextM(k,-1)), e=prev&&prev.v>e0.v?prev:e0;
  const [ya,ma]=(e.since||c.x.start).split('-').map(Number), [y,m]=k.split('-').map(Number), anos=Math.floor(((y-ya)*12+m-ma)/12);
  let max=e.v, est=false, txt=`O contrato prevê ${brl(e.v)} e foi cobrado ${brl(T)}${plural?`, somando ${notas.length} notas`:''}.`, t='acima';
  if(T-max<=Math.max(1,max*.005)) return null;
  if(rep){ const over=Math.min(rep,T-max); if(over>Math.max(1,max*.005)) return dup(Math.round(over*100)/100); }
  if(c.g.index&&anos>=1){
    const rate=c.g.index==='Percentual'?(c.g.pct>0?c.g.pct:null):IDX?.[c.g.index]?.acc12??null;
    if(rate===null) return {skip:`Falta o percentual do ${c.g.index==='Percentual'?'reajuste':c.g.index} para conferir`};
    max=e.v*Math.pow(1+Math.max(0,rate)/100,anos); est=c.g.index!=='Percentual'; t='reaj';
    if(T-max<=Math.max(1,max*.005)) return null;
    txt=`Com o reajuste ${est?`pelo ${c.g.index}`:`de ${rate.toLocaleString('pt-BR')}%`}, o valor iria a ${est?'cerca de ':''}${brl(max)}. Foi cobrado ${brl(T)}.`;
  } else if(c.g.index&&!plural&&T<=max*1.2){ t='reaj'; txt=`O valor subiu de ${brl(e.v)} para ${brl(T)} antes de completar 12 meses.`; }
  else if(anos>=1) txt+=' O contrato não tem reajuste informado.';
  return {t,v:Math.round((T-max)*100)/100,why:txt,est};
}
const cpState=()=>S.cp=S.cp||{year:'',space:'',st:'open',more:0};
function cpReport(){
  const F=cpState(), C=cpContracts(), own=[...new Set(C.flatMap(c=>c.own))], per=new Map(), notas=cpNotas(), solo=[], many=[], propria=[], skip=[], list=[];
  const put=(c,n)=>{ if(!per.has(c)) per.set(c,[]); per.get(c).push(n); };
  notas.forEach(n=>{ const r=cpMatch(n,C); n.m=r.m; if(r.m) put(r.m,n); else if(r.many) many.push(n); else if(own.some(o=>cpSame(o,n.cnpj))) propria.push(n); else solo.push(n); });
  // meses sem nota, mas com o valor pago informado no contrato
  C.forEach(c=>{ if(!c.x.f) return; const has=new Set((per.get(c)||[]).map(n=>n.comp||n.dt.slice(0,7))); Object.entries(c.x.f.payments||{}).forEach(([k,p])=>{ if(p?.paid&&p.amount>0&&!has.has(k)) put(c,{id:'',n:p.nf||'',dt:okIso(p.at)?p.at:k+'-01',comp:k,v:p.amount,pag:true}); }); });
  let ok=0;
  per.forEach((L,c)=>{
    const add=(k,r,ns)=>{ if(!r){ ok+=ns.length; return; } if(r.skip){ skip.push(...ns.map(n=>({n,c,why:r.skip}))); return; }
      const d=c.x.f?c.x.f.caca?.[k]:c.x.sh.caca?.[shRowKey(c.x.sh,c.x.row,c.x.i)+'|'+k], same=d&&Math.abs((d.v||0)-r.v)<0.01; // se o valor mudou, volta para conferir
      list.push({...r,k,c,x:c.x,ns,st:same?d.s:'open',at:same?d.at:''}); };
    if(!c.steps.length&&c.once.length){ const T=finSum(L,n=>n.v), E=finSum(c.once,v=>v); add('total',T-E>Math.max(1,E*.005)?{t:'acima',v:Math.round((T-E)*100)/100,why:`O contrato é de pagamento único, de ${brl(E)}, e já foram cobrados ${brl(T)}.`}:null,L); return; }
    const M=new Map(), late=new Map();
    L.forEach(n=>{ const k=n.comp||n.dt.slice(0,7); if(c.once.some(v=>Math.abs(v-n.v)<=v*.005)&&c.steps.length&&Math.abs((cpExpect(c,k)?.v||0)-n.v)>n.v*.005){ ok++; return; } // parcela única de um aditivo
      const lim=c.end&&!c.g.autoRenew?(n.comp?c.end.slice(0,7):cpNextM(c.end.slice(0,7))):null, to=lim&&k>lim?late:M; if(!to.has(k)) to.set(k,[]); to.get(k).push(n); });
    late.forEach((ns,k)=>add(k,{t:'vencido',v:Math.round(finSum(ns,n=>n.v)*100)/100,why:`O contrato terminou em ${fmtDate(c.end)}. A cobrança é de ${cpMes(k)} e não há aditivo cadastrado.`},ns));
    M.forEach((ns,k)=>add(k,cpCheck(c,k,ns,ns.every(n=>n.comp)),ns));
  });
  const yr=f=>f.k==='total'?f.ns.map(n=>n.dt).sort().pop().slice(0,4):f.k.slice(0,4);
  const years=[...new Set([...list.map(yr),...notas.map(n=>n.dt.slice(0,4))])].sort().reverse(), spaces=[...new Map(C.map(c=>[c.x.spaceId,c.x.space])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'pt-BR',{numeric:true}));
  if(F.year&&!years.includes(F.year)) F.year=''; if(F.space&&!spaces.some(s=>s[0]===F.space)) F.space='';
  const L=list.filter(f=>(!F.year||yr(f)===F.year)&&(!F.space||f.x.spaceId===F.space)).sort((a,b)=>b.v-a.v), inY=n=>!F.year||n.dt.slice(0,4)===F.year;
  return {F,C,notas,list:L,years,spaces,solo:solo.filter(inY),many:many.filter(inY),propria:propria.filter(inY),skip,ok,of:s=>L.filter(f=>f.st===s),needIdx:!IDX&&C.some(c=>c.g.index&&c.g.index!=='Percentual')};
}

// ── TELA ──
function goPrejuizo(){goView('prejuizo');}
function cpSet(k,v){ cpState()[k]=v; if(k!=='more') cpState().more=0; renderWorkspace(); }
function renderPrejuizo(el){
  const R=cpReport(), {F}=R, sum=a=>finSum(a,f=>f.v), open=R.of('open'), cob=R.of('cob'), rec=R.of('rec'); CP=R;
  if(R.needIdx) loadIndices().then(()=>{ if(IDX&&S.view==='prejuizo') renderWorkspace(); });
  const kpi=(lbl,v,sub,cls='')=>`<div class="rx-kpi fn-kpi"><span class="rx-kpi-l">${lbl}</span><span class="rx-kpi-n ${cls}">${v}</span><span class="rx-kpi-s">${sub}</span></div>`;
  const sel=(k,lbl,opts)=>`<label class="rx-f"><span>${lbl}</span><select onchange="cpSet('${k}',this.value)">${opts.map(([v,t])=>`<option value="${esc(v)}" ${String(F[k])===String(v)?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
  const cur=R.of(F.st), shown=cur.slice(0,(F.more||0)+8), any=R.notas.length||R.list.length;
  const item=f=>{ const i=R.list.indexOf(f), nf=f.ns.filter(n=>n.n).map(n=>n.n);
    return `<article class="cp-item">
      <div class="cp-main"><span class="cp-tag ${f.t}">${CP_TIPO[f.t]}</span>
        <button class="cp-name" onclick="${f.x.go}" title="Abrir o contrato">${esc(f.x.name)}</button>
        <p>${esc(f.why)}</p>
        <small>${esc(f.x.space)}${f.k==='total'?'':' · '+cpMes(f.k)}${nf.length?` · Nota ${esc(nf.slice(0,4).join(', '))}${nf.length>4?` e mais ${nf.length-4}`:''}`:''}${f.ns.some(n=>n.pag)?' · valor pago informado no contrato':''}</small></div>
      <div class="cp-side"><b>${brl(f.v)}</b>${f.est?'<small>estimativa</small>':''}
        ${f.x.can?`<div class="cp-acts">${f.st==='open'||f.st==='cob'?`<button class="gs-btn" onclick="cpCharge(${i})">${f.st==='cob'?'Ver mensagem':'Cobrar'}</button><button class="gs-btn" onclick="cpMark(${i},'rec')">Recuperado</button>${f.st==='open'?`<button class="cp-link" onclick="cpMark(${i},'ok')">Está certo</button>`:`<button class="cp-link" onclick="cpMark(${i},'')">Desfazer</button>`}`:`<button class="cp-link" onclick="cpMark(${i},'')">Desfazer</button>`}</div>`:''}</div></article>`; };
  const loose=[...R.many.map(n=>({n,w:'Mais de um contrato possível'})),...R.solo.map(n=>({n,w:'Sem contrato cadastrado'}))];
  el.innerHTML=`
  <section class="rx-hero">
    <div class="rx-top">
      <div><h1 class="rx-title">Caça-prejuízo</h1><p class="rx-sub">Compara as notas fiscais com os contratos e mostra onde pode haver dinheiro perdido.</p><p class="fn-print-only">Emitido em ${nowLabel()}</p></div>
      <div class="fn-actions">${R.notas.length?`<button class="btn-ghost" onclick="cpOpenNotas()">Notas carregadas</button>`:''}${any?`<button class="btn-ghost" onclick="window.print()">PDF ou imprimir</button><button class="rx-export" onclick="cpPick()">Carregar notas (XML)</button>`:''}</div>
    </div>
    ${any?`<div class="rx-filters">${sel('year','Ano',[['','Todos os anos'],...R.years.map(y=>[y,y])])}${sel('space','Espaço',[['','Todos os espaços'],...R.spaces])}</div>
    <div class="rx-kpis cp-kpis">
      ${kpi('Possível prejuízo',brl(sum(open))==='—'?'R$ 0':brl(sum(open)),open.length?finPl(open.length,'caso para conferir','casos para conferir'):'Nada para conferir',open.length?'fn-neg':'')}
      ${kpi('Em cobrança',brl(sum(cob))==='—'?'R$ 0':brl(sum(cob)),finPl(cob.length,'caso cobrado','casos cobrados'))}
      ${kpi('Recuperado',brl(sum(rec))==='—'?'R$ 0':brl(sum(rec)),finPl(rec.length,'caso resolvido','casos resolvidos'),rec.length?'cp-good':'')}
      ${kpi('Gasto sem contrato',brl(finSum(R.solo,n=>n.v))==='—'?'R$ 0':brl(finSum(R.solo,n=>n.v)),finPl(R.solo.length,'nota','notas')+' de fornecedor sem contrato')}
    </div>`:''}
  </section>
  ${any?`
  ${R.skip.length?`<div class="fn-warn"><span><b>${finPl(R.skip.length,'cobrança não foi comparada','cobranças não foram comparadas')}</b> porque falta informação no contrato.</span><button class="gs-btn" onclick="cpOpenSkip()">Ver quais</button></div>`:''}
  <section class="rx-card">
    <header class="rx-ch"><div><h2>Casos encontrados</h2><p>São possíveis perdas. Confira antes de cobrar.</p></div>
      <div class="fn-seg" role="group" aria-label="Situação">${Object.entries(CP_ST).map(([k,l])=>`<button aria-pressed="${F.st===k}" onclick="cpSet('st','${k}')">${l} (${R.of(k).length})</button>`).join('')}</div></header>
    <div class="cp-list">${shown.map(item).join('')||`<div class="rx-empty">${F.st==='open'?'Nenhum caso para conferir.':'Nada aqui ainda.'}</div>`}</div>
    ${cur.length>shown.length?`<button class="rx-more" onclick="cpSet('more',${shown.length})">Mostrar mais (${cur.length-shown.length})</button>`:''}
  </section>
  ${loose.length?`<section class="rx-card">
    <header class="rx-ch"><div><h2>Notas sem contrato ligado</h2><p>Se a nota for de um contrato, escolha qual</p></div><span class="rx-count amber">${loose.length}</span></header>
    <div class="cp-list">${loose.slice(0,8).map(({n,w})=>cpLooseHtml(n,w,R)).join('')}</div>
    ${loose.length>8?`<button class="rx-more" onclick="cpOpenNotas(1)">Ver todas as ${loose.length}</button>`:''}
  </section>`:''}
  <p class="fn-foot">${finPl(R.ok,'cobrança está de acordo','cobranças estão de acordo')} com o contrato.${R.propria.length?` ${finPl(R.propria.length,'nota emitida','notas emitidas')} pela própria empresa ${R.propria.length===1?'ficou':'ficaram'} de fora.`:''}</p>`
  :`<section class="rx-card cp-empty">
    <h2>Comece carregando as notas fiscais</h2>
    <p>Use o arquivo XML da nota, não o PDF. Seu fornecedor ou a contabilidade tem esse arquivo. Dá para escolher vários de uma vez ou arrastar para cá.</p>
    <button class="rx-export" onclick="cpPick()">Carregar notas (XML)</button>
    <ul><li><b>Acima do contrato</b>Nota com valor maior que o combinado</li><li><b>Reajuste fora do combinado</b>Aumento antes de 12 meses ou maior que o índice</li><li><b>Cobrança repetida</b>Duas notas iguais no mesmo mês</li><li><b>Contrato já terminado</b>Cobrança depois do fim, sem aditivo</li></ul>
  </section>`}`;
}
function cpLooseHtml(n,w,R){
  const can=canEditFolder(n.top), opts=R.C.slice().sort((a,b)=>a.x.name.localeCompare(b.x.name,'pt-BR'));
  return `<div class="cp-item"><div class="cp-main"><span class="cp-name">${esc(n.name||'Fornecedor '+n.cnpj)}</span><small>${w} · Nota ${esc(n.n||'sem número')} · ${fmtDate(n.dt)}</small></div>
    <div class="cp-side"><b>${brl(n.v)}</b>${can&&opts.length?`<select class="modal-input cp-sel" aria-label="Contrato desta nota" data-id="${esc(n.id)}" onchange="cpLink(this.dataset.id,this.value)"><option value="">Escolher contrato</option>${opts.map(c=>`<option value="${esc(c.ref)}">${esc(c.x.name)}</option>`).join('')}</select>`:''}</div></div>`;
}

// ── ações ──
function cpPick(){ const i=document.createElement('input'); i.type='file'; i.accept='.xml,text/xml,application/xml'; i.multiple=true; i.onchange=()=>cpImport([...i.files]); i.click(); }
async function cpImport(files){
  const C=cpContracts(), have=new Set(cpNotas().map(n=>n.id)); let add=0, rep=0, bad=0, canc=0, full=0;
  for(const f of files){
    let r; try{ r=f.size>20e6?{notas:[],canc:0}:cpParse(await cpRead(f)); }catch(e){ r={notas:[],canc:0}; }
    canc+=r.canc; if(!r.notas.length&&!r.canc) bad++;
    r.notas.forEach(n=>{ if(have.has(n.id)){ rep++; return; } have.add(n.id); const m=cpMatch(n,C).m, top=m&&m.x.can?m.x.spaceId:'root'; if(cpPut(top,n)) add++; else full++; });
  }
  if(add) saveData();
  if(S.view==='prejuizo') renderWorkspace(); else goPrejuizo();
  const msg=[add?finPl(add,'nota carregada','notas carregadas'):'Nenhuma nota nova',rep?`${rep} já ${rep===1?'estava':'estavam'} aqui`:'',canc?finPl(canc,'cancelada ignorada','canceladas ignoradas'):'',bad?`${finPl(bad,'arquivo não é','arquivos não são')} nota fiscal em XML`:'',full?`${full} acima do limite por fornecedor`:''].filter(Boolean).join(' · ');
  showToast(msg,add&&!bad&&!full?'var(--green)':'var(--amber)');
}
function cpSave(f,s){
  const x=f.x, val=s?{s,v:f.v,at:todayISO()}:null, host=x.f||x.sh, k=x.f?f.k:shRowKey(x.sh,x.row,x.i)+'|'+f.k;
  host.caca=host.caca||{}; if(val) host.caca[k]=val; else delete host.caca[k]; if(!Object.keys(host.caca).length) delete host.caca;
  saveData();
}
function cpMark(i,s){ const f=CP.list[i]; if(!f||!f.x.can) return; cpSave(f,s); renderWorkspace(); showToast({rec:'Marcado como recuperado',ok:'Marcado como certo'}[s]||'Voltou para conferir','var(--green)'); }
function cpLink(id,ref){ if(!ref) return; const n=cpNotas().find(q=>q.id===id); if(!n||!canEditFolder(n.top)) return; n.o.c=ref; saveData(); renderWorkspace(); if(document.getElementById('cpNotas')) cpOpenNotas(); showToast('Nota ligada ao contrato','var(--green)'); }
function cpMessage(f){
  const nf=f.ns.filter(n=>n.n).map(n=>`nº ${n.n}, de ${fmtDate(n.dt)}, no valor de ${brl(n.v)}`);
  return `Olá,\n\nAo conferir o contrato "${f.x.name}", encontramos uma possível diferença${f.k==='total'?'':` na cobrança de ${cpMes(f.k)}`}.\n\n${f.why}\n${nf.length?`\nNotas: ${nf.join('; ')}.\n`:''}\nDiferença ${f.est?'estimada':'encontrada'}: ${brl(f.v)}.\n\nPodem verificar, por favor? Se a diferença se confirmar, pedimos a correção ou o crédito na próxima cobrança.\n\nObrigado.`;
}
function cpCharge(i){
  const f=CP.list[i]; if(!f) return;
  makeModal(`<div class="modal fn-modal"><div class="modal-title">Mensagem para o fornecedor</div><div class="modal-sub" style="margin-bottom:12px">Confira o texto antes de enviar. O Autec não envia nada sozinho.</div>
    <textarea class="modal-input" id="cpMsg" rows="14" style="resize:vertical;line-height:1.5">${esc(cpMessage(f))}</textarea>
    <div class="modal-actions"><button class="btn-save" style="flex:1;padding:9px" onclick="cpCopy()">Copiar mensagem</button><button class="btn-ghost" onclick="cpMail()">Abrir no e-mail</button>${f.st==='open'?`<button class="btn-ghost" onclick="closeModal();cpMark(${i},'cob')">Marcar como cobrado</button>`:''}<button class="btn-ghost" onclick="closeModal()">Fechar</button></div></div>`);
}
async function cpCopy(){ const t=document.getElementById('cpMsg'); try{ await navigator.clipboard.writeText(t.value); }catch(e){ t.select(); document.execCommand('copy'); } showToast('Mensagem copiada','var(--green)'); }
function cpMail(){ location.href=`mailto:?subject=${encodeURIComponent('Conferência de cobrança do contrato')}&body=${encodeURIComponent(document.getElementById('cpMsg').value)}`; }
function cpOpenNotas(loose){
  const R=cpReport(), L=(loose?[...R.many,...R.solo]:R.notas).slice().sort((a,b)=>b.dt.localeCompare(a.dt));
  makeModal(`<div class="modal fn-modal" id="cpNotas"><div class="modal-title">${loose?'Notas sem contrato ligado':'Notas carregadas'}</div><div class="modal-sub" style="margin-bottom:12px">${finPl(L.length,'nota','notas')}${L.length>300?', mostrando as 300 mais recentes':''}</div>
    <div class="fn-list">${L.slice(0,300).map(n=>loose?cpLooseHtml(n,'Sem contrato ligado',R):`<div class="fn-item" style="cursor:default"><span><b>${esc(n.name||n.cnpj)}</b><small>Nota ${esc(n.n||'sem número')} · ${fmtDate(n.dt)} · ${n.m?esc(n.m.x.name):'sem contrato ligado'}</small></span><b>${brl(n.v)}</b>${canEditFolder(n.top)?`<button class="gs-x" title="Remover nota" aria-label="Remover nota" data-id="${esc(n.id)}" onclick="cpRemove(this.dataset.id)">×</button>`:''}</div>`).join('')||'<p class="acc-note">Nenhuma nota.</p>'}</div>
    <div class="modal-actions"><button class="btn-ghost" onclick="closeModal()">Fechar</button></div></div>`);
}
function cpRemove(id){ cpDrop(new Set([id])); renderWorkspace(); cpOpenNotas(); showToast('Nota removida','var(--green)'); }
function cpOpenSkip(){
  const G=new Map(); cpReport().skip.forEach(({c,why})=>{ const k=c.ref+why, g=G.get(k)||{c,why,n:0}; g.n++; G.set(k,g); });
  makeModal(`<div class="modal fn-modal"><div class="modal-title">O que falta para comparar</div><div class="modal-sub" style="margin-bottom:12px">Abra o contrato e complete a informação.</div>
    <div class="fn-list">${[...G.values()].map(g=>`<button class="fn-item" onclick="closeModal();${g.c.x.go}"><span><b>${esc(g.c.x.name)}</b><small>${esc(g.why)} · ${finPl(g.n,'cobrança','cobranças')}</small></span></button>`).join('')}</div>
    <div class="modal-actions"><button class="btn-ghost" onclick="closeModal()">Fechar</button></div></div>`);
}
