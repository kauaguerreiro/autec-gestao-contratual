/* Autec — Conferência de notas: compara as notas fiscais (XML ou PDF, ver notaspdf.js) e os valores pagos com o que o contrato manda pagar.
   Só olha contratos a pagar. Aponta POSSÍVEIS perdas; quem decide é a pessoa.
   Notas: DATA.vendors[espaço][cnpj].notas (o arquivo não é guardado, só estes campos).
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

/** XMLs e PDFs de dentro de um ZIP (a contabilidade costuma mandar assim). */
async function cpUnzip(file){
  const buf=await file.arrayBuffer(), dv=new DataView(buf), out=[]; let e=buf.byteLength-22; const min=Math.max(0,e-65536);
  while(e>=min&&dv.getUint32(e,true)!==0x06054b50) e--; if(e<min) return out;
  let p=dv.getUint32(e+16,true), left=200e6; const n=dv.getUint16(e+10,true);
  for(let i=0;i<n&&p+46<=buf.byteLength&&dv.getUint32(p,true)===0x02014b50;i++){
    const method=dv.getUint16(p+10,true), csize=dv.getUint32(p+20,true), size=dv.getUint32(p+24,true), nl=dv.getUint16(p+28,true), at=dv.getUint32(p+42,true);
    const name=new TextDecoder().decode(new Uint8Array(buf,p+46,nl)); p+=46+nl+dv.getUint16(p+30,true)+dv.getUint16(p+32,true);
    if(!/\.(xml|pdf)$/i.test(name)||/__MACOSX/.test(name)||size>20e6||(left-=size)<0) continue;
    const ds=at+30+dv.getUint16(at+26,true)+dv.getUint16(at+28,true), data=new Uint8Array(buf,ds,csize);
    if(method===0) out.push(new File([data],name));
    else if(method===8) try{ out.push(new File([await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer()],name)); }catch(err){ out.push(new File([''],name)); }
  }
  return out;
}

// ── notas guardadas ──
function cpNotas(){ const out=[]; Object.entries(DATA.vendors||{}).forEach(([top,V])=>Object.entries(V||{}).forEach(([cnpj,v])=>(v?.notas||[]).forEach(o=>out.push({...o,cnpj,name:v.name||'',top,o})))); return out; }
/** Já está aqui? Pela chave ou, se um dos lados não tem chave, por fornecedor, número, data e valor. */
function cpHas(L,n){ const key=/^\d{44}(\d{6})?$/; return L.some(o=>o.id===n.id||(n.n&&o.cnpj===n.cnpj&&o.n===n.n&&o.dt===n.dt&&Math.abs(o.v-n.v)<0.01&&!(key.test(o.id)&&key.test(n.id)))); }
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
const cpState=()=>S.cp=S.cp||{tab:'quadro',year:String(new Date().getFullYear()),space:'',st:'open',more:0,q:'',only:''};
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
  const years=[...new Set([String(new Date().getFullYear()),...list.map(yr),...notas.map(n=>n.dt.slice(0,4))])].sort().reverse(), spaces=[...new Map(C.map(c=>[c.x.spaceId,c.x.space])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'pt-BR',{numeric:true}));
  if(F.year&&!years.includes(F.year)) F.year=''; if(F.space&&!spaces.some(s=>s[0]===F.space)) F.space='';
  const L=list.filter(f=>(!F.year||yr(f)===F.year)&&(!F.space||f.x.spaceId===F.space)).sort((a,b)=>b.v-a.v), inY=n=>!F.year||n.dt.slice(0,4)===F.year;
  return {F,C,per,all:list,notas,list:L,years,spaces,solo:solo.filter(inY),many:many.filter(inY),propria:propria.filter(inY),skip,ok,of:s=>L.filter(f=>f.st===s),needIdx:!IDX&&C.some(c=>c.g.index&&c.g.index!=='Percentual')};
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
  const Y=+F.year||new Date().getFullYear(), tab=(k,l,n)=>`<button role="tab" aria-selected="${F.tab===k}" class="cp-tab" onclick="cpSet('tab','${k}')">${l}${n?` <span>${n}</span>`:''}</button>`;
  const loose=[...R.many.map(n=>({n,w:'Mais de um contrato possível'})),...R.solo.map(n=>({n,w:'Sem contrato cadastrado'}))];
  el.innerHTML=`
  <section class="rx-hero">
    <div class="rx-top">
      <div><h1 class="rx-title">Conferência de notas</h1><p class="rx-sub">Compara as notas fiscais com os contratos e mostra onde pode haver dinheiro perdido.</p><p class="fn-print-only">Emitido em ${nowLabel()}</p></div>
      <div class="fn-actions">${R.notas.length?`<button class="btn-ghost" onclick="cpOpenNotas()">Notas carregadas</button>`:''}${any?`<button class="btn-ghost" onclick="window.print()">PDF ou imprimir</button><button class="rx-export" onclick="cpPick()">Carregar notas</button>`:''}</div>
    </div>
    ${any?`<div class="rx-filters">${sel('year','Ano',[...(F.tab==='casos'?[['','Todos os anos']]:[]),...R.years.map(y=>[y,y])])}${sel('space','Espaço',[['','Todos os espaços'],...R.spaces])}</div>
    <div class="rx-kpis cp-kpis">
      ${kpi('Possível prejuízo',brl(sum(open))==='—'?'R$ 0':brl(sum(open)),open.length?finPl(open.length,'caso para conferir','casos para conferir'):'Nada para conferir',open.length?'fn-neg':'')}
      ${kpi('Em cobrança',brl(sum(cob))==='—'?'R$ 0':brl(sum(cob)),finPl(cob.length,'caso cobrado','casos cobrados'))}
      ${kpi('Recuperado',brl(sum(rec))==='—'?'R$ 0':brl(sum(rec)),finPl(rec.length,'caso resolvido','casos resolvidos'),rec.length?'cp-good':'')}
      ${kpi('Gasto sem contrato',brl(finSum(R.solo,n=>n.v))==='—'?'R$ 0':brl(finSum(R.solo,n=>n.v)),finPl(R.solo.length,'nota','notas')+' de fornecedor sem contrato')}
    </div>`:''}
  </section>
  ${any?`
  ${R.skip.length?`<div class="fn-warn"><span><b>${finPl(R.skip.length,'cobrança não foi comparada','cobranças não foram comparadas')}</b> porque falta informação no contrato.</span><button class="gs-btn" onclick="cpOpenSkip()">Ver quais</button></div>`:''}
  <div class="cp-tabs" role="tablist">${tab('quadro','Por contrato')}${tab('casos','Casos encontrados',open.length)}${tab('soltas','Sem contrato',loose.length)}</div>
  ${F.tab==='quadro'?cpGridHtml(R,Y):F.tab==='casos'?`<section class="rx-card">
    <header class="rx-ch"><div><h2>Casos encontrados</h2><p>São possíveis perdas. Confira antes de cobrar.</p></div>
      <div class="fn-seg" role="group" aria-label="Situação">${Object.entries(CP_ST).map(([k,l])=>`<button aria-pressed="${F.st===k}" onclick="cpSet('st','${k}')">${l} (${R.of(k).length})</button>`).join('')}</div></header>
    <div class="cp-list">${shown.map(item).join('')||`<div class="rx-empty">${F.st==='open'?'Nenhum caso para conferir.':'Nada aqui ainda.'}</div>`}</div>
    ${cur.length>shown.length?`<button class="rx-more" onclick="cpSet('more',${shown.length})">Mostrar mais (${cur.length-shown.length})</button>`:''}
  </section>`:`<section class="rx-card">
    <header class="rx-ch"><div><h2>Notas sem contrato ligado</h2><p>Se a nota for de um contrato, escolha qual</p></div><span class="rx-count amber">${loose.length}</span></header>
    <div class="cp-list">${loose.slice(0,(F.more||0)+8).map(({n,w})=>cpLooseHtml(n,w,R)).join('')||'<div class="rx-empty">Todas as notas estão ligadas a um contrato.</div>'}</div>
    ${loose.length>(F.more||0)+8?`<button class="rx-more" onclick="cpSet('more',${(F.more||0)+8})">Mostrar mais (${loose.length-(F.more||0)-8})</button>`:''}
  </section>`}
  <p class="fn-foot">${finPl(R.ok,'cobrança está de acordo','cobranças estão de acordo')} com o contrato.${R.propria.length?` ${finPl(R.propria.length,'nota emitida','notas emitidas')} pela própria empresa ${R.propria.length===1?'ficou':'ficaram'} de fora.`:''}</p>`
  :`<section class="rx-card cp-empty">
    <h2>Comece carregando as notas fiscais</h2>
    <p>Aceita XML e PDF. Se tiver os dois, prefira o XML, que é lido sem erro. Pode carregar tudo misturado: várias notas, uma pasta arrastada para cá ou um arquivo ZIP. O Autec separa por contrato e por mês.</p>
    <button class="rx-export" onclick="cpPick()">Carregar notas</button>
    <ul><li><b>Acima do contrato</b>Nota com valor maior que o combinado</li><li><b>Reajuste fora do combinado</b>Aumento antes de 12 meses ou maior que o índice</li><li><b>Cobrança repetida</b>Duas notas iguais no mesmo mês</li><li><b>Contrato já terminado</b>Cobrança depois do fim, sem aditivo</li></ul>
  </section>`}`;
}
// ── QUADRO: um contrato por linha, um mês por coluna ──
const CP_CEL={ok:['✓','De acordo'],bad:['!','Para conferir'],miss:['','Falta a nota'],skip:['?','Não deu para comparar'],fut:['','Ainda não venceu'],na:['','Fora do contrato']};
/** Situação de cada mês do ano no contrato. Falta a nota = mês já vencido, previsto no contrato e sem nota nem valor pago. */
function cpRow(R,c,Y){
  const L=R.per.get(c)||[], F=R.byC.get(c)||[], now=todayISO().slice(0,7), skip=R.skipC.get(c)||[];
  const cells=Array.from({length:12},(_,i)=>{ const k=`${Y}-${pad2(i+1)}`, ns=L.filter(n=>(n.comp||n.dt.slice(0,7))===k), f=F.find(q=>q.k===k), due=c.steps.find(s=>s.k===k);
    const s=f&&(f.st==='open'||f.st==='cob')?'bad':ns.some(n=>skip.includes(n))?'skip':ns.length?'ok':due&&!(c.end&&k>c.end.slice(0,7))?(k<now?'miss':'fut'):'na'; return {k,s,ns,v:finSum(ns,n=>n.v)}; });
  const tot=F.find(q=>q.k==='total'&&(q.st==='open'||q.st==='cob'));
  return {c,cells,tot,miss:cells.filter(x=>x.s==='miss').length,bad:cells.filter(x=>x.s==='bad').length+(tot?1:0),has:cells.filter(x=>x.ns.length).length};
}
function cpGridRows(R,Y){
  R.byC=new Map(); R.all.forEach(f=>{ if(!R.byC.has(f.c)) R.byC.set(f.c,[]); R.byC.get(f.c).push(f); });
  R.skipC=new Map(); R.skip.forEach(s=>{ if(!R.skipC.has(s.c)) R.skipC.set(s.c,[]); R.skipC.get(s.c).push(s.n); });
  return R.C.filter(c=>!R.F.space||c.x.spaceId===R.F.space).map(c=>cpRow(R,c,Y)).filter(r=>r.has||r.tot||r.cells.some(x=>x.s!=='na')).sort((a,b)=>a.c.x.name.localeCompare(b.c.x.name,'pt-BR',{numeric:true}));
}
function cpGridHtml(R,Y){
  const {F}=R, all=R.rows=cpGridRows(R,Y), q=norm(F.q).trim();
  const n={'' :all.length,bad:all.filter(r=>r.bad).length,miss:all.filter(r=>r.miss).length,none:all.filter(r=>!r.has).length};
  const L=all.filter(r=>(!F.only||(F.only==='none'?!r.has:r[F.only]))&&(!q||norm([r.c.x.name,r.c.x.party,r.c.x.cnpj,...r.c.sup].join(' ')).includes(q)||(q.replace(/\D/g,'').length>3&&r.c.sup.some(s=>s.includes(q.replace(/\D/g,'')))))), shown=L.slice(0,(F.more||0)+20);
  const cel=(r,x)=>{ const [ic,lb]=CP_CEL[x.s], t=`${cpMes(x.k)}: ${lb}${x.ns.length?`, ${brl(x.v)}`:''}`; return `<td class="cp-c"><i class="cp-dot ${x.s}" role="img" title="${t}" aria-label="${t}">${ic}</i></td>`; };
  return `<section class="rx-card">
    <header class="rx-ch"><div><h2>Notas de ${Y} por contrato</h2><p>Clique no contrato para ver as notas dele</p></div>
      <div class="rx-keys cp-keys">${['ok','bad','miss','fut'].map(s=>`<span><i class="cp-dot ${s}">${CP_CEL[s][0]}</i>${CP_CEL[s][1]}</span>`).join('')}</div></header>
    <div class="cp-tools"><input class="modal-input" id="cpQ" type="search" placeholder="Buscar contrato, fornecedor ou CNPJ" aria-label="Buscar contrato" value="${esc(F.q)}" oninput="cpFind(this)">
      <div class="fn-seg" role="group" aria-label="Mostrar">${[['','Todos'],['bad','Para conferir'],['miss','Falta nota'],['none','Sem nenhuma nota']].map(([k,l])=>`<button aria-pressed="${F.only===k}" onclick="cpSet('only','${k}')">${l} (${n[k]})</button>`).join('')}</div></div>
    <div class="rx-table-wrap"><table class="rx-table fn-table cp-table"><thead><tr><th>Contrato</th>${PAG_MESES.map(m=>`<th class="cp-c">${m}</th>`).join('')}<th class="n">Notas</th></tr></thead>
      <tbody>${shown.map(r=>`<tr onclick="cpOpenContract(${all.indexOf(r)})"><td class="fn-name"><button class="cp-name">${esc(r.c.x.name)}</button><small>${esc(r.c.x.party||r.c.x.space)}${r.c.sup.length?'':' · sem CNPJ do fornecedor'}</small></td>${r.cells.map(x=>cel(r,x)).join('')}<td class="n">${r.has?`${r.has} ${r.has===1?'mês':'meses'}`:'—'}${r.tot?'<small class="cp-over">passou do total</small>':r.miss?`<small>${r.miss===1?'falta 1':'faltam '+r.miss}</small>`:''}</td></tr>`).join('')||`<tr><td colspan="14" class="rx-empty">Nenhum contrato aqui.</td></tr>`}</tbody></table></div>
    ${L.length>shown.length?`<button class="rx-more cp-more" onclick="cpSet('more',${shown.length})">Mostrar mais (${L.length-shown.length})</button>`:''}
  </section>`;
}
let cpTimer=null;
function cpFind(i){ clearTimeout(cpTimer); const v=i.value; cpTimer=setTimeout(()=>{ cpSet('q',v); const e=document.getElementById('cpQ'); if(e){ e.focus(); e.setSelectionRange(v.length,v.length); } },250); }
/** Todas as notas de um contrato no ano, mês a mês. */
function cpOpenContract(i){
  const r=CP.rows?.[i]; if(!r) return; const {c}=r, Y=r.cells[0].k.slice(0,4), cases=(CP.byC.get(c)||[]);
  const line=x=>{ const f=cases.find(q=>q.k===x.k), e=cpExpect(c,x.k); return `<div class="cp-month"><i class="cp-dot ${x.s}">${CP_CEL[x.s][0]}</i><div><b>${cpMes(x.k)}</b> <small>${CP_CEL[x.s][1]}${e&&x.s!=='na'?` · contrato prevê ${brl(e.v)}`:''}</small>
    ${x.ns.map(n=>`<p>${n.pag?'Valor pago informado no contrato':`Nota ${esc(n.n||'sem número')} · ${fmtDate(n.dt)}`}<b>${brl(n.v)}</b></p>`).join('')}${f&&(f.st==='open'||f.st==='cob')?`<p class="cp-why">${esc(f.why)}</p>`:''}</div></div>`; };
  makeModal(`<div class="modal fn-modal"><div class="modal-title">${esc(c.x.name)}</div><div class="modal-sub" style="margin-bottom:12px">${esc(c.x.party||'')}${c.x.party?' · ':''}${Y} · ${finPl(r.has,'mês com nota','meses com nota')}${r.miss?`, ${r.miss===1?'falta 1':'faltam '+r.miss}`:''}</div>
    <div class="fn-list">${r.tot?`<p class="cp-why" style="padding:10px 12px">${esc(r.tot.why)}</p>`:''}${r.cells.filter(x=>x.s!=='na').map(line).join('')||'<p class="acc-note">Nenhuma nota neste ano.</p>'}</div>
    <div class="modal-actions">${r.bad?`<button class="btn-save" style="flex:1;padding:9px" onclick="closeModal();cpSet('tab','casos')">Ver casos encontrados</button>`:''}<button class="btn-ghost" onclick="closeModal();${c.x.go}">Abrir contrato</button><button class="btn-ghost" onclick="closeModal()">Fechar</button></div></div>`);
}
function cpLooseHtml(n,w,R){
  const can=canEditFolder(n.top), opts=R.C.slice().sort((a,b)=>a.x.name.localeCompare(b.x.name,'pt-BR'));
  return `<div class="cp-item"><div class="cp-main"><span class="cp-name">${esc(n.name||'Fornecedor '+n.cnpj)}</span><small>${w} · Nota ${esc(n.n||'sem número')} · ${fmtDate(n.dt)}</small></div>
    <div class="cp-side"><b>${brl(n.v)}</b>${can&&opts.length?`<select class="modal-input cp-sel" aria-label="Contrato desta nota" data-id="${esc(n.id)}" onchange="cpLink(this.dataset.id,this.value)"><option value="">Escolher contrato</option>${opts.map(c=>`<option value="${esc(c.ref)}">${esc(c.x.name)}</option>`).join('')}</select>`:''}</div></div>`;
}

// ── ações ──
function cpPick(){ const i=document.createElement('input'); i.type='file'; i.accept='.xml,.pdf,.zip'; i.multiple=true; i.onchange=()=>cpImport([...i.files]); i.click(); }
async function cpImport(list){
  showToast('Lendo as notas…','var(--gold)'); const files=[]; let badZip=0;
  for(const f of list){ if(!/\.zip$/i.test(f.name)){ files.push(f); continue; } let L=[]; try{ L=await cpUnzip(f); } catch(e){} if(L.length) files.push(...L); else badZip++; }
  const C=cpContracts(), have=new Map(), ask=[]; let add=0, semPdf=0, rep=0, bad=badZip, canc=0, full=0, solto=0;
  const idx=n=>{ if(!have.has(n.cnpj)) have.set(n.cnpj,[]); return have.get(n.cnpj); }; cpNotas().forEach(n=>idx(n).push(n));
  const put=n=>{ if(cpHas(idx(n),n)){ rep++; return; } idx(n).push(n); const m=cpMatch(n,C).m, top=m&&m.x.can?m.x.spaceId:'root'; if(cpPut(top,n)){ add++; if(!m) solto++; } else full++; };
  const pdfs=files.filter(f=>/\.pdf$/i.test(f.name)); // depois dos XMLs: se vierem os dois, vale o XML
  for(const f of files.filter(f=>!pdfs.includes(f))){
    let r; try{ r=f.size>20e6?{notas:[],canc:0}:cpParse(await cpRead(f)); }catch(e){ r={notas:[],canc:0}; }
    canc+=r.canc; if(!r.notas.length&&!r.canc) bad++;
    r.notas.forEach(put);
  }
  for(let i=0;i<pdfs.length;i+=4){
    if(pdfs.length>8) showToast(`Lendo PDF ${i+1} de ${pdfs.length}…`,'var(--gold)');
    const R=await Promise.all(pdfs.slice(i,i+4).map(async f=>{ try{ return f.size>30e6?{bad:true}:await npRead(f,C); }catch(e){ return {off:true}; } }));
    R.forEach((r,j)=>{ if(r.off){ semPdf++; return; } if(r.bad){ bad++; return; } canc+=r.canc||0;
      (r.ok||[]).forEach(n=>put({id:n.id||`${n.cnpj}-${n.n}-${n.dt}`,n:n.n,cnpj:n.cnpj,name:n.name,dt:n.dt,comp:n.comp,v:n.v}));
      (r.ask||[]).forEach(n=>{ if(n.id&&idx(n).some(o=>o.id===n.id)) rep++; else ask.push({file:pdfs[i+j],r:n}); }); });
  }
  if(add) saveData();
  if(S.view==='prejuizo') renderWorkspace(); else goPrejuizo();
  const msg=[add?finPl(add,'nota carregada','notas carregadas'):ask.length?'':'Nenhuma nota nova',ask.length?finPl(ask.length,'nota para você conferir','notas para você conferir'):'',semPdf?`${finPl(semPdf,'PDF não foi lido','PDFs não foram lidos')}: confira a internet`:'',solto?`${solto} sem contrato ligado`:'',rep?`${rep} já ${rep===1?'estava':'estavam'} aqui`:'',canc?finPl(canc,'cancelada ignorada','canceladas ignoradas'):'',bad?`${finPl(bad,'arquivo não é','arquivos não são')} nota fiscal que o Autec consiga ler`:'',full?`${full} acima do limite por fornecedor`:''].filter(Boolean).join(' · ');
  showToast(msg,add&&!bad&&!full&&!semPdf?'var(--green)':'var(--amber)');
  npReview(ask);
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
