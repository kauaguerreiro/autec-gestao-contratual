/* Autec — Conta do usuário e administração (modo servidor) */
// ── CONTA E ADMINISTRAÇÃO ──
const ACCOUNT={tab:'conta'};
const AUDIT_LBL={
  'auth.login':'Entrou no sistema','auth.login_failed':'Tentativa de login recusada','auth.register':'Criou a conta',
  'auth.password_changed':'Trocou a própria senha','auth.password_reset':'Redefiniu a senha de um usuário',
  'workspace.save':'Salvou alterações','file.upload':'Enviou um arquivo','ai.message':'Usou a leitura por IA','user.update':'Alterou um usuário',
  'space.save':'Salvou alterações','file.view':'Abriu um arquivo','ai.extract':'Leu um contrato com IA','ai.object':'Resumiu o objeto com IA',
  'space.share':'Compartilhou um espaço','space.rename':'Renomeou um espaço compartilhado','space.delete':'Excluiu um espaço compartilhado',
  'notices.token':'Criou a chave da automação de avisos','notices.off':'Desligou a automação de avisos',
  'member.add':'Deu acesso a um espaço','member.role':'Alterou o acesso de alguém','member.remove':'Removeu o acesso de alguém','member.leave':'Saiu de um espaço compartilhado',
  'company.rename':'Mudou o nome da empresa','invite.create':'Convidou uma pessoa','invite.delete':'Cancelou um convite',
  'user.approve':'Aprovou uma conta','user.transfer':'Transferiu os arquivos de uma conta','auth.logout_all':'Saiu de todos os aparelhos',
  'auth.terms_accepted':'Aceitou os termos','data.export':'Baixou os próprios dados (LGPD)'
};

function isAdmin(){ return (getSession()?.role||'')==='Administrador'; }

function openAccount(tab){
  if(!API.online){ showToast('Disponível quando o Autec está conectado ao servidor','var(--amber)'); return; }
  ACCOUNT.tab=tab||ACCOUNT.tab||'conta';
  if(!isAdmin()&&ACCOUNT.tab!=='conta') ACCOUNT.tab='conta';
  const u=getSession()||{};
  const tabs=[['conta','Minha conta'],...(isAdmin()?[['usuarios','Usuários'],['auditoria','Histórico']]:[])];
  makeModal(`<div class="modal acc-modal">
    <div class="acc-head">
      <div class="acc-avatar">${esc(u.initials||'?')}</div>
      <div><div class="modal-title" style="margin:0">${esc(u.name||'')}</div><div class="acc-sub">${esc(u.email||'')} · ${esc(u.role||'')}${u.company?' · '+esc(u.company):''}</div></div>
      <button class="drawer-close" style="margin-left:auto" onclick="closeModal()" aria-label="Fechar">${IC.close}</button>
    </div>
    <div class="acc-tabs">${tabs.map(([k,l])=>`<button class="acc-tab ${ACCOUNT.tab===k?'on':''}" onclick="openAccount('${k}')">${l}</button>`).join('')}</div>
    <div class="acc-body" id="accBody"><div class="rx-empty">Carregando…</div></div>
  </div>`);
  ({conta:renderAccountTab,usuarios:renderUsersTab,auditoria:renderAuditTab})[ACCOUNT.tab]();
}

function renderAccountTab(){
  document.getElementById('accBody').innerHTML=`
    <div class="acc-section-title">Trocar senha</div>
    <div class="modal-label">Senha atual</div><input class="modal-input" type="password" id="acc_cur" autocomplete="current-password">
    <div class="modal-label">Nova senha</div><input class="modal-input" type="password" id="acc_new" autocomplete="new-password" placeholder="Mínimo de 10 caracteres, com letras e números">
    <div class="modal-label">Confirmar nova senha</div><input class="modal-input" type="password" id="acc_new2" autocomplete="new-password">
    <div class="modal-err" id="acc_err"></div>
    <div class="modal-actions"><button class="btn-save" onclick="saveOwnPassword()">Salvar nova senha</button></div>
    <div class="acc-section-title" style="margin-top:22px">Privacidade e segurança</div>
    <p class="acc-note">Seus contratos são privados: só você e as pessoas com quem você compartilhar um espaço têm acesso. ${API.cloud?'Os administradores do Autec não veem o conteúdo; só o responsável técnico pelo Supabase alcança o banco.':'Nem os administradores veem o conteúdo.'}</p>
    <div class="modal-actions" style="flex-wrap:wrap">
      <button class="btn-ghost" onclick="downloadMyData()">Baixar meus dados (LGPD)</button>
      <button class="btn-ghost" onclick="logoutEverywhere()">Sair de todos os aparelhos</button>
    </div>`;
}
async function downloadMyData(){
  try{
    const blob=await API.exportMyData();
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob); a.download='meus-dados-autec.json'; a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),2000);
  }catch(e){ showToast(e.message,'var(--red)'); }
}
async function logoutEverywhere(){
  try{ await API.logoutAll(); closeModal(); logout(); showToast('Você saiu de todos os aparelhos','var(--green)'); }
  catch(e){ showToast(e.message,'var(--red)'); }
}
async function saveOwnPassword(){
  const cur=document.getElementById('acc_cur').value, n1=document.getElementById('acc_new').value, n2=document.getElementById('acc_new2').value;
  const err=document.getElementById('acc_err'); const fail=m=>{err.textContent=m; err.style.display='block';};
  err.style.display='none';
  const pp=passProblem(n1); if(pp) return fail(pp+'.');
  if(n1!==n2) return fail('As senhas não coincidem.');
  try{ await API.changePassword(cur,n1); closeModal(); showToast('Senha alterada','var(--green)'); }
  catch(e){ fail(e.message); }
}

async function renderUsersTab(){
  const body=document.getElementById('accBody');
  try{
    const users=await API.users(); const me=getSession()?.id;
    USERS_CACHE=users;
    const co=API.cloud?await API.company():null;
    const pend=users.filter(u=>u.pending).length;
    body.innerHTML=`${co?companyHTML(co):''}<div class="acc-section-title">${users.length} usuário${users.length!==1?'s':''} na ${co?'empresa':'organização'}${pend?` · <span style="color:var(--amber)">${pend} aguardando aprovação</span>`:''}</div>
      <p class="acc-note" style="margin-top:-4px">Administradores gerenciam contas, mas <b>não têm acesso aos contratos</b> de ninguém.</p>
      <div class="acc-users">${users.map(u=>u.pending?`<div class="acc-user pending">
        <div class="acc-avatar sm">${esc(u.initials)}</div>
        <div class="acc-user-main"><b>${esc(u.name)}</b><span>${esc(u.email)} · cadastrou-se em ${fmtDate((u.createdAt||'').slice(0,10))}</span></div>
        <button class="btn-save acc-btn" onclick="approveUser(${u.id})">Aprovar</button>
        <button class="btn-ghost acc-btn danger" onclick="toggleUser(${u.id},false)">Recusar</button>
      </div>`:`<div class="acc-user ${u.active?'':'off'}">
        <div class="acc-avatar sm">${esc(u.initials)}</div>
        <div class="acc-user-main"><b>${esc(u.name)}${u.id===me?' <em>(você)</em>':''}</b><span>${esc(u.email)} · último acesso ${u.lastLoginAt?fmtDate(u.lastLoginAt.slice(0,10)):'—'}</span></div>
        <select class="modal-input acc-role" ${u.id===me?'disabled':''} onchange="setUserRole(${u.id},this.value)">
          <option value="user" ${u.role==='user'?'selected':''}>Usuário</option><option value="admin" ${u.role==='admin'?'selected':''}>Administrador</option></select>
        <button class="btn-ghost acc-btn" data-name="${esc(u.name)}" onclick="askResetPassword(${u.id},this.dataset.name)">Redefinir senha</button>
        ${u.id===me?'':`<button class="btn-ghost acc-btn ${u.active?'danger':''}" onclick="toggleUser(${u.id},${!u.active})">${u.active?'Desativar':'Reativar'}</button>`}
        ${!u.active?`<button class="btn-ghost acc-btn" onclick="askTransfer(${u.id})">Transferir arquivos</button>`:''}
      </div>`).join('')}</div>
      <p class="acc-note">${co?'':`Novas pessoas se cadastram pela tela de login com o e-mail corporativo e ${API.approval?'aparecem aqui para aprovação':'entram direto, sem ver contratos de ninguém'}. `}Ao desativar alguém, as sessões dela são encerradas na hora.</p><p class="acc-note" id="accUsage"></p>${co?`<div class="modal-err" id="co_err"></div><div class="modal-actions" style="margin-top:16px"><button class="btn-save" onclick="saveCompany()">Salvar</button></div>`:''}`;
    if(API.cloud) API.usage().then(x=>{ const el=document.getElementById('accUsage'), mb=n=>Math.round(n/1048576).toLocaleString('pt-BR'); if(el) el.textContent=`Espaço usado pela empresa: ${mb(x.files)} de ${mb(x.filesMax)} MB em arquivos.`; }).catch(()=>{});
  }catch(e){ body.innerHTML=`<div class="modal-err" style="display:block">${esc(e.message)}</div>`; }
}
// ── EMPRESA E CONVITES (Autec na nuvem) ──
function companyHTML(co){
  const typed=document.getElementById('co_name')?.value; // a lista se redesenha ao convidar: não perde o nome digitado
  return `<div class="acc-section-title">Empresa</div>
    <div class="av-url acc-line"><input id="co_name" maxlength="120" aria-label="Nome da empresa" value="${esc(typed??co.name)}" data-saved="${esc(co.name)}"></div>
    <div class="acc-section-title" style="margin-top:20px">Convidar para a equipe</div>
    <div class="av-url acc-line"><input id="inv_email" type="email" aria-label="E-mail da pessoa" placeholder="E-mail da pessoa" onkeydown="if(event.key==='Enter')createInvite()">
      <select class="modal-input acc-role" id="inv_role" aria-label="Perfil"><option value="user">Usuário</option><option value="admin">Administrador</option></select>
      <button onclick="createInvite()">Criar convite</button></div>
    <div class="modal-err" id="inv_err"></div><div id="inv_link"></div>
    ${co.invites.length?`<div class="acc-users" style="margin-top:12px">${co.invites.map(i=>`<div class="acc-user"><div class="acc-user-main"><b>${esc(i.email)}</b><span>${i.role==='admin'?'Administrador':'Usuário'} · ${i.expired?'convite vencido':'convite até '+fmtDate(i.expiresAt.slice(0,10))}</span></div>
      <button class="btn-ghost acc-btn danger" onclick="cancelInvite(${i.id})">Cancelar</button></div>`).join('')}</div>`:''}
    <div style="height:20px"></div>`;
}
async function saveCompanyName(){
  const el=document.getElementById('co_name'), name=el.value.trim();
  if(name===el.dataset.saved) return;
  await API.renameCompany(name); el.dataset.saved=name;
  const s=getSession(); if(s){ s.company=name; saveSession(s,!!LS.getItem('lxv_session')); }
}
async function saveCompany(){
  const err=document.getElementById('co_err');
  const fail=m=>{ err.textContent=m; err.style.display='block'; };
  err.style.display='none';
  if(document.getElementById('inv_email').value.trim()) return fail('Falta clicar em Criar convite. Se não for convidar, apague o e-mail digitado.');
  try{
    await saveCompanyName();
    closeModal(); showToast('Alterações salvas','var(--green)');
  }catch(e){ fail(e.message); }
}
/** Mensagem pronta com o link, para abrir no e-mail de quem convida. */
function inviteMail(email,company,link){
  const subject=`Convite para o Autec: ${company}`;
  const body=`Olá!\n\nVocê foi convidado para a equipe de ${company} no Autec, o sistema de gestão de contratos.\n\nPara entrar, abra este link e crie sua senha:\n${link}\n\nO link vale 7 dias e só funciona com este e-mail. Não encaminhe para outras pessoas.`;
  const q=o=>Object.entries(o).map(([k,v])=>k+'='+encodeURIComponent(v)).join('&');
  return { gmail:'https://mail.google.com/mail/?'+q({view:'cm',fs:1,to:email,su:subject,body}), app:`mailto:${encodeURIComponent(email)}?`+q({subject,body:body.replace(/\n/g,'\r\n')}) };
}
async function createInvite(){
  const email=document.getElementById('inv_email').value.trim(), role=document.getElementById('inv_role').value, err=document.getElementById('inv_err');
  err.style.display='none';
  try{
    await saveCompanyName(); // o convite sai com o nome que está na tela
    const r=await API.createInvite(email,role); await renderUsersTab();
    const m=inviteMail(email,r.name,r.link);
    document.getElementById('inv_link').innerHTML=`<div class="av-url acc-line"><input readonly aria-label="Link do convite" value="${esc(r.link)}" onclick="this.select()"><button onclick="navigator.clipboard.writeText(this.previousElementSibling.value).then(()=>showToast('Link copiado'))">Copiar link</button></div>
      <div class="acc-send"><a class="btn-save" href="${esc(m.gmail)}" target="_blank" rel="noopener noreferrer">Enviar pelo Gmail</a><a class="btn-ghost" href="${esc(m.app)}">Enviar por outro e-mail</a></div>
      <p class="acc-note" style="margin-top:8px">A mensagem para <b>${esc(email)}</b> abre pronta; é só clicar em enviar. O link aparece só agora, vale 7 dias e serve uma vez.</p>${/^(localhost|127\.)/.test(location.hostname)?'<p class="acc-note" style="color:var(--amber);margin-top:4px">Por enquanto este link só abre neste computador, porque o Autec ainda não está publicado.</p>':''}`;
  }catch(e){ err.textContent=e.message; err.style.display='block'; }
}
async function cancelInvite(id){ try{ await API.deleteInvite(id); showToast('Convite cancelado'); renderUsersTab(); }catch(e){ showToast(e.message,'var(--red)'); } }
let USERS_CACHE=[];
async function approveUser(id){ try{ await API.approveUser(id); showToast('Conta aprovada','var(--green)'); renderUsersTab(); }catch(e){ showToast(e.message,'var(--red)'); } }
function askTransfer(id){
  const from=USERS_CACHE.find(u=>u.id===id); const me=getSession()?.id;
  const opts=USERS_CACHE.filter(u=>u.active&&!u.pending&&u.id!==id);
  document.getElementById('accBody').innerHTML=`<div class="acc-section-title">Transferir os arquivos de ${esc(from?.name||'')}</div>
    <p class="acc-note">Use quando a pessoa saiu da empresa. Os espaços dela (pessoais e compartilhados que ela criou) passam para a conta escolhida, que vira dona. A ação fica registrada no histórico.</p>
    <div class="modal-label">Transferir para</div>
    <select class="modal-input" id="acc_to">${opts.map(u=>`<option value="${u.id}">${esc(u.name)} (${esc(u.email)})${u.id===me?' — você':''}</option>`).join('')}</select>
    <div class="modal-err" id="acc_err"></div>
    <div class="modal-actions"><button class="btn-save" onclick="doTransfer(${id})">Transferir</button><button class="btn-ghost" onclick="renderUsersTab()">Voltar</button></div>`;
}
async function doTransfer(id){
  const to=Number(document.getElementById('acc_to')?.value); const err=document.getElementById('acc_err');
  try{ const r=await API.transferUser(id,to); showToast(`${r.spaces} espaço${r.spaces!==1?'s':''} transferido${r.spaces!==1?'s':''}`,'var(--green)'); renderUsersTab(); if(to===getSession()?.id) applyWorkspace(await API.loadSpaces()); }
  catch(e){ err.textContent=e.message; err.style.display='block'; }
}
async function setUserRole(id,role){ try{ await API.updateUser(id,{role}); showToast('Perfil atualizado','var(--green)'); }catch(e){ showToast(e.message,'var(--red)'); renderUsersTab(); } }
async function toggleUser(id,active){ try{ await API.updateUser(id,{active}); showToast(active?'Usuário reativado':'Usuário desativado. Ele não consegue mais entrar.','var(--green)'); renderUsersTab(); }catch(e){ showToast(e.message,'var(--red)'); } }
function askResetPassword(id,name){
  const body=document.getElementById('accBody');
  body.innerHTML=`<div class="acc-section-title">Nova senha para ${esc(name)}</div>
    <div class="modal-label">Nova senha</div><input class="modal-input" type="text" id="acc_reset" autocomplete="off" placeholder="Mínimo de 10 caracteres, com letras e números">
    <p class="acc-note" style="margin-top:-6px">Envie a senha à pessoa por um canal seguro e peça que ela a troque em <b>Minha conta</b>.</p>
    <div class="modal-err" id="acc_err"></div>
    <div class="modal-actions"><button class="btn-save" onclick="doResetUser(${id})">Redefinir</button><button class="btn-ghost" onclick="renderUsersTab()">Voltar</button></div>`;
}
async function doResetUser(id){
  const v=document.getElementById('acc_reset').value; const err=document.getElementById('acc_err');
  const pp=passProblem(v); if(pp){err.textContent=pp+'.'; err.style.display='block'; return;}
  try{ await API.resetPassword(id,v); showToast('Senha redefinida','var(--green)'); renderUsersTab(); }
  catch(e){ err.textContent=e.message; err.style.display='block'; }
}

async function renderAuditTab(){
  const body=document.getElementById('accBody');
  try{
    const rows=await API.audit(80);
    body.innerHTML=`<div class="acc-section-title">Últimas ações registradas</div>
      <div class="acc-audit">${rows.map(r=>`<div class="acc-audit-row"><span class="acc-audit-at">${new Date(r.at.replace(' ','T')+'Z').toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}</span><span class="acc-audit-who">${esc(r.user||'—')}</span><span class="acc-audit-what">${esc(AUDIT_LBL[r.action]||r.action)}</span></div>`).join('')||'<div class="rx-empty">Nenhum registro ainda.</div>'}</div>`;
  }catch(e){ body.innerHTML=`<div class="modal-err" style="display:block">${esc(e.message)}</div>`; }
}
