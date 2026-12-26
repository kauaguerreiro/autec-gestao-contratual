/* Autec — Avisos de vencimento: agenda (Google, Outlook, Apple), e-mail e Teams/Slack */

/** Contratos do Autec e linhas de planilha (sem contrato ligado) com data de término. */
function avisoItems(){
  const out=[];
  portfolio().forEach(r=>{
    if(!r.end||r.end==='—'||r.g==='encerrado') return;
    out.push({uid:'doc-'+r.f.id,name:r.f.name,party:(r.f.parties||[]).filter(p=>p&&p!=='—').slice(-1)[0]||'',space:r.unit.name,end:r.end,value:r.v?brl(r.v):'',src:'Contrato no Autec'});
  });
  if(typeof shAll==='function') shAll().forEach(({sh,fid})=>{
    const {links}=shCheck(sh,fid);
    sh.rows.forEach((row,i)=>{
      if(links[i]) return;
      const end=shDate(shGet(sh,row,'fim')); if(!end) return;
      if(shRowStatus(sh,row,fid)==='encerrado') return;
      const n=shGet(sh,row,'numero'), nm=shGet(sh,row,'objeto')||shGet(sh,row,'fornecedor');
      out.push({uid:`row-${sh.id}-${i}`,name:n?`${n} · ${nm}`:(nm||'Contrato da planilha'),party:shGet(sh,row,'fornecedor'),space:`${shFolderName(fid)} · planilha ${sh.name}`,end,value:shValue(sh,row).v?brl(shValue(sh,row).v):'',src:'Planilha de controle'});
    });
  });
  // prazos de aviso prévio, reajustes e documentos do fornecedor
  if(typeof gestaoActions==='function') gestaoActions(730).forEach(x=>out.push({uid:`${x.kind}-${x.date}-${shNorm(x.title).slice(0,60).replace(/ /g,'-')}`,name:x.title.replace(/^Avisar até [^:]*: /,'Prazo de aviso prévio: '),party:'',space:x.sub,end:x.date,value:'',src:G_KIND[x.kind]}));
  return out.sort((a,b)=>a.end.localeCompare(b.end));
}

// ── agenda ──
const icsEsc=s=>String(s).replace(/\\/g,'\\\\').replace(/;/g,'\\;').replace(/,/g,'\\,').replace(/\r?\n/g,'\\n');
const ymd=iso=>iso.replace(/-/g,'');
const nextDay=iso=>{ const d=new Date(iso+'T00:00:00Z'); d.setUTCDate(d.getUTCDate()+1); return d.toISOString().slice(0,10); };
function avisoDesc(it){ return [`Término da vigência: ${fmtDate(it.end)}`,it.party&&`Fornecedor: ${it.party}`,it.value&&`Valor mensal: ${it.value}`,`Espaço: ${it.space}`,`Origem: ${it.src}`].filter(Boolean).join('\n'); }
function avisoICS(items,days){
  const stamp=new Date().toISOString().replace(/[-:]/g,'').replace(/\.\d+/,'');
  const L=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Autec//Vencimentos//PT-BR','CALSCALE:GREGORIAN','METHOD:PUBLISH','X-WR-CALNAME:Autec · Vencimentos de contratos'];
  items.forEach(it=>L.push('BEGIN:VEVENT',`UID:${it.uid}@autec`,`DTSTAMP:${stamp}`,`DTSTART;VALUE=DATE:${ymd(it.end)}`,`DTEND;VALUE=DATE:${ymd(nextDay(it.end))}`,
    `SUMMARY:${icsEsc((/^(Prazo de aviso|Reajuste|CND|CRF|CNDT|Seguro|Garantia|Alvará|Outro)/.test(it.name)?'':'Vence: ')+it.name)}`,`DESCRIPTION:${icsEsc(avisoDesc(it))}`,'TRANSP:TRANSPARENT',
    'BEGIN:VALARM','ACTION:DISPLAY',`DESCRIPTION:${icsEsc(`Vence em ${days} dias: ${it.name}`)}`,`TRIGGER:-P${days}D`,'END:VALARM',
    'BEGIN:VALARM','ACTION:DISPLAY',`DESCRIPTION:${icsEsc('Vence em 7 dias: '+it.name)}`,'TRIGGER:-P7D','END:VALARM','END:VEVENT'));
  L.push('END:VCALENDAR');
  return L.join('\r\n')+'\r\n';
}
function downloadText(name,text,type){ const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([text],{type})); a.download=name; document.body.appendChild(a); a.click(); setTimeout(()=>{URL.revokeObjectURL(a.href);a.remove();},500); }
function avisoDownloadAll(){
  const today=new Date().toISOString().slice(0,10);
  const items=avisoItems().filter(it=>it.end>=today);
  if(!items.length){ showToast('Nenhum contrato com vencimento futuro','var(--amber)'); return; }
  downloadText('autec-vencimentos.ics',avisoICS(items,avisoDays()),'text/calendar');
  showToast(`Agenda com ${items.length} vencimento${items.length===1?'':'s'} baixada`);
}
const avisoDays=()=>S.avisos?.days||30;

/** Botões "Adicionar à agenda" de um contrato (Google, Outlook ou arquivo). */
function agendaLinks(it){
  if(!it.end||it.end==='—') return '';
  const title='Vence: '+it.name, desc=avisoDesc(it);
  const g=`https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(title)}&dates=${ymd(it.end)}/${ymd(nextDay(it.end))}&details=${encodeURIComponent(desc)}`;
  const o=`https://outlook.office.com/calendar/deeplink/compose?subject=${encodeURIComponent(title)}&startdt=${it.end}&enddt=${nextDay(it.end)}&allday=true&body=${encodeURIComponent(desc)}`;
  window._agendaIt=window._agendaIt||{}; window._agendaIt[it.uid]=it;
  return `<div class="ag-links"><span>Adicionar à agenda</span>
    <a href="${g}" target="_blank" rel="noopener noreferrer">Google</a>
    <a href="${o}" target="_blank" rel="noopener noreferrer">Outlook</a>
    <button onclick="agendaOne('${it.uid}')">Arquivo .ics</button></div>`;
}
function agendaOne(uid){ const it=window._agendaIt?.[uid]; if(it) downloadText('vencimento.ics',avisoICS([it],avisoDays()),'text/calendar'); }
function agendaForFile(f){
  const end=effEnd(f); if(!end||end==='—') return '';
  const fid=fileFolderId(f.id); const p=fid&&fid!=='root'?(getFolderPath(fid)||[]):[];
  return agendaLinks({uid:'doc-'+f.id,name:f.name,party:(f.parties||[]).filter(x=>x&&x!=='—').slice(-1)[0]||'',space:p[0]?.name||'Sem pasta',end,value:f.value&&f.value!=='—'?f.value:'',src:'Contrato no Autec'});
}

// ── tela de avisos ──
const AV_IC={
  cal:'<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="2" y="3" width="12" height="11" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>',
  mail:'<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="2" y="3.5" width="12" height="9" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M2.5 4.5L8 9l5.5-4.5" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
  chat:'<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/></svg>',
};

async function openAvisos(){
  const online=API.online&&API.authed&&!API.cloud;
  let P={email:false,frequency:'weekly',days:30,webhook:null,calendarUrl:null,mailConfigured:false,to:getSession()?.email||''};
  if(API.online&&API.authed){ try{ P=await API.notifications(); }catch(e){ showToast(e.message||'Não foi possível abrir os avisos','var(--red)'); return; } }
  S.avisos=P; renderAvisos(online);
}
function renderAvisos(online){
  const cloud=!!API.cloud&&API.authed, mail=(online||cloud)&&S.avisos.mailConfigured;
  const P=S.avisos, today=new Date().toISOString().slice(0,10);
  const items=avisoItems(), next=items.filter(x=>x.end>=today);
  const in30=next.filter(x=>daysUntil(x.end)<=P.days).length;
  const cal=P.calendarUrl, webcal=cal?cal.replace(/^https?:/,'webcal:'):'';
  const off=!online?`<p class="av-off">${API.cloud?'Ainda não disponível no Autec com Supabase. Use o arquivo de agenda acima.':'Disponível quando o Autec roda no servidor da empresa. Nesta versão local, use o arquivo de agenda acima.'}</p>`:'';
  makeModal(`<div class="modal av-modal">
    <div class="modal-title">Avisos de vencimento</div>
    <div class="modal-sub">${next.length} contrato${next.length===1?'':'s'} com vencimento futuro · ${in30} nos próximos ${P.days} dias. Contratos do Autec e linhas das planilhas de controle entram juntos.</div>

    <section class="av-sec">
      <div class="av-h"><span class="av-ico">${AV_IC.cal}</span><div><strong>Agenda</strong><span>Google Agenda, Outlook e Apple. Lembretes ${P.days} e 7 dias antes de cada vencimento.</span></div></div>
      ${online?(cal?`<div class="av-row">
          <a class="av-btn" href="https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal)}" target="_blank" rel="noopener noreferrer">Assinar no Google Agenda</a>
          <a class="av-btn" href="https://outlook.office.com/calendar/addfromweb?url=${encodeURIComponent(cal)}&name=${encodeURIComponent('Autec · Vencimentos')}" target="_blank" rel="noopener noreferrer">Assinar no Outlook</a>
          <a class="av-btn" href="${esc(webcal)}">Apple Calendário</a></div>
        <div class="av-url"><input readonly value="${esc(cal)}" onclick="this.select()"><button onclick="navigator.clipboard.writeText('${esc(cal)}').then(()=>showToast('Link copiado'))">Copiar</button></div>
        <p class="av-note">A agenda assinada se atualiza sozinha a cada poucas horas. O link é pessoal: quem tiver ele vê os vencimentos. <button class="av-a" onclick="avisoRotate()">Trocar link</button> · <button class="av-a" onclick="avisoDisableCal()">Desativar</button></p>`
        :`<div class="av-row"><button class="av-btn primary" onclick="avisoRotate()">Criar link da agenda</button><button class="av-btn" onclick="avisoDownloadAll()">Baixar arquivo .ics</button></div>
          <p class="av-note">Com o link, o Google Agenda ou o Outlook mostram os vencimentos e se atualizam sozinhos.</p>`)
      :`<div class="av-row"><button class="av-btn primary" onclick="avisoDownloadAll()">Baixar agenda (.ics)</button></div>
        <p class="av-note">No Google Agenda: Configurações › Importar e exportar › Importar. No Outlook: Adicionar agenda › Carregar do arquivo. Esse arquivo não se atualiza sozinho; baixe de novo quando mudar algo.</p>`}
    </section>

    <section class="av-sec ${!mail?'av-dis':''}">
      <div class="av-h"><span class="av-ico">${AV_IC.mail}</span><div><strong>E-mail</strong><span>Resumo do que vence e do que já venceu${P.to?`, enviado para ${esc(P.to)}`:''}.</span></div>
        <label class="av-sw"><input type="checkbox" ${P.email?'checked':''} ${!mail?'disabled':''} onchange="avisoSave({email:this.checked})"><span></span></label></div>
      ${cloud?(mail?'<p class="av-note">Ao ligar, nome, objeto e término dos seus contratos passam pela automação de e-mail da empresa.</p>':'<p class="av-off">O administrador ainda não ligou a automação de e-mail.</p>'):off||(!P.mailConfigured?'<p class="av-off">O envio de e-mail ainda não foi configurado no servidor (SMTP). Peça à TI para preencher SMTP_HOST no arquivo .env.</p>':'')}
    </section>

    <section class="av-sec ${!online?'av-dis':''}">
      <div class="av-h"><span class="av-ico">${AV_IC.chat}</span><div><strong>Microsoft Teams ou Slack</strong><span>O mesmo resumo num canal da equipe.</span></div></div>
      ${online?`<div class="av-url"><input id="avHook" placeholder="${P.webhook?'Conectado a '+esc(P.webhook)+' · cole outro para trocar':'Cole o endereço do webhook do canal'}"><button onclick="avisoSave({webhook:document.getElementById('avHook').value.trim()})">Salvar</button>${P.webhook?`<button onclick="avisoSave({webhook:null})">Remover</button>`:''}</div>
        <p class="av-note">Teams: no canal, ··· › Workflows › "Publicar em um canal quando uma solicitação de webhook for recebida" e copie o endereço. Slack: crie um "Incoming Webhook" no app do canal.</p>`:off}
    </section>

    ${cloud&&isAdmin()?`<section class="av-sec">
      <div class="av-h"><span class="av-ico">${AV_IC.mail}</span><div><strong>Automação de e-mail (n8n)</strong><span>${P.mailConfigured?'Chave criada. Criar outra desliga a anterior.':'Crie a chave e cole no n8n para os avisos começarem a sair.'}</span></div></div>
      <div class="av-row"><button class="av-btn ${P.mailConfigured?'':'primary'}" onclick="avisoToken()">${P.mailConfigured?'Criar outra chave':'Criar chave'}</button>${P.mailConfigured?'<button class="av-btn" onclick="avisoTokenOff()">Desligar</button>':''}</div>
      <div id="avTok"></div>
    </section>`:''}

    ${online||mail?`<section class="av-sec av-freq">
      <label>Frequência <select onchange="avisoSave({frequency:this.value})"><option value="weekly" ${P.frequency==='weekly'?'selected':''}>Semanal (segunda-feira)</option><option value="daily" ${P.frequency==='daily'?'selected':''}>Diária</option></select></label>
      <label>Avisar com <select onchange="avisoSave({days:+this.value})">${[15,30,45,60,90,120].map(d=>`<option value="${d}" ${P.days===d?'selected':''}>${d} dias</option>`).join('')}</select> de antecedência</label>
    </section>`:''}

    <div class="modal-err" id="avErr"></div>
    <div class="modal-actions">${online&&(P.email||P.webhook)?`<button class="btn-ghost" onclick="avisoTest()">Enviar um teste agora</button>`:''}<button class="btn-save" onclick="closeModal()">Concluir</button></div>
  </div>`);
}
async function avisoSave(patch){
  try{ S.avisos={...S.avisos,...await API.saveNotifications(patch)}; renderAvisos(!API.cloud); showToast('Avisos atualizados'); }
  catch(e){ const el=document.getElementById('avErr'); if(el) el.textContent=e.message||'Não foi possível salvar'; }
}
async function avisoRotate(){
  try{ const r=await API.rotateCalendar(); S.avisos.calendarUrl=r.calendarUrl; renderAvisos(true); }
  catch(e){ const el=document.getElementById('avErr'); if(el) el.textContent=e.message||'Não foi possível criar o link'; }
}
async function avisoToken(){
  try{
    const t=await API.noticeToken(); S.avisos.mailConfigured=true; renderAvisos(false);
    document.getElementById('avTok').innerHTML=`<div class="av-url"><input readonly value="${esc(t)}" onclick="this.select()"><button onclick="navigator.clipboard.writeText('${esc(t)}').then(()=>showToast('Chave copiada'))">Copiar</button></div><p class="av-note">Aparece só agora. Cole no n8n; não mande por e-mail nem por conversa.</p>`;
  }catch(e){ showToast(e.message,'var(--red)'); }
}
async function avisoTokenOff(){ try{ S.avisos={...S.avisos,...await API.noticeOff()}; renderAvisos(false); showToast('Automação desligada'); }catch(e){ showToast(e.message,'var(--red)'); } }
async function avisoDisableCal(){ try{ await API.disableCalendar(); S.avisos.calendarUrl=null; renderAvisos(true); }catch(e){ showToast(e.message,'var(--red)'); } }
async function avisoTest(){
  try{ const r=await API.testNotifications(); showToast(r.email||r.webhook?`Teste enviado${r.email?' por e-mail':''}${r.email&&r.webhook?' e':''}${r.webhook?' no canal':''}`:'Nada foi enviado. Confira as opções.'); }
  catch(e){ const el=document.getElementById('avErr'); if(el) el.textContent=e.message||'Falha ao enviar'; }
}
