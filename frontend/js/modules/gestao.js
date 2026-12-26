/* Autec — Gestão do contrato: aviso prévio, reajuste anual, acompanhamento da renovação
   e documentos do fornecedor com validade. Vale para contratos do Autec e linhas das planilhas. */

const RENEW={negociando:'Em negociação',renovar:'Vai renovar',renovado:'Renovado',encerrar:'Vai encerrar'};
const READJ_INDEX=['IPCA','IGP-M','INPC','IGP-DI','IPC-FIPE','Percentual'];
const BCB_SERIE={'IPCA':433,'IGP-M':189,'INPC':188,'IGP-DI':190,'IPC-FIPE':193};
const VENDOR_DOCS=['CND Federal (Receita e PGFN)','CRF do FGTS','CNDT Trabalhista','CND Estadual','CND Municipal','Seguro','Garantia contratual','Alvará de funcionamento','Outro'];
const VENDOR_LINKS=[
  ['CND Federal','https://solucoes.receita.fazenda.gov.br/Servicos/certidaointernet/PJ/Emitir'],
  ['FGTS','https://consulta-crf.caixa.gov.br/consultacrf/pages/consultaEmpregador.jsf'],
  ['CNDT','https://cndt-certidao.tst.jus.br/inicio.faces'],
];
const isoD=d=>d.toISOString().slice(0,10);
const addDays=(iso,n)=>{ const d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+n); return isoD(d); };
const okIso=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v);
const cnpjKey=v=>String(v||'').replace(/\D/g,'');

// ── aviso prévio ──
/** Data-limite para avisar que não vai renovar (término − dias de aviso). */
function noticeInfo(end,days){
  if(!okIso(end)||!(days>0)) return null;
  const by=addDays(end,-days), d=daysUntil(by);
  return {by,d,days,late:d<0&&daysUntil(end)>=0,txt:d<0?(daysUntil(end)>=0?`Prazo de aviso passou há ${-d} dia${-d===1?'':'s'}`:'Contrato já venceu'):d===0?'Avisar hoje':`Avisar até ${fmtDate(by)} (em ${d} dia${d===1?'':'s'})`};
}

// ── reajuste ──
let IDX=null, IDX_LOADING=null;
/** 14 meses atrás, em dd/mm/aaaa (consulta por período: a de "últimos 12" às vezes volta vazia). */
const bcbStart=()=>{ const d=new Date(); d.setMonth(d.getMonth()-14); return `${String(d.getDate()).padStart(2,'0')}/${String(d.getMonth()+1).padStart(2,'0')}/${d.getFullYear()}`; };
/** Índices acumulados em 12 meses (Banco Central). Guarda por 12 horas no navegador. */
function loadIndices(){
  if(IDX) return Promise.resolve(IDX);
  try{ const c=JSON.parse(LS.getItem('autec_indices')||'null'); if(c&&Date.now()-c.at<12*3600e3){ IDX=c.v; return Promise.resolve(IDX); } }catch(e){}
  if(IDX_LOADING) return IDX_LOADING;
  IDX_LOADING=(async()=>{
    let v=null;
    if(API.online){ try{ v=await API.request('GET','/indices'); }catch(e){} }
    if(!v){
      v={};
      await Promise.all(Object.entries(BCB_SERIE).map(async([k,code])=>{
        try{
          const r=await fetch(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${code}/dados?formato=json&dataInicial=${bcbStart()}`,{cache:'no-store'});
          const a=(await r.json()).slice(-12); if(!Array.isArray(a)||a.length<12) return;
          v[k]={acc12:(a.reduce((m,x)=>m*(1+Number(String(x.valor).replace(',','.'))/100),1)-1)*100,ref:a[a.length-1].data};
        }catch(e){}
      }));
    }
    IDX=v; if(Object.keys(v).length) LS.setItem('autec_indices',JSON.stringify({at:Date.now(),v}));
    IDX_LOADING=null; return v;
  })();
  return IDX_LOADING;
}
/** Próxima data de aniversário (reajuste) a partir do início da vigência. */
function nextAnniversary(start){
  if(!okIso(start)) return null;
  const today=isoD(new Date()), [y,m,d]=start.split('-');
  let yr=Math.max(+y+1,+today.slice(0,4));
  let cand=`${yr}-${m}-${d}`; if(cand<today) cand=`${yr+1}-${m}-${d}`;
  return cand;
}
function readjInfo(index,pct,start,value,end){
  if(!index) return null;
  const at=nextAnniversary(start); if(!at) return {index,at:null};
  if(okIso(end)&&at>end) return {index,at,afterEnd:true};
  const rate=index==='Percentual'?(pct>0?pct:null):(IDX&&IDX[index]?IDX[index].acc12:null);
  return {index,at,d:daysUntil(at),rate,ref:index!=='Percentual'&&IDX&&IDX[index]?IDX[index].ref:null,from:value||0,to:rate!==null&&value?value*(1+rate/100):null};
}

// ── documentos do fornecedor ──
function topFolderOf(fid){ if(!fid||fid==='root') return 'root'; return (getFolderPath(fid)||[])[0]?.id||fid; }
function vendorOf(fid,cnpj){ const k=cnpjKey(cnpj); if(k.length<11) return null; return (DATA.vendors[topFolderOf(fid)]||{})[k]||null; }
function vendorDocStatus(doc){ if(!okIso(doc.valid)) return {cls:'',txt:'Sem validade'}; const d=daysUntil(doc.valid); return d<0?{cls:'late',txt:`Venceu em ${fmtDate(doc.valid)}`,d}:d<=30?{cls:'soon',txt:`Vence em ${d} dia${d===1?'':'s'}`,d}:{cls:'ok',txt:`Válido até ${fmtDate(doc.valid)}`,d}; }

// ── origem dos dados: contrato do Autec ou linha de planilha ──
function shRowKey(sh,row,i){
  const n=shNorm(shGet(sh,row,'numero')); if(n) return 'n:'+n;
  const c=cnpjKey(shGet(sh,row,'cnpj')), f=shNorm(shGet(sh,row,'fornecedor')); if(c||f) return 'c:'+c+'|'+f;
  return 'l:'+((sh.lines||[])[i]??i);
}
/** Lê e grava os dados de gestão num objeto comum, venha de um contrato ou de uma linha. */
function gestaoRef(ref){
  if(ref.file){
    const f=findFile(ref.file); if(!f) return null; const fid=fileFolderId(f.id);
    return {can:canEditFile(f.id),fid,end:effEnd(f),start:f.startDate,value:parseVal(f.value),cnpj:(f.cnpj||[]).map(cnpjKey).filter(x=>x.length>=11).slice(-1)[0]||'',vendorName:(f.parties||[]).filter(p=>p&&p!=='—').slice(-1)[0]||'',
      notice:f.noticeDays||0,noticeFrom:'',autoRenew:f.autoRenew,index:f.readjIndex||'',indexUnread:f.readjIndex===undefined&&!f.aiAt,indexAi:!!f.readjAi,pct:f.readjPct||0,renew:f.renewal||{},
      set(p){ if('notice' in p) f.noticeDays=p.notice||undefined; if('autoRenew' in p) f.autoRenew=p.autoRenew; if('index' in p){ f.readjIndex=p.index||''; delete f.readjAi; } if('pct' in p) f.readjPct=p.pct||undefined; if('renew' in p) f.renewal=p.renew; saveData(); }};
  }
  const cur=shAll().find(x=>x.sh.id===ref.sheet); if(!cur) return null;
  const {sh,fid}=cur, row=sh.rows[ref.row]; if(!row) return null;
  const key=shRowKey(sh,row,ref.row), m=(sh.renew||{})[key]||{};
  const colNotice=parseInt(String(shGet(sh,row,'aviso')).replace(/\D/g,''),10)||0;
  const colIndex=(()=>{ const t=shNorm(shGet(sh,row,'indice')).replace(/\s+/g,''); return t?(READJ_INDEX.find(x=>shNorm(x).replace(/\s+/g,'')===t.replace('igpm','igp-m'))||''):''; })();
  return {can:canEditFolder(fid),fid,end:shDate(shGet(sh,row,'fim')),start:shDate(shGet(sh,row,'inicio')),value:shValue(sh,row).v,cnpj:cnpjKey(shGet(sh,row,'cnpj')),vendorName:shGet(sh,row,'fornecedor'),
    notice:m.notice??colNotice,noticeFrom:m.notice===undefined&&colNotice?'planilha':'',index:m.index??colIndex,pct:m.pct||0,renew:{status:m.status,owner:m.owner,note:m.note,at:m.at},
    set(p){ sh.renew=sh.renew||{}; const o={...(sh.renew[key]||{})};
      if('notice' in p){ if(p.notice) o.notice=p.notice; else delete o.notice; }
      if('index' in p){ if(p.index) o.index=p.index; else delete o.index; }
      if('pct' in p){ if(p.pct) o.pct=p.pct; else delete o.pct; }
      if('renew' in p){ ['status','owner','note','at'].forEach(k=>{ if(p.renew[k]) o[k]=p.renew[k]; else delete o[k]; }); }
      if(Object.keys(o).length) sh.renew[key]=o; else delete sh.renew[key];
      saveData(); }};
}

// ── RESPONSÁVEL: só pessoas da empresa. Digitar serve para buscar na lista ──
/* A lista vem da empresa: o administrador vê todos; os demais recebem os colegas ao digitar 3 letras
   (o servidor não entrega a lista inteira para quem não é administrador). */
const PEOPLE={team:new Map(),at:0,who:null,inp:null,i:-1};
const PEOPLE_ATTR='maxlength="120" autocomplete="off" role="combobox" aria-expanded="false" onfocus="peopleOpen(this)" onclick="peopleOpen(this)" oninput="peopleType(this)" onkeydown="peopleKey(event)" onblur="setTimeout(peopleClose,120)"';
function peopleAll(){
  const m=new Map(), add=(n,e)=>{ n=String(n||'').trim(); if(!n||n==='—') return; const k=norm(n), o=m.get(k); if(!o||(!o[1]&&e)) m.set(k,[n,e||'']); };
  PEOPLE.team.forEach((name,email)=>add(name,email));
  const me=getSession(); if(me) add(me.name,me.email);
  return [...m.values()].sort((a,b)=>a[0].localeCompare(b[0],'pt-BR'));
}
/** Desenha a lista embaixo do campo. Sem q, mostra todos (mesmo com um nome já preenchido). */
function peopleDraw(q){
  const inp=PEOPLE.inp; if(!inp||!inp.isConnected) return peopleClose();
  const t=norm(q||'').trim(), L=peopleAll().filter(([n,e])=>!t||norm(n+' '+e).includes(t)).slice(0,100);
  let box=document.getElementById('peopleMenu');
  if(!box){ box=document.createElement('div'); box.id='peopleMenu'; box.className='pp-menu'; box.setAttribute('role','listbox'); document.body.appendChild(box); }
  PEOPLE.i=-1;
  box.innerHTML=!L.length?`<div class="pp-none">${API.online&&!isAdmin()&&t.length<3?'Digite pelo menos 3 letras do nome':'Ninguém da empresa com esse nome'}</div>`:L.map(([n,e])=>`<div class="pp-opt" role="option" data-n="${esc(n)}" onmousedown="event.preventDefault();peoplePick(this.dataset.n)"><b>${esc(n)}</b>${e?`<small>${esc(e)}</small>`:''}</div>`).join('');
  const r=inp.getBoundingClientRect(), below=innerHeight-r.bottom-12, up=below<160&&r.top>below;
  box.style.cssText=`left:${r.left}px;width:${Math.max(r.width,Math.min(240,innerWidth-r.left-12))}px;max-height:${Math.min(260,up?r.top-12:below)}px;${up?`bottom:${innerHeight-r.top+4}px`:`top:${r.bottom+4}px`}`;
  inp.setAttribute('aria-expanded','true');
}
function peopleClose(){ document.getElementById('peopleMenu')?.remove(); PEOPLE.inp?.setAttribute('aria-expanded','false'); }
function peoplePick(n){ const i=PEOPLE.inp; peopleClose(); if(!i||i.value===n) return; i.value=n; i.dispatchEvent(new Event('change')); }
async function peopleOpen(inp){
  if(inp.disabled||(PEOPLE.inp===inp&&document.getElementById('peopleMenu'))) return;
  PEOPLE.inp=inp; const who=getSession()?.id;
  if(PEOPLE.who!==who){ PEOPLE.who=who; PEOPLE.team=new Map(); PEOPLE.at=0; } // outra conta neste navegador: começa do zero
  peopleDraw();
  if(!API.online||!isAdmin()||Date.now()-PEOPLE.at<60000) return;
  try{ const L=await API.users(); PEOPLE.at=Date.now(); PEOPLE.team=new Map(L.filter(u=>u.active!==false).map(u=>[u.email,u.name])); if(document.activeElement===inp) peopleDraw(); }catch(e){ /* sem a lista, dá para digitar */ }
}
let peopleTimer=null;
function peopleType(inp){
  PEOPLE.inp=inp; peopleDraw(inp.value); const q=inp.value.trim(); clearTimeout(peopleTimer);
  if(!API.online||isAdmin()||q.length<3) return;
  peopleTimer=setTimeout(async()=>{ try{ (await API.directory(q)).forEach(u=>PEOPLE.team.set(u.email,u.name)); if(PEOPLE.inp===inp&&document.activeElement===inp) peopleDraw(inp.value); }catch(e){} },250);
}
function peopleKey(e){
  const O=[...document.querySelectorAll('#peopleMenu .pp-opt')]; if(!O.length){ if(e.key==='ArrowDown') peopleDraw(); return; }
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault(); PEOPLE.i=(PEOPLE.i+(e.key==='ArrowDown'?1:-1)+O.length)%O.length; O.forEach((o,k)=>o.classList.toggle('on',k===PEOPLE.i)); O[PEOPLE.i].scrollIntoView({block:'nearest'}); }
  else if(e.key==='Enter'){ const o=O[PEOPLE.i]||(O.length===1?O[0]:null); if(o){ e.preventDefault(); peoplePick(o.dataset.n); } }
  else if(e.key==='Escape'){ e.stopPropagation(); peopleClose(); }
}
/** Nome válido (como está no cadastro), '' se vazio, ou null se a pessoa não é da empresa. */
async function peopleValid(v){
  v=String(v||'').trim(); if(!v) return '';
  const hit=()=>peopleAll().find(([n,e])=>norm(n)===norm(v)||(e&&norm(e)===norm(v)))?.[0]||null;
  if(hit()||!API.online) return hit();
  try{ (isAdmin()?(await API.users()).filter(u=>u.active!==false):await API.directory(v)).forEach(u=>PEOPLE.team.set(u.email,u.name)); }catch(e){}
  return hit();
}
/** Confere o campo; se o nome não for da empresa, volta ao que estava e avisa. */
async function peopleCheck(inp,prev){
  if(inp.value.trim()===prev) return prev; // já estava salvo (mesmo que a pessoa tenha saído)
  const n=await peopleValid(inp.value);
  if(n===null){ inp.value=prev; showToast('Escolha uma pessoa da empresa na lista','var(--amber)'); return null; }
  inp.value=n; return n;
}
async function gOwner(inp){ const ref=GREF, n=await peopleCheck(inp,gestaoRef(ref)?.renew.owner||''); if(n!==null&&GREF===ref) gSaveRenew({owner:n}); }
document.addEventListener('scroll',e=>{ if(e.target.id!=='peopleMenu') peopleClose(); },true);
function respFieldHtml(f){
  const v=f.responsible&&f.responsible!=='—'?f.responsible:'';
  return `<div class="cd-section"><div class="cd-section-title">Responsável pelo contrato</div>
    <input class="modal-input" id="dr_resp" style="margin:0" aria-label="Responsável pelo contrato" placeholder="Clique para escolher ou digite para buscar" value="${esc(v)}" ${PEOPLE_ATTR} onchange="respSave('${f.id}',this)"></div>`;
}
async function respSave(id,inp){
  const f=findFile(id); if(!f||!canEditFile(id)) return;
  const prev=f.responsible&&f.responsible!=='—'?f.responsible:'', name=await peopleCheck(inp,prev); if(name===null||name===prev) return;
  f.responsible=name||'—'; saveData(); gAfter();
  const h=document.getElementById('drRespTop'); if(h) h.textContent=f.responsible;
  showToast(name?'Responsável salvo':'Responsável retirado','var(--green)');
}

// ── bloco "Gestão do contrato" (detalhe do contrato e ficha da planilha) ──
let GREF=null;
/** Cartão do reajuste. No contrato fica logo abaixo da Vigência; na linha da planilha, dentro da gestão. */
function readjHtml(ref){
  const g=gestaoRef(ref); if(!g) return '';
  GREF=ref; const dis=g.can?'':'disabled', r=readjInfo(g.index,g.pct,g.start,g.value,g.end);
  if(!IDX&&g.index&&READJ_INDEX.includes(g.index)&&g.index!=='Percentual') loadIndices().then(()=>gRefresh());
  return `<div class="gs-card" id="gsReadj">
      <div class="gs-h"><strong>Reajuste anual</strong>${r&&r.at&&!r.afterEnd?`<span class="gs-badge ${r.d<=30?'soon':'ok'}">Próximo em ${fmtDate(r.at)}</span>`:''}</div>
      <div class="gs-row">
        <label>Índice <select ${dis} onchange="gSave({index:this.value})">${g.indexUnread?'<option value="" selected disabled>Ainda não lido</option>':''}<option value="">${ref.file?'Sem reajuste':'Não informado'}</option>${g.index&&!READJ_INDEX.includes(g.index)?`<option selected>${esc(g.index)}</option>`:''}${READJ_INDEX.map(x=>`<option ${g.index===x?'selected':''}>${x}</option>`).join('')}</select></label>
        ${g.index==='Percentual'?`<label><input type="number" min="0" step="0.01" value="${g.pct||''}" ${dis} onchange="gSave({pct:Math.max(0,Number(this.value)||0)})"> % ao ano</label>`:''}
      </div>
      ${g.indexUnread?'<p class="gs-note">A leitura da IA preenche este campo. Enquanto ela estiver desligada, dá para escolher aqui.</p>':g.indexAi?'<p class="gs-note">Preenchido pela leitura da IA.</p>':''}
      ${g.index&&!READJ_INDEX.includes(g.index)?`<p class="gs-note">O Autec não calcula a estimativa deste índice.</p>`:r?(r.afterEnd?`<p class="gs-note">O próximo aniversário (${fmtDate(r.at)}) é depois do término do contrato.</p>`
        :!r.at?`<p class="gs-note">Informe a data de início para calcular o aniversário.</p>`
        :r.rate===null?`<p class="gs-note">${g.index==='Percentual'?'Informe o percentual.':'Buscando o índice no Banco Central… se não carregar, escolha "Percentual" e informe o valor.'}</p>`
        :`<div class="gs-calc"><span>${g.index==='Percentual'?'Percentual':`${g.index} em 12 meses${r.ref?` (até ${r.ref.slice(3)})`:''}`}: <strong>${r.rate.toLocaleString('pt-BR',{maximumFractionDigits:2})}%</strong></span>${r.to?`<span>${brl(r.from)} → <strong>${brl(r.to)}</strong>/mês <em>+${brl(r.to-r.from)}</em></span>`:''}</div>
          <p class="gs-note">Estimativa com o índice acumulado mais recente. O valor final depende do índice do mês do aniversário.</p>`):''}
    </div>`;
}
function gestaoHtml(ref){
  const g=gestaoRef(ref); if(!g) return '';
  GREF=ref; const dis=g.can?'':'disabled';
  const n=noticeInfo(g.end,g.notice);
  const v=vendorOf(g.fid,g.cnpj), docs=(v?.docs||[]).slice().sort((a,b)=>String(a.valid||'9').localeCompare(String(b.valid||'9')));
  const me=getSession()?.name||'';
  return `<section class="gs" id="gsBox">
    <h3 class="gs-t">Gestão do contrato</h3>

    <div class="gs-card">
      <div class="gs-h"><strong>Aviso prévio</strong>${n?`<span class="gs-badge ${n.late?'late':n.d<=30?'soon':'ok'}">${n.txt}</span>`:''}</div>
      <div class="gs-row">
        <label>Avisar com <input type="number" min="0" max="3650" value="${g.notice||''}" placeholder="—" ${dis} onchange="gSave({notice:Math.max(0,parseInt(this.value,10)||0)})"> dias de antecedência</label>
        ${ref.file?`<label class="gs-chk"><input type="checkbox" ${g.autoRenew?'checked':''} ${dis} onchange="gSave({autoRenew:this.checked})"> Renova sozinho se ninguém avisar</label>`:''}
      </div>
      <p class="gs-note">${g.noticeFrom?'Prazo lido da planilha. ':''}${!g.end?'Sem data de término: o aviso vale para quando houver término.':g.autoRenew||n?'Se ninguém avisar até a data, o contrato pode continuar valendo por mais um período.':'Muitos contratos exigem aviso antes do término para não renovar. Confira a cláusula de vigência.'}</p>
    </div>

    ${ref.file?'':readjHtml(ref)}

    <div class="gs-card">
      <div class="gs-h"><strong>Renovação</strong>${g.renew.status?`<span class="gs-badge info">${RENEW[g.renew.status]}${g.renew.owner?` · ${esc(g.renew.owner)}`:''}</span>`:''}</div>
      <div class="gs-row">
        <label>Situação <select ${dis} onchange="gSaveRenew({status:this.value})"><option value="">Ninguém cuidando</option>${Object.entries(RENEW).map(([k,l])=>`<option value="${k}" ${g.renew.status===k?'selected':''}>${l}</option>`).join('')}</select></label>
        <label>Responsável <input value="${esc(g.renew.owner||'')}" placeholder="Buscar pessoa" ${PEOPLE_ATTR} ${dis} onchange="gOwner(this)"></label>
        ${g.can&&me&&g.renew.owner!==me?`<button class="gs-btn" onclick="gSaveRenew({owner:'${esc(me).replace(/'/g,"\\'")}',status:'${g.renew.status||'negociando'}'})">Eu cuido</button>`:''}
      </div>
      <input class="gs-in" value="${esc(g.renew.note||'')}" placeholder="Anotação (ex.: proposta pedida em 10/12)" ${dis} onchange="gSaveRenew({note:this.value.trim()})">
      ${g.renew.at?`<p class="gs-note">Atualizado em ${fmtDate(g.renew.at.slice(0,10))}.</p>`:''}
    </div>

    <div class="gs-card">
      <div class="gs-h"><strong>Documentos do fornecedor</strong>${g.cnpj?`<span class="gs-sub">${esc(g.vendorName||'')} · CNPJ ${g.cnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,'$1.$2.$3/$4-$5')}</span>`:''}</div>
      ${!g.cnpj?'<p class="gs-note">Sem CNPJ do fornecedor. Os documentos ficam ligados ao CNPJ, valendo para todos os contratos dele.</p>':`
      ${docs.length?`<div class="gs-docs">${docs.map(d=>{ const s=vendorDocStatus(d); return `<div class="gs-doc"><span class="gs-doc-n">${esc(d.type)}${d.note?`<small>${esc(d.note)}</small>`:''}</span><span class="gs-badge ${s.cls}">${s.txt}</span>${g.can?`<button class="gs-x" title="Remover" onclick="gDocDel('${d.id}')">×</button>`:''}</div>`; }).join('')}</div>`:'<p class="gs-note">Nenhum documento cadastrado. Certidões negativas costumam valer de 30 a 180 dias.</p>'}
      ${g.can?`<div class="gs-row gs-add"><select id="gsDocT">${VENDOR_DOCS.map(t=>`<option>${t}</option>`).join('')}</select><input type="date" id="gsDocV" title="Validade"><input id="gsDocN" placeholder="Observação (opcional)"><button class="gs-btn" onclick="gDocAdd()">Adicionar</button></div>`:''}
      <p class="gs-note">Emitir: ${VENDOR_LINKS.map(([l,u])=>`<a href="${u}" target="_blank" rel="noopener noreferrer">${l}</a>`).join(' · ')}</p>`}
    </div>
  </section>`;
}
function gRefresh(){
  if(!GREF) return; // a ficha do contrato continua na página depois de fechada: procura só na que está em uso
  const root=document.getElementById(GREF.file?'drawerBody':'shDetail'), box=root?.querySelector('#gsBox'); if(!box) return;
  const sc=box.closest('.shd-body,#drawerBody,.drawer-body'); const y=sc?sc.scrollTop:0;
  box.outerHTML=gestaoHtml(GREF); if(GREF.file){ const rj=root.querySelector('#gsReadj'); if(rj) rj.outerHTML=readjHtml(GREF); }
  if(sc) sc.scrollTop=y;
}
function gSave(p){ const g=gestaoRef(GREF); if(!g||!g.can) return; g.set(p); gRefresh(); gAfter(); }
function gSaveRenew(p){ const g=gestaoRef(GREF); if(!g||!g.can) return; const r={...g.renew,...p,at:new Date().toISOString()}; if(!r.status&&!r.owner&&!r.note) g.set({renew:{}}); else g.set({renew:r}); gRefresh(); gAfter(); }
/** Atualiza a tela de fundo (listas, números) sem fechar o detalhe aberto. */
function gAfter(){ if(document.getElementById('shDetail')||document.getElementById('drawer')?.classList.contains('open')){ const y=document.querySelector('.workspace')?.scrollTop||0; renderWorkspace(); const w=document.querySelector('.workspace'); if(w) w.scrollTop=y; } }
function gDocAdd(){
  const g=gestaoRef(GREF); if(!g||!g.can||!g.cnpj) return;
  const type=document.getElementById('gsDocT').value, valid=document.getElementById('gsDocV').value, note=document.getElementById('gsDocN').value.trim();
  if(!valid){ showToast('Informe a validade do documento','var(--amber)'); return; }
  const top=topFolderOf(g.fid); DATA.vendors[top]=DATA.vendors[top]||{};
  const v=DATA.vendors[top][g.cnpj]=DATA.vendors[top][g.cnpj]||{name:g.vendorName||undefined,docs:[]};
  v.docs=v.docs.filter(d=>d.type!==type||type==='Outro'); // a versão nova substitui a antiga do mesmo tipo
  v.docs.push({id:'vd_'+Date.now().toString(36),type,valid,note:note||undefined});
  saveData(); gRefresh(); gAfter(); showToast('Documento cadastrado');
}
function gDocDel(id){
  const g=gestaoRef(GREF); if(!g||!g.can) return; const v=vendorOf(g.fid,g.cnpj); if(!v) return;
  v.docs=v.docs.filter(d=>d.id!==id); if(!v.docs.length&&!v.notas?.length) delete DATA.vendors[topFolderOf(g.fid)][g.cnpj];
  saveData(); gRefresh(); gAfter();
}

// ── próximas ações (tela inicial e avisos) ──
/** Avisos prévios, reajustes e documentos que vencem nos próximos `days` dias (e os atrasados). */
function gestaoActions(days=30){
  const out=[];
  const push=(kind,date,title,sub,go)=>{ const d=daysUntil(date); if(d===null||d>days||d<-30) return; out.push({kind,date,d,title,sub,go}); };
  const seen=new Set();
  const handle=(ref,name,space,go,status)=>{
    const g=gestaoRef(ref); if(!g) return;
    if(status!=='encerrado'){
      const n=noticeInfo(g.end,g.notice); if(n&&daysUntil(g.end)>=0) push('aviso',n.by,`Avisar até ${fmtDate(n.by)}: ${name}`,`${space} · aviso de ${g.notice} dias${g.renew.status?` · ${RENEW[g.renew.status]}`:''}`,go);
      const r=readjInfo(g.index,g.pct,g.start,g.value,g.end); if(r&&r.at&&!r.afterEnd) push('reajuste',r.at,`Reajuste ${r.index}: ${name}`,`${space}${r.to?` · ${brl(r.from)} → ${brl(r.to)}`:''}`,go);
    }
    const key=topFolderOf(g.fid)+'|'+g.cnpj;
    if(g.cnpj&&!seen.has(key)&&status!=='encerrado'){ seen.add(key); (vendorOf(g.fid,g.cnpj)?.docs||[]).forEach(doc=>{ if(okIso(doc.valid)) push('doc',doc.valid,`${doc.type}: ${g.vendorName||name}`,`${space} · documento do fornecedor`,go); }); }
  };
  portfolio().forEach(r=>{ if(r.g==='encerrado') return; handle({file:r.f.id},r.f.name,r.unit.name,`selectFile('${r.f.id}')`,r.g); });
  shAll().forEach(({sh,fid})=>{ const {links}=shCheck(sh,fid); sh.rows.forEach((row,i)=>{ if(links[i]) return; const st=shRowStatus(sh,row,fid); const nm=shGet(sh,row,'fornecedor')||shGet(sh,row,'objeto')||shGet(sh,row,'numero'); handle({sheet:sh.id,row:i},nm,`${shFolderName(fid)} · planilha ${sh.name}`,`shOpenRow('${sh.id}',${i})`,st); }); });
  return out.sort((a,b)=>a.date.localeCompare(b.date));
}
const G_KIND={aviso:'Aviso prévio',reajuste:'Reajuste',doc:'Documento',pag:'Pagamento'};
function gestaoPanel(){
  const list=[...gestaoActions(60),...(typeof pagActions==='function'?pagActions(7):[])].sort((a,b)=>a.date.localeCompare(b.date));
  if(!list.length) return '';
  const more=(S.gaMore||0)+6;
  return `<section class="db-panel ga-panel">
    <header class="db-panel-head"><div><h2>Próximas ações</h2><div class="sh-muted">Pagamentos, avisos prévios, reajustes e documentos de fornecedor.</div></div></header>
    <div class="db-list">${list.slice(0,more).map(x=>`<button class="db-row" onclick="${x.go}">
      <span class="ga-kind ${x.kind}">${G_KIND[x.kind]}</span>
      <span class="db-row-main"><span class="db-row-name">${esc(x.title)}</span><span class="db-row-sub">${esc(x.sub)}</span></span>
      <span class="db-row-side"><span class="db-when ${x.d<0?'late':x.d<=15?'soon':''}">${x.d<0?`Atrasado ${-x.d} dia${-x.d===1?'':'s'}`:x.d===0?'Hoje':`Em ${x.d} dia${x.d===1?'':'s'}`}</span><span class="db-row-sub">${fmtDate(x.date)}</span></span>
    </button>`).join('')}</div>
    ${list.length>more?`<button class="sh-more" onclick="S.gaMore=${more};renderWorkspace()">Mostrar mais ${Math.min(6,list.length-more)} de ${list.length-more}</button>`:''}
  </section>`;
}
