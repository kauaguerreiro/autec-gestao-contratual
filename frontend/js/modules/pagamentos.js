/* Autec — Calendário de pagamentos do contrato.
   As parcelas saem do próprio contrato: valor mensal, dia do pagamento, início e término
   (com aditivos e distrato ligados). A pessoa só marca o que foi pago.
   Guardado no contrato principal: f.payments = { 'AAAA-MM': {paid, at, amount, nf, note} }. */

const PAG_MAX=240;
/** Início padrão do controle: parcelas antes disso não contam como atraso (ninguém lançou o passado).
   Cada contrato pode começar antes (f.payFrom = 'AAAA-MM'). */
const PAG_DESDE='2026-12';
const pagFrom=f=>/^\d{4}-\d{2}$/.test(f.payFrom||'')?f.payFrom:PAG_DESDE;
const pad2=n=>String(n).padStart(2,'0');
const lastDay=(y,m)=>new Date(Date.UTC(y,m,0)).getUTCDate(); // m = 1..12
/** Dia do vencimento no mês: número fixo, "Nº dia útil" ou, sem regra, o dia do início. */
function pagDueDate(y,m,rule,startDay){
  const r=String(rule||'').trim().toLowerCase();
  const util=r.match(/(\d{1,2})\s*[ºo°]?\s*dia\s*[uú]til/);
  if(util){ let n=+util[1], d=0; for(let day=1;day<=lastDay(y,m);day++){ const wd=new Date(Date.UTC(y,m-1,day)).getUTCDay(); if(wd!==0&&wd!==6&&++d===n) return `${y}-${pad2(m)}-${pad2(day)}`; } }
  const fixed=r.match(/^(?:dia\s*)?(\d{1,2})$/);
  const day=fixed?Math.min(Math.max(+fixed[1],1),31):(startDay||1);
  return `${y}-${pad2(m)}-${pad2(Math.min(day,lastDay(y,m)))}`;
}
/** Parcelas previstas do contrato (principal + aditivos ligados), uma por mês. */
function pagSchedule(root,hzIso){ // hzIso: até onde projetar contrato sem término (padrão: 12 meses)
  const docs=chainOf(root);
  const okD=d=>d&&d!=='—'&&/^\d{4}-\d{2}-\d{2}$/.test(d);
  const start=okD(root.startDate)?root.startDate:null; if(!start) return {err:'Informe a data de início do contrato para montar as parcelas.'};
  // valor vigente em cada data: o do último documento (principal/aditivo) que começou até ela
  const steps=docs.filter(d=>d.contractType!=='Distrato'&&parseVal(d.value)>0&&!/único/i.test(d.value||''))
    .map(d=>({from:okD(d.startDate)?d.startDate:start,v:parseVal(d.value),doc:d})).sort((a,b)=>a.from.localeCompare(b.from));
  if(!steps.length) return {err:/único/i.test(root.value||'')?'Pagamento único: não há parcelas mensais.':'Informe o valor mensal do contrato para montar as parcelas.'};
  const dist=docs.find(d=>d.contractType==='Distrato');
  let end=effEnd(root); end=okD(end)?end:null;
  if(dist&&okD(dist.startDate)&&(!end||dist.startDate<end)) end=dist.startDate;
  const horizon=new Date(); horizon.setMonth(horizon.getMonth()+12); const hz=hzIso||horizon.toISOString().slice(0,10), maxN=hzIso?1200:PAG_MAX;
  const until=end||hz; // prazo indeterminado: mostra até 12 meses à frente
  const rule=docs.slice().reverse().find(d=>d.payDay&&d.payDay!=='—')?.payDay||'';
  const out=[]; let [y,m]=start.split('-').map(Number); const sd=+start.slice(8,10);
  while(out.length<maxN){
    const due=pagDueDate(y,m,rule,sd);
    if(due>until) break;
    if(due>=start){ const st=steps.filter(s=>s.from<=due).pop()||steps[0]; out.push({key:`${y}-${pad2(m)}`,due,v:st.v,aditivo:st.doc.contractType==='Aditivo'?st.doc:null}); }
    m++; if(m>12){m=1;y++;}
  }
  return {list:out,rule,indet:!end,dist};
}
function pagStatus(p,rec,from){ if(rec?.paid) return 'pago'; if(p.key<from) return 'antes'; const d=daysUntil(p.due); return d<0?'atrasado':d<=7?'proximo':'aberto'; }
const PAG_LBL={pago:'Pago',atrasado:'Atrasado',proximo:'Vence logo',aberto:'A vencer',antes:'Antes do controle'};

let PAG_OPEN=null, PAG_ALL=false;
function pagHtml(f){
  if(f.contractType!=='Principal') return '';
  const s=pagSchedule(f), can=canEditFile(f.id), rec=f.payments||{};
  const rec_=typeof finFileSide==='function'&&finFileSide(f)==='in', lbl=k=>k==='pago'&&rec_?'Recebido':PAG_LBL[k]; // contrato a receber
  if(s.err) return `<div class="cd-section" id="pagBox"><div class="cd-section-title">${rec_?'Recebimentos':'Pagamentos'}</div><p class="pg-empty">${s.err}</p></div>`;
  const from=pagFrom(f);
  const L=s.list.map(p=>({...p,r:rec[p.key],st:pagStatus(p,rec[p.key],from)}));
  const today=new Date().toISOString().slice(0,10);
  const devido=L.filter(p=>p.due<=today&&(p.key>=from||p.r?.paid)), pago=L.filter(p=>p.r?.paid);
  const antes=L.filter(p=>p.st==='antes');
  const atras=L.filter(p=>p.st==='atrasado'), prox=L.find(p=>!p.r?.paid&&p.due>=today);
  const totalPago=pago.reduce((t,p)=>t+(p.r.amount??p.v),0), totalPrev=L.reduce((t,p)=>t+p.v,0);
  const diff=pago.filter(p=>p.r.amount!=null&&Math.abs(p.r.amount-p.v)>0.009);
  // por padrão: atrasadas + 3 últimas pagas + 3 próximas
  let shown=L;
  if(!PAG_ALL&&(L.length>8||antes.length)){ const keep=new Set([...atras.map(p=>p.key),...pago.slice(-3).map(p=>p.key),...L.filter(p=>p.due>=today&&!p.r?.paid).slice(0,3).map(p=>p.key)]); shown=L.filter(p=>keep.has(p.key)); }
  const row=p=>{
    const open=PAG_OPEN===p.key&&can;
    return `<div class="pg-row ${p.st}">
      <span class="pg-mes">${fmtDate(p.due)}</span>
      <span class="pg-val">${brl(p.r?.paid&&p.r.amount!=null?p.r.amount:p.v)}${p.r?.paid&&p.r.amount!=null&&Math.abs(p.r.amount-p.v)>0.009?`<small title="Previsto ${brl(p.v)}">previsto ${brl(p.v)}</small>`:''}${p.aditivo&&!p.r?.paid?`<small>valor do aditivo</small>`:''}</span>
      <span class="pg-st"><span class="pg-badge ${p.st}">${lbl(p.st)}${p.st==='atrasado'?` ${-daysUntil(p.due)}d`:''}</span>${p.r?.paid?`<small>${p.r.at?`em ${fmtDate(p.r.at)}`:''}${p.r.nf?` · NF ${esc(p.r.nf)}`:''}</small>`:''}</span>
      ${can?(p.r?.paid?`<button class="pg-act" onclick="pagUndo('${f.id}','${p.key}')" title="Desfazer">Desfazer</button>`:`<button class="pg-act pri" onclick="pagOpen('${p.key}')">${rec_?'Marcar recebido':'Marcar pago'}</button>`):''}
      ${open?`<div class="pg-form">
        <label>${rec_?'Recebido em':'Pago em'} <input type="date" id="pgAt" value="${today<p.due?today:p.due}"></label>
        <label>Valor <input id="pgAmt" inputmode="decimal" value="${p.v.toLocaleString('pt-BR',{minimumFractionDigits:2})}"></label>
        <label>Nota fiscal <input id="pgNf" maxlength="40" placeholder="Nº (opcional)"></label>
        <button class="gs-btn" onclick="pagSave('${f.id}','${p.key}')">Salvar</button><button class="pg-act" onclick="pagOpen(null)">Cancelar</button></div>`:''}
    </div>`;
  };
  return `<div class="cd-section" id="pagBox">
    <div class="cd-section-title">${rec_?'Recebimentos':'Pagamentos'}</div>
    <div class="pg-sum">
      <div><span>${rec_?'Recebido':'Pago'}</span><b>${brl(totalPago)}</b><small>${pago.length} de ${devido.length} parcela${devido.length===1?'':'s'} até hoje</small></div>
      <div class="${atras.length?'bad':''}"><span>Em atraso</span><b>${atras.length?brl(atras.reduce((t,p)=>t+p.v,0)):'Nada'}</b><small>${atras.length?`${atras.length} parcela${atras.length===1?'':'s'}`:'tudo em dia'}</small></div>
      <div><span>Próxima</span><b>${prox?brl(prox.v):'—'}</b><small>${prox?fmtDate(prox.due):s.indet?'':'contrato no fim'}</small></div>
    </div>
    <div class="pg-list">${shown.map(row).join('')}</div>
    ${antes.length?`<p class="pg-note">${antes.length} parcela${antes.length===1?'':'s'} antes de ${pagMes(from)} não ${antes.length===1?'conta':'contam'} como atraso, porque o controle começa nesse mês.${can?` <label class="pg-from">Controlar desde <select onchange="pagSetFrom('${f.id}',this.value)">${pagMonths(L,from).map(([k,l])=>`<option value="${k}" ${k===from?'selected':''}>${l}</option>`).join('')}</select></label>`:''}</p>`:''}
    ${L.length>shown.length||PAG_ALL&&L.length>8?`<button class="sh-more" onclick="PAG_ALL=${!PAG_ALL};pagRefresh('${f.id}')">${PAG_ALL?'Mostrar menos':`Ver todas as ${L.length} parcelas`}</button>`:''}
    <p class="pg-note">${L.length} parcela${L.length===1?'':'s'} de ${fmtDate(L[0]?.due||f.startDate)} a ${fmtDate(L[L.length-1]?.due||f.startDate)}${s.indet?' (prazo indeterminado: mostrando até 12 meses à frente)':''} · total previsto ${brl(totalPrev)}${s.rule?` · vencimento: ${/^\d+$/.test(s.rule)?'dia '+esc(s.rule):esc(s.rule)}`:' · sem dia de pagamento no contrato: usando o dia do início'}${s.dist?' · encerra no distrato':''}${diff.length?` · ${diff.length} pagamento${diff.length===1?'':'s'} com valor diferente do previsto`:''}.</p>
  </div>`;
}
function pagRefresh(id){
  const box=document.getElementById('pagBox'), f=findFile(id); if(!box||!f) return;
  const sc=document.getElementById('drawerBody'); const y=sc?sc.scrollTop:0;
  box.outerHTML=pagHtml(f); if(sc) sc.scrollTop=y;
}
function pagOpen(key){ PAG_OPEN=key; const id=S.file&&chainRoot(findFile(S.file)).id; if(id) pagRefresh(id); setTimeout(()=>document.getElementById('pgAt')?.focus(),20); }
function pagSave(id,key){
  const f=findFile(id); if(!f||!canEditFile(id)) return;
  const at=document.getElementById('pgAt')?.value||new Date().toISOString().slice(0,10);
  const raw=(document.getElementById('pgAmt')?.value||'').trim();
  const amount=raw?parseVal('R$ '+raw):null;
  const nf=(document.getElementById('pgNf')?.value||'').trim();
  f.payments=f.payments||{}; f.payments[key]={paid:true,at,amount:amount>0?amount:undefined,nf:nf||undefined};
  PAG_OPEN=null; saveData(); pagRefresh(id); refreshAll(); showToast('Pagamento registrado','var(--green)');
}
function pagUndo(id,key){
  const f=findFile(id); if(!f||!canEditFile(id)||!f.payments) return;
  delete f.payments[key]; if(!Object.keys(f.payments).length) delete f.payments;
  saveData(); pagRefresh(id); refreshAll();
}
const PAG_MESES=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
const pagMes=k=>`${PAG_MESES[+k.slice(5,7)-1]}/${k.slice(0,4)}`;
/** Meses que podem ser o início do controle: do 1º mês do contrato até o padrão (ou o atual, se for depois). */
function pagMonths(L,from){ const keys=[...new Set([...L.map(p=>p.key).filter(k=>k<=PAG_DESDE),from])].sort(); return keys.map(k=>[k,pagMes(k)]); }
function pagSetFrom(id,k){ const f=findFile(id); if(!f||!canEditFile(id)) return; if(k===PAG_DESDE) delete f.payFrom; else f.payFrom=k; saveData(); pagRefresh(id); refreshAll(); }
/** Parcelas em atraso ou vencendo nos próximos `days` dias (para a tela inicial). */
function pagActions(days=7){
  const out=[];
  portfolio().forEach(r=>{ if(r.g==='encerrado'||r.f.contractType!=='Principal') return;
    const s=pagSchedule(r.f); if(s.err) return;
    const from=pagFrom(r.f);
    const due=s.list.filter(p=>!r.f.payments?.[p.key]?.paid&&p.key>=from).map(p=>({...p,d:daysUntil(p.due)})).filter(p=>p.d!==null&&p.d<=days);
    if(!due.length) return;
    // uma linha por contrato: a parcela mais antiga em aberto dá a data
    const late=due.filter(p=>p.d<0), first=due[0], tot=due.reduce((t,p)=>t+p.v,0);
    const inn=typeof finFileSide==='function'&&finFileSide(r.f)==='in';
    out.push({kind:'pag',date:first.due,d:first.d,title:late.length>1?`${late.length} ${inn?'recebimentos':'pagamentos'} em atraso (${brl(late.reduce((t,p)=>t+p.v,0))}): ${r.f.name}`:`${inn?'Recebimento':'Pagamento'} de ${brl(first.v)}: ${r.f.name}`,
      sub:`${r.unit.name} · ${due.length>1?`${due.length} parcelas em aberto, ${brl(tot)}`:`parcela de ${fmtDate(first.due)}`}`,go:`selectFile('${r.f.id}')`});
  });
  return out;
}
