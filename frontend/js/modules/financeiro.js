/* Autec — Financeiro: fluxo de caixa dos contratos (entradas e saídas por mês e por ano).
   Tudo sai do que já está cadastrado: valor, vigência, aditivos, distrato e pagamentos marcados.
   Lado do contrato ('out' = pagar, 'in' = receber), do mais específico ao mais geral:
     1) marcado no contrato (f.flow) ou na linha da planilha (sh.flows[chave]);
     2) coluna "Pagar ou receber" da planilha;
     3) regra do espaço (DATA.vendors[espaço]._fin.name, que já é gravado por espaço em todos os modos);
     4) padrão: pagar. */

const FIN_LBL={out:'Pagar',in:'Receber'};
const FIN_ST={ativo:'Ativos',vencendo:'A vencer',vencido:'Vencidos',encerrado:'Encerrados',naolido:'Sem leitura'};
const FIN_COL={ativo:'var(--d-ok)',vencendo:'var(--d-soon)',vencido:'var(--d-late)',encerrado:'var(--d-closed)',naolido:'var(--d-unread)'};
const finIso=d=>/^\d{4}-\d{2}-\d{2}$/.test(d||'');
const finBrl=n=>Math.abs(n)<0.005?'—':(n<0?'−':'')+brl(Math.abs(n));
const finShort=n=>Math.abs(n)<0.005?'R$ 0':(n<0?'−':'')+brlShort(Math.abs(n));
const finSum=(a,fn)=>a.reduce((t,x)=>t+fn(x),0);
const finPl=(n,s,p)=>`${n} ${n===1?s:p}`;

// ── lado do contrato ──
function finSpaceSide(top){ return DATA.vendors[top]?._fin?.name==='in'?'in':'out'; }
function finFileSide(f){ const r=chainRoot(f); return r.flow==='in'||r.flow==='out'?r.flow:finSpaceSide(topFolderOf(fileFolderId(r.id))); }
function finColSide(sh,row){ const t=shNorm(shGet(sh,row,'lado')); return /\b(receber|receita|entrada|credito)\b/.test(t)?'in':/\b(pagar|despesa|saida|debito)\b/.test(t)?'out':null; }
function finRowSide(sh,row,i,top){ return (sh.flows||{})[shRowKey(sh,row,i)]||finColSide(sh,row)||finSpaceSide(top); }

// ── contas ──
/** Até onde projetar contrato sem data de término. */
const finHorizon=()=>`${new Date().getFullYear()+5}-12-31`;
/** Contratos do Autec e linhas de planilha sem contrato ligado, com as parcelas de cada um. */
function finItems(){
  const today=todayISO(), hz=finHorizon(), out=[];
  portfolio().forEach(r=>{
    const f=r.f, docs=chainOf(f), once=d=>/único/i.test(d.value||'');
    const s=r.s==='expiring'?'vencendo':r.g;
    const steps=docs.filter(d=>d.contractType!=='Distrato'&&parseVal(d.value)>0);
    const cur=steps.filter(d=>!once(d)).map(d=>({from:finIso(d.startDate)?d.startDate:'',v:parseVal(d.value)})).sort((a,b)=>a.from.localeCompare(b.from));
    const mv=cur.length?(cur.filter(x=>x.from<=today).pop()||cur[0]).v:0;
    const sc=pagSchedule(f,hz), from=pagFrom(f), rec=f.payments||{};
    let ev=sc.err?[]:sc.list.map(p=>({key:p.key,due:p.due,prev:p.v,paid:rec[p.key]?.paid?(rec[p.key].amount??p.v):null,late:pagStatus(p,rec[p.key],from)==='atrasado'}));
    // pagamento único: entra uma vez, na data do documento
    steps.filter(once).forEach(d=>{ const dt=finIso(d.startDate)?d.startDate:finIso(f.startDate)?f.startDate:null; if(dt) ev.push({key:dt.slice(0,7),due:dt,prev:parseVal(d.value),paid:null,late:false,once:true}); });
    // encerrado sem a data do distrato: não projeta para a frente
    const dist=docs.find(d=>d.contractType==='Distrato');
    if(s==='encerrado'&&!(dist&&finIso(dist.startDate))) ev=ev.filter(e=>e.due<=today||e.paid!=null);
    const party=(f.parties||[]).filter(p=>p&&p!=='—').slice(-1)[0]||'';
    out.push({k:'f:'+f.id,o:'autec',f,name:f.name,party,cnpj:(f.cnpj||[]).map(cnpjKey).join(' '),space:r.unit.name,spaceId:r.unit.id,s,side:finFileSide(f),mv,
      start:finIso(f.startDate)?f.startDate:null,end:finIso(r.end)?r.end:null,ev,can:canEditFile(f.id),go:`selectFile('${f.id}')`,
      why:ev.length?'':!steps.length?(s==='naolido'?'Ainda sem leitura e sem valor':'Sem valor'):!finIso(f.startDate)?'Sem data de início':'Datas não formam nenhuma parcela'});
  });
  shAll().forEach(({sh,fid})=>{
    const {links}=shCheck(sh,fid), top=(getFolderPath(fid)||[])[0]||{id:fid,name:shFolderName(fid)};
    sh.rows.forEach((row,i)=>{
      if(links[i]) return; // já entra como contrato do Autec
      const st0=shRowStatus(sh,row,fid), s=st0==='semprazo'?'ativo':st0, v=shValue(sh,row);
      const ini=shDate(shGet(sh,row,'inicio')), fim=shDate(shGet(sh,row,'fim'));
      const n=shGet(sh,row,'numero'), nm=shGet(sh,row,'fornecedor')||shGet(sh,row,'objeto')||n||'Contrato da planilha';
      const why=!(v.v>0)?'Sem valor':!ini?'Sem data de início':s==='encerrado'&&(!fim||fim>today)?'Encerrado sem a data em que terminou':'';
      const ev=[];
      if(!why){ let [y,m]=ini.split('-').map(Number); const sd=+ini.slice(8,10), until=fim||hz;
        for(let g=0;g<1200;g++){ const due=pagDueDate(y,m,'',sd); if(due>until) break;
          if(due>=ini) ev.push({key:due.slice(0,7),due,prev:v.aditivo&&v.desde&&due<v.desde&&v.original>0?v.original:v.v,paid:null,late:false});
          m++; if(m>12){m=1;y++;} } }
      out.push({k:`s:${sh.id}:${i}`,o:'planilha',sh,row,i,name:n&&nm!==n?`${n} · ${nm}`:nm,party:shGet(sh,row,'fornecedor'),cnpj:cnpjKey(shGet(sh,row,'cnpj')),space:top.name,spaceId:top.id,s,
        side:finRowSide(sh,row,i,top.id),mv:v.v,start:ini,end:fim,ev,can:canEditFolder(fid),go:`shOpenRow('${sh.id}',${i})`,why:why||(ev.length?'':'Datas não formam nenhuma parcela')});
    });
  });
  return out;
}
const finState=()=>S.fin=S.fin||{mode:'mes',year:new Date().getFullYear(),space:'',side:'',grp:'party'};
/** Tudo o que a tela e a planilha mostram, já com os filtros aplicados. */
function finReport(){
  const F=finState(), all=finItems(), today=todayISO(), Y=new Date().getFullYear();
  const spaces=[...new Map(all.map(x=>[x.spaceId,x.space])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'pt-BR',{numeric:true}));
  if(F.space&&!spaces.some(s=>s[0]===F.space)) F.space='';
  const items=all.filter(x=>(!F.space||x.spaceId===F.space)&&(!F.side||x.side===F.side));
  const mk=(key,lbl,now)=>({key,lbl,now,in:0,out:0,pin:0,pout:0});
  const cells=F.mode==='mes'
    ?PAG_MESES.map((m,i)=>{ const k=`${F.year}-${pad2(i+1)}`; return mk(k,m,k===today.slice(0,7)); })
    :Array.from({length:8},(_,i)=>mk(String(Y-2+i),String(Y-2+i),i===2));
  const at=new Map(cells.map(c=>[c.key,c])), len=F.mode==='mes'?7:4;
  items.forEach(x=>{ x.pin=0; x.pout=0; x.per=0;
    x.ev.forEach(e=>{ const c=at.get(e.key.slice(0,len)); if(!c) return; c[x.side]+=e.prev; c['p'+x.side]+=e.paid||0; x.per+=e.prev; });
    // o que ainda falta até o fim (só com término definido e contrato em vigor)
    x.live=x.s==='ativo'||x.s==='vencendo';
    x.left=x.live&&x.end?finSum(x.ev.filter(e=>e.due>=today&&e.paid==null),e=>e.prev):0;
    x.lateV=finSum(x.ev.filter(e=>e.late),e=>e.prev); x.lateN=x.ev.filter(e=>e.late).length; });
  const T={in:finSum(cells,c=>c.in),out:finSum(cells,c=>c.out),pin:finSum(cells,c=>c.pin),pout:finSum(cells,c=>c.pout)};
  const live=items.filter(x=>x.live), of=s=>live.filter(x=>x.side===s);
  const status=Object.keys(FIN_ST).map(s=>{ const a=items.filter(x=>x.s===s); return {s,n:a.length,out:finSum(a.filter(x=>x.side==='out'),x=>x.mv),in:finSum(a.filter(x=>x.side==='in'),x=>x.mv)}; });
  const grp=new Map(); items.forEach(x=>{ if(!x.per) return; const nm=F.grp==='space'?x.space:(x.party||x.name), k=F.grp==='space'?x.spaceId:(shCleanName(nm)||nm); const g=grp.get(k)||{name:nm,n:0,in:0,out:0}; g.n++; g[x.side]+=x.per; grp.set(k,g); });
  return {F,all,items,spaces,cells,T,status,
    monthly:{out:finSum(of('out'),x=>x.mv),in:finSum(of('in'),x=>x.mv),nOut:of('out').filter(x=>x.mv).length,nIn:of('in').filter(x=>x.mv).length},
    left:{out:finSum(of('out'),x=>x.left),in:finSum(of('in'),x=>x.left),open:live.filter(x=>!x.end&&x.mv).length},
    groups:[...grp.values()].sort((a,b)=>(b.in+b.out)-(a.in+a.out)),
    late:items.filter(x=>x.lateN).sort((a,b)=>b.lateV-a.lateV),
    expired:items.filter(x=>x.s==='vencido'&&x.mv>0).sort((a,b)=>b.mv-a.mv),
    skipped:items.filter(x=>x.why&&x.s!=='encerrado'),
    period:F.mode==='mes'?`em ${F.year}`:`de ${cells[0].key} a ${cells[7].key}`,
    scope:[F.space?spaces.find(s=>s[0]===F.space)[1]:'Todos os espaços',F.side?(F.side==='in'?'só entradas':'só saídas'):''].filter(Boolean).join(' · ')};
}

// ── TELA ──
function goFinanceiro(){goView('financeiro');}
function finSet(k,v){ finState()[k]=k==='year'?+v:v; renderWorkspace(); }
function finChart(R,W){ // W = largura real da área, para as letras não encolherem
  const H=250,pl=74,pr=10,pt=16,pb=30,C=R.cells,cw=(W-pl-pr)/C.length;
  const max=Math.max(1,...C.map(c=>Math.max(c.in,c.out,c.pin,c.pout))), y=v=>pt+(H-pt-pb)*(1-v/max), bw=Math.min(20,cw*.32);
  const bar=(x,prev,paid,col)=>`${prev?`<rect x="${x}" y="${y(prev)}" width="${bw}" height="${H-pb-y(prev)}" rx="1.5" fill="${col}" fill-opacity=".38"/>`:''}${paid?`<rect x="${x}" y="${y(paid)}" width="${bw}" height="${H-pb-y(paid)}" rx="1.5" fill="${col}"/>`:''}`;
  return `<svg class="fn-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Entradas e saídas ${R.period}. Os mesmos números estão na tabela abaixo.">
    ${[0,.5,1].map(t=>`<line x1="${pl}" x2="${W-pr}" y1="${y(max*t)}" y2="${y(max*t)}" stroke="var(--b1)"/><text x="${pl-8}" y="${y(max*t)+4}" text-anchor="end" class="rx-ax">${t&&max>1?finShort(max*t):'0'}</text>`).join('')}
    ${C.map((c,i)=>{ const x=pl+i*cw+cw/2; return `<g class="rx-col"><title>${c.lbl}: entradas ${finBrl(c.in)}, saídas ${finBrl(c.out)}, saldo ${finBrl(c.in-c.out)}</title><rect x="${pl+i*cw}" y="${pt}" width="${cw}" height="${H-pt-pb}" class="rx-hit"/>
      ${bar(x-bw-1.5,c.in,c.pin,'var(--d-ok)')}${bar(x+1.5,c.out,c.pout,'var(--d-line)')}<text x="${x}" y="${H-10}" text-anchor="middle" class="rx-ax ${c.now?'rx-now':''}">${c.lbl}</text></g>`; }).join('')}
  </svg>`;
}
function renderFinanceiro(el){
  const R=finReport(), {F,T,cells}=R, Y=new Date().getFullYear(), bal=T.in-T.out;
  const kpi=(lbl,v,sub,cls='')=>`<div class="rx-kpi fn-kpi"><span class="rx-kpi-l">${lbl}</span><span class="rx-kpi-n ${cls}" title="${finBrl(v)}">${finShort(v)}</span><span class="rx-kpi-s">${sub}</span></div>`;
  const sel=(k,lbl,opts)=>`<label class="rx-f"><span>${lbl}</span><select onchange="finSet('${k}',this.value)">${opts.map(([v,t])=>`<option value="${esc(v)}" ${String(F[k])===String(v)?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
  const li=(x,sub,val,cls,tag)=>`<button class="rx-li" onclick="${x.go}"><span class="rx-li-main"><span class="rx-li-name">${esc(x.name)}</span><span class="rx-li-sub">${esc(x.space)} · ${sub}</span></span><span class="rx-li-val">${val}</span><span class="rx-li-tag ${cls}">${tag}</span></button>`;
  const att=[...R.late.map(x=>li(x,`${finPl(x.lateN,'parcela','parcelas')} em aberto`,finBrl(x.lateV),'red',x.side==='in'?'A receber':'Atrasado')),
    ...R.expired.map(x=>li(x,`venceu em ${fmtDate(x.end)}, sem distrato`,finBrl(x.mv)+'/mês','amber','Vencido'))];
  const row=c=>`<tr class="${c.now?'fn-now':''}"><td>${c.lbl}${F.mode==='mes'?'/'+F.year:''}${c.now?' <small>atual</small>':''}</td><td class="n">${finBrl(c.in)}</td><td class="n">${finBrl(c.out)}</td><td class="n b ${c.in-c.out<0?'fn-neg':''}">${finBrl(c.in-c.out)}</td><td class="n fn-dim">${finBrl(c.pin)}</td><td class="n fn-dim">${finBrl(c.pout)}</td></tr>`;
  const vig=R.status.filter(x=>x.s==='ativo'||x.s==='vencendo');
  el.innerHTML=`
  <section class="rx-hero">
    <div class="rx-top">
      <div><h1 class="rx-title">Financeiro</h1><p class="rx-sub">Valores dos contratos cadastrados no Autec.</p><p class="fn-print-only">${esc(R.scope)} · ${R.period} · emitido em ${nowLabel()}</p></div>
      <div class="fn-actions"><button class="btn-ghost" onclick="finOpenSides()">Pagar ou receber</button><button class="btn-ghost" onclick="window.print()" title="Na janela que abre, escolha Salvar como PDF">PDF ou imprimir</button><button class="rx-export" onclick="exportFinanceiro()">Exportar Excel</button></div>
    </div>
    <div class="rx-filters">
      ${sel('mode','Ver por',[['mes','Mês'],['ano','Ano']])}
      ${F.mode==='mes'?sel('year','Ano',Array.from({length:9},(_,i)=>[Y-3+i,Y-3+i])):''}
      ${sel('space','Espaço',[['','Todos os espaços'],...R.spaces])}
      ${sel('side','Mostrar',[['','Entradas e saídas'],['out','Só saídas'],['in','Só entradas']])}
    </div>
    <div class="rx-kpis fn-kpis">
      ${kpi('Entradas '+R.period,T.in,T.pin?`${finBrl(T.pin)} já recebido`:'Previsto nos contratos')}
      ${kpi('Saídas '+R.period,T.out,T.pout?`${finBrl(T.pout)} já pago`:'Previsto nos contratos')}
      ${kpi('Saldo '+R.period,bal,'Entradas menos saídas',bal<0?'fn-neg':'')}
      ${kpi('A pagar por mês hoje',R.monthly.out,`${finPl(R.monthly.nOut,'contrato em vigor','contratos em vigor')}${R.monthly.in?` · a receber ${finShort(R.monthly.in)}`:''}`)}
      ${kpi('Falta pagar até o fim',R.left.out,R.left.open?`Sem contar ${finPl(R.left.open,'contrato','contratos')} sem data de término`:'Contratos em vigor')}
    </div>
  </section>

  ${R.skipped.length?`<div class="fn-warn"><span><b>${finPl(R.skipped.length,'contrato está','contratos estão')} fora da conta</b> porque falta valor ou data.</span><button class="gs-btn" onclick="finOpenSkipped()">Ver quais</button></div>`:''}

  <section class="rx-card">
    <header class="rx-ch"><div><h2>Fluxo de caixa ${R.period}</h2><p>Cada parcela conta no mês em que vence</p></div>
      <div class="rx-keys"><span><i style="background:var(--d-ok)"></i>Entradas</span><span><i style="background:var(--d-line)"></i>Saídas</span><span class="fn-keynote">Claro: previsto · Escuro: já pago ou recebido</span></div></header>
    <div class="rx-time-wrap">${finChart(R,Math.max(520,Math.min(1400,(el.clientWidth||940)-42)))}</div>
    <div class="rx-table-wrap fn-flow"><table class="rx-table fn-table"><thead><tr><th>${F.mode==='mes'?'Mês':'Ano'}</th><th class="n">Entradas</th><th class="n">Saídas</th><th class="n">Saldo</th><th class="n">Já recebido</th><th class="n">Já pago</th></tr></thead>
      <tbody>${cells.map(row).join('')}</tbody>
      <tfoot><tr><td>Total</td><td class="n">${finBrl(T.in)}</td><td class="n">${finBrl(T.out)}</td><td class="n">${finBrl(bal)}</td><td class="n">${finBrl(T.pin)}</td><td class="n">${finBrl(T.pout)}</td></tr></tfoot></table></div>
  </section>

  <div class="rx-grid rx-g11">
    <section class="rx-card">
      <header class="rx-ch"><div><h2>Valor por situação</h2><p>Quanto os contratos somam por mês</p></div></header>
      <div class="rx-table-wrap"><table class="rx-table fn-table fn-narrow"><thead><tr><th>Situação</th><th class="n">Contratos</th><th class="n">A pagar/mês</th><th class="n">A receber/mês</th></tr></thead>
        <tbody>${R.status.map(x=>`<tr class="${x.s==='ativo'||x.s==='vencendo'?'':'fn-off'}"><td><i class="fn-dot" style="background:${FIN_COL[x.s]}"></i>${FIN_ST[x.s]}</td><td class="n">${x.n}</td><td class="n">${finBrl(x.out)}</td><td class="n">${finBrl(x.in)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Em vigor</td><td class="n">${finSum(vig,x=>x.n)}</td><td class="n">${finBrl(finSum(vig,x=>x.out))}</td><td class="n">${finBrl(finSum(vig,x=>x.in))}</td></tr></tfoot></table></div>
    </section>
    <section class="rx-card">
      <header class="rx-ch"><div><h2>Precisa de atenção</h2><p>Parcelas em atraso e contratos vencidos: confira se ainda há pagamento</p></div>${att.length?`<span class="rx-count red">${att.length}</span>`:''}</header>
      <div class="rx-list">${att.slice(0,F.att?200:6).join('')||'<div class="rx-empty">Nada em atraso e nenhum contrato vencido com valor.</div>'}</div>
      ${att.length>6&&!F.att?`<button class="rx-more" onclick="finSet('att',1)">Ver todos os ${att.length}</button>`:''}
    </section>
  </div>

  <section class="rx-card">
    <header class="rx-ch"><div><h2>Maiores valores ${R.period}</h2><p>Soma das parcelas previstas</p></div>
      <div class="fn-seg" role="group" aria-label="Agrupar"><button aria-pressed="${F.grp!=='space'}" onclick="finSet('grp','party')">Por empresa</button><button aria-pressed="${F.grp==='space'}" onclick="finSet('grp','space')">Por espaço</button></div></header>
    <div class="rx-table-wrap"><table class="rx-table fn-table"><thead><tr><th>${F.grp==='space'?'Espaço':'Empresa'}</th><th class="n">Contratos</th><th class="n">Entradas</th><th class="n">Saídas</th><th class="n">Saldo</th></tr></thead>
      <tbody>${R.groups.slice(0,10).map(g=>`<tr><td class="fn-name" title="${esc(g.name)}">${esc(g.name)}</td><td class="n">${g.n}</td><td class="n">${finBrl(g.in)}</td><td class="n">${finBrl(g.out)}</td><td class="n b">${finBrl(g.in-g.out)}</td></tr>`).join('')||'<tr><td colspan="5" class="rx-empty">Nenhuma parcela neste período.</td></tr>'}</tbody></table></div>
    ${R.groups.length>10?`<p class="fn-foot">Mostrando os 10 maiores de ${R.groups.length}. A planilha traz todos.</p>`:''}
  </section>`;
}

// ── PAGAR OU RECEBER (vários de uma vez) ──
let FS=null;
/** Marca os itens; quando o lado é igual ao do espaço ou da coluna, volta a seguir a regra. */
function finMark(items,side){
  let n=0;
  items.filter(x=>x.can).forEach(x=>{
    if(x.f){ if(finSpaceSide(x.spaceId)===side) delete x.f.flow; else x.f.flow=side; }
    else { const k=shRowKey(x.sh,x.row,x.i), rule=finColSide(x.sh,x.row)||finSpaceSide(x.spaceId); x.sh.flows=x.sh.flows||{}; if(rule===side) delete x.sh.flows[k]; else x.sh.flows[k]=side; if(!Object.keys(x.sh.flows).length) delete x.sh.flows; }
    n++;
  });
  if(n) saveData();
  return n;
}
/** Regra do espaço inteiro: vale para o que já está lá e para o que entrar depois. */
function finMarkSpace(top,side){
  const V=DATA.vendors[top]=DATA.vendors[top]||{};
  if(side==='in') V._fin={name:'in',docs:[]}; else delete V._fin;
  if(!Object.keys(V).length) delete DATA.vendors[top];
  finMark(finItems().filter(x=>x.spaceId===top),side);
  saveData();
}
/** Na ficha do contrato. */
function finSetFile(id,side){ const f=findFile(id); if(!f||!canEditFile(id)) return; const x=finItems().find(i=>i.f===chainRoot(f)); if(!x) return; finMark([x],side); refreshAll(); if(typeof pagRefresh==='function') pagRefresh(x.f.id); showToast(`Marcado como ${FIN_LBL[side]}`,'var(--green)'); }
function finFieldHtml(f){
  const r=chainRoot(f); if(r.contractType==='Distrato') return '';
  const s=finFileSide(f);
  return `<div class="cd-field-full" style="margin-top:8px"><div class="cd-field-label">Pagar ou receber</div><select class="cd-field-value editable" id="dr_flow" style="width:100%" onchange="finSetFile('${r.id}',this.value)">${Object.entries(FIN_LBL).map(([k,t])=>`<option value="${k}" ${s===k?'selected':''}>${t}</option>`).join('')}</select></div>`;
}
function finModal(html){
  closeModal(); const ov=document.createElement('div'); ov.id='lxModal'; ov.className='modal-overlay'; ov.innerHTML=html;
  ov.addEventListener('click',e=>{if(e.target===ov) closeModal();}); ov.addEventListener('keydown',e=>{if(e.key==='Escape') closeModal();});
  document.body.appendChild(ov);
}
function finOpenSides(){
  FS={q:'',side:'',sel:new Set(),items:finItems()};
  finModal(`<div class="modal fn-modal" role="dialog" aria-modal="true" aria-label="Pagar ou receber">
    <div class="modal-title">Pagar ou receber</div>
    <div class="modal-sub">Todo contrato começa como Pagar. Marque aqui só os que a empresa recebe.</div>
    <div class="modal-label">Um espaço inteiro</div>
    <div class="fn-spaces" id="fsSpaces"></div>
    <div class="modal-label" style="margin-top:14px">Ou escolha os contratos</div>
    <div class="fn-search"><input class="modal-input" id="fsQ" placeholder="Buscar por nome, empresa ou CNPJ" aria-label="Buscar contratos" oninput="FS.q=this.value;finSidesList()"><select class="modal-input" aria-label="Filtrar" onchange="FS.side=this.value;finSidesList()"><option value="">Todos</option><option value="out">Pagar</option><option value="in">Receber</option></select></div>
    <div id="fsList" class="fn-list"></div>
    <div class="modal-actions"><button class="btn-save" id="fsIn" onclick="finApply('in')">Marcar como Receber</button><button class="btn-ghost" id="fsOut" onclick="finApply('out')">Marcar como Pagar</button><button class="btn-ghost" onclick="closeModal()">Fechar</button></div></div>`);
  finSidesSpaces(); finSidesList(); document.getElementById('fsQ').focus();
}
function finSidesSpaces(){
  const m=new Map(); FS.items.forEach(x=>{ const g=m.get(x.spaceId)||{id:x.spaceId,name:x.space,n:0,in:0,can:canEditFolder(x.spaceId)}; g.n++; if(x.side==='in') g.in++; m.set(x.spaceId,g); });
  document.getElementById('fsSpaces').innerHTML=[...m.values()].sort((a,b)=>a.name.localeCompare(b.name,'pt-BR',{numeric:true})).map(g=>`<div class="fn-space"><span><b>${esc(g.name)}</b><small>${finPl(g.n,'contrato','contratos')}${g.in&&g.in<g.n?`, ${g.in} a receber`:''}</small></span>
    <select class="modal-input" aria-label="${esc(g.name)}" ${g.can?'':'disabled'} onchange="finApplySpace('${g.id}',this.value)">${Object.entries(FIN_LBL).map(([k,t])=>`<option value="${k}" ${finSpaceSide(g.id)===k?'selected':''}>${t}</option>`).join('')}</select></div>`).join('')||'<p class="acc-note">Nenhum contrato cadastrado ainda.</p>';
}
function finSidesMatch(){ const q=norm(FS.q).trim(), d=FS.q.replace(/\D/g,''); return FS.items.filter(x=>x.can&&(!FS.side||x.side===FS.side)&&(!q||norm(`${x.name} ${x.party} ${x.space}`).includes(q)||(d.length>4&&x.cnpj.includes(d)))); }
function finSidesList(){
  const L=finSidesMatch(), all=L.length>0&&L.every(x=>FS.sel.has(x.k));
  document.getElementById('fsList').innerHTML=`${L.length?`<label class="fn-item fn-all"><input type="checkbox" ${all?'checked':''} onchange="finPickAll(this.checked)"><span><b>Selecionar ${finPl(L.length,'contrato','contratos')}</b></span></label>`:'<p class="acc-note">Nenhum contrato encontrado.</p>'}
    ${L.slice(0,200).map(x=>`<label class="fn-item"><input type="checkbox" ${FS.sel.has(x.k)?'checked':''} onchange="finPick('${esc(x.k)}',this.checked)"><span><b>${esc(x.name)}</b><small>${esc([x.party,x.space].filter(Boolean).join(' · '))}</small></span><em class="fn-tag ${x.side}">${FIN_LBL[x.side]}</em></label>`).join('')}
    ${L.length>200?`<p class="acc-note">Mostrando 200 de ${L.length}. Selecionar pega todos.</p>`:''}`;
  finSidesBtn();
}
function finSidesBtn(){ const n=FS.sel.size; document.getElementById('fsIn').disabled=document.getElementById('fsOut').disabled=!n; document.getElementById('fsIn').textContent=n?`Marcar ${n} como Receber`:'Marcar como Receber'; }
function finPick(k,on){ if(on) FS.sel.add(k); else FS.sel.delete(k); finSidesList(); }
function finPickAll(on){ finSidesMatch().forEach(x=>on?FS.sel.add(x.k):FS.sel.delete(x.k)); finSidesList(); }
function finAfter(msg){ FS.items=finItems(); FS.sel.clear(); finSidesSpaces(); finSidesList(); renderWorkspace(); showToast(msg,'var(--green)'); }
function finApply(side){ const n=finMark(FS.items.filter(x=>FS.sel.has(x.k)),side); finAfter(`${finPl(n,'contrato marcado','contratos marcados')} como ${FIN_LBL[side]}`); }
function finApplySpace(top,side){ if(!canEditFolder(top)) return; finMarkSpace(top,side); finAfter(`Espaço inteiro marcado como ${FIN_LBL[side]}`); }
function finOpenSkipped(){
  const L=finReport().skipped;
  finModal(`<div class="modal fn-modal" role="dialog" aria-modal="true" aria-label="Contratos fora da conta"><div class="modal-title">Fora da conta</div><div class="modal-sub">Abra o contrato e preencha o que falta. Ele entra na conta na hora.</div>
    <div class="fn-list">${L.slice(0,300).map(x=>`<button class="fn-item" onclick="closeModal();${x.go}"><span><b>${esc(x.name)}</b><small>${esc(x.space)}</small></span><em class="fn-tag">${x.why}</em></button>`).join('')}</div>
    <div class="modal-actions"><button class="btn-ghost" onclick="closeModal()">Fechar</button></div></div>`);
}

// ── PLANILHA (.xlsx) ──
function finChartCanvas(R,mk){
  const w=912,h=290,{c,g}=chCanvas(mk,w,h,`Fluxo de caixa ${R.period}`,'Entradas e saídas previstas nos contratos');
  const C=R.cells,max=Math.max(1,...C.map(x=>Math.max(x.in,x.out))),left=78,right=w-20,top=74,base=h-40;
  g.font=`400 10px ${CH_FONT}`; g.textAlign='right'; g.textBaseline='middle';
  for(let i=0;i<=4;i++){ const y=base-(base-top)*i/4; g.strokeStyle=i?'#EEF1F5':'#BCC5D0'; g.lineWidth=1; g.beginPath(); g.moveTo(left,y+.5); g.lineTo(right,y+.5); g.stroke(); g.fillStyle='#667285'; g.fillText(i&&max>1?moneyShort(max*i/4):'0',left-8,y); }
  const slot=(right-left)/C.length,bw=Math.min(20,slot*.32); g.textAlign='center'; g.textBaseline='top';
  C.forEach((x,i)=>{ const cx=left+i*slot+slot/2; [[x.in,'#2F6E5A',cx-bw-1],[x.out,'#1F4F8A',cx+1]].forEach(([v,col,px])=>{ if(!v) return; const bh=(base-top)*v/max; g.fillStyle=col; g.fillRect(px,base-bh,bw,bh); }); g.fillStyle='#3B4859'; g.fillText(x.lbl,cx,base+8); });
  g.textAlign='left'; g.textBaseline='middle'; let lx=w-180; [['#2F6E5A','Entradas'],['#1F4F8A','Saídas']].forEach(([col,t])=>{ g.fillStyle=col; g.fillRect(lx,25,10,10); g.fillStyle='#3B4859'; g.fillText(t,lx+15,30); lx+=80; });
  return c;
}
function buildFinWorkbook(ExcelJS,R,{logo=null,chart=null}={}){
  const wb=new ExcelJS.Workbook(); wb.creator='Autec'; wb.created=new Date();
  const logoId=logo?wb.addImage({base64:logo,extension:'png'}):null, sub=`${R.scope}  ·  ${R.period}  ·  emitido em ${nowLabel()}`;
  const M={numFmt:XMONEY,align:'right'}, NUM={align:'right',numFmt:'#,##0'};
  const table=(ws,r,cols,rows,total)=>{
    cols.forEach(([t,a],i)=>{ const c=ws.getCell(r,i+2); c.value=t; xHeaderCell(c,a||'left'); }); ws.getRow(r).height=22;
    rows.forEach((x,k)=>xRow(ws,r+1+k,x.map((v,i)=>[i+2,i+2,v[0],v[1]||{}]),{fill:k%2?XC.zebra:null,height:18}));
    if(total) xRow(ws,r+1+rows.length,total.map((v,i)=>[i+2,i+2,v[0],v[1]||{}]),{fill:XC.tint,bold:true,top:true,height:20});
    return r+1+rows.length+(total?1:0);
  };
  // ABA 1: fluxo de caixa
  const ws=wb.addWorksheet('Fluxo de caixa',{views:[{showGridLines:false}],properties:{tabColor:{argb:argb(XC.navy)}}});
  ws.columns=[{width:3},{width:20},...Array(6).fill({width:19}),{width:3}];
  xBand(wb,ws,9,'Financeiro dos contratos',sub,logoId);
  let r=5; xSection(ws,r,2,8,`Fluxo de caixa ${R.period}`); r+=2;
  const f0=r+1, f1=r+R.cells.length, S_=(col,v)=>[{formula:`SUM(${col}${f0}:${col}${f1})`,result:v},M];
  const mes=R.F.mode==='mes';
  r=table(ws,r,[[mes?'Mês':'Ano'],['Entradas','right'],['Saídas','right'],['Saldo','right'],['Saldo acumulado','right'],['Já recebido','right'],['Já pago','right']],
    (()=>{ let ac=0; return R.cells.map((c,i)=>{ const n=f0+i; ac+=c.in-c.out; return [[mes?`${c.lbl}/${R.F.year}`:c.lbl],[c.in,M],[c.out,M],[{formula:`C${n}-D${n}`,result:c.in-c.out},M],[{formula:i?`F${n-1}+E${n}`:`E${n}`,result:ac},M],[c.pin,M],[c.pout,M]]; }); })(),
    [['Total'],S_('C',R.T.in),S_('D',R.T.out),S_('E',R.T.in-R.T.out),[null],S_('G',R.T.pin),S_('H',R.T.pout)])+1;
  if(chart){ const id=wb.addImage({base64:chart,extension:'png'}); ws.addImage(id,{tl:{col:1,row:r-1},ext:{width:912,height:290}}); r+=16; }
  xSection(ws,r,2,8,'Valor por situação'); r+=2;
  r=table(ws,r,[['Situação'],['Contratos','right'],['A pagar por mês','right'],['A receber por mês','right']],R.status.map(x=>[[FIN_ST[x.s]],[x.n,NUM],[x.out,M],[x.in,M]]))+1;
  xSection(ws,r,2,8,'Compromisso dos contratos em vigor'); r+=2;
  r=table(ws,r,[[''],['A pagar','right'],['A receber','right']],[[['Por mês, hoje'],[R.monthly.out,M],[R.monthly.in,M]],[['Até o fim'],[R.left.out,M],[R.left.in,M]]]);
  xRow(ws,r,[[2,8,`Valores dos contratos cadastrados no Autec. ${R.left.open?`"Até o fim" não inclui ${finPl(R.left.open,'contrato','contratos')} sem data de término. `:''}${R.skipped.length?`${finPl(R.skipped.length,'contrato ficou','contratos ficaram')} fora da conta por falta de valor ou data (ver aba Contratos).`:''}`,{size:9,color:XC.t3,wrap:true}]],{height:30});
  xPage(ws);
  // ABA 2: por empresa ou espaço
  const g=wb.addWorksheet(R.F.grp==='space'?'Por espaço':'Por empresa',{views:[{showGridLines:false,state:'frozen',ySplit:5}],properties:{tabColor:{argb:argb(XC.primary)}}});
  g.columns=[{width:3},{width:52},{width:12},{width:20},{width:20},{width:20},{width:3}];
  xBand(wb,g,7,`Valores ${R.period}`,sub,logoId);
  table(g,5,[[R.F.grp==='space'?'Espaço':'Empresa'],['Contratos','right'],['Entradas','right'],['Saídas','right'],['Saldo','right']],R.groups.map((x,i)=>[[x.name,{wrap:true}],[x.n,NUM],[x.in,M],[x.out,M],[{formula:`D${6+i}-E${6+i}`,result:x.in-x.out},M]]));
  xPage(g,'1:5');
  // ABA 3: contratos
  const c=wb.addWorksheet('Contratos',{views:[{showGridLines:false,state:'frozen',ySplit:5}],properties:{tabColor:{argb:argb(XC.accent)}}});
  c.columns=[{width:3},{width:44},{width:34},{width:24},{width:12},{width:13},{width:17},{width:13},{width:13},{width:19},{width:17},{width:32},{width:3}];
  xBand(wb,c,13,'Contratos',sub,logoId);
  const D={numFmt:'dd/mm/yyyy',align:'center'};
  table(c,5,[['Contrato'],['Empresa'],['Espaço'],['Tipo'],['Situação'],['Valor por mês','right'],['Início','center'],['Término','center'],[`Previsto ${R.period}`,'right'],['Em atraso','right'],['Observação']],
    R.items.map(x=>[[x.name],[x.party||'—'],[x.space],[FIN_LBL[x.side]],[FIN_ST[x.s]],[x.mv,M],[xdate(x.start),D],[xdate(x.end),D],[x.per,M],[x.lateV,M],[x.why?'Fora da conta: '+x.why.toLowerCase():x.o==='planilha'?'Veio da planilha de controle':'']]));
  if(R.items.length) c.autoFilter={from:{row:5,column:2},to:{row:5+R.items.length,column:12}};
  xPage(c,'1:5');
  return wb;
}
async function exportFinanceiro(){
  const R=finReport(); if(!R.items.length){ showToast('Nenhum contrato para exportar','var(--amber)'); return; }
  showToast('Gerando planilha…','var(--blue)');
  try{
    const [X,logo]=await Promise.all([loadExcelJS(),loadLogoPNG()]);
    const chart=finChartCanvas(R,(w,h)=>{const c=document.createElement('canvas'); c.width=w; c.height=h; return c;}).toDataURL('image/png');
    const buf=await buildFinWorkbook(X,R,{logo,chart}).xlsx.writeBuffer();
    const url=URL.createObjectURL(new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
    const a=document.createElement('a'); a.href=url; a.download=`autec-financeiro-${R.F.mode==='mes'?R.F.year:'anual'}-${todayISO()}.xlsx`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),10000); showToast('Financeiro exportado (Excel)','var(--green)');
  }catch(e){ console.error('[Autec] exportação do financeiro',e); showToast('Não foi possível gerar a planilha. Verifique a conexão e tente novamente.','var(--red)'); }
}
