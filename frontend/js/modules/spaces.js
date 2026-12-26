/* Autec — Espaços privados e pastas compartilhadas (modo servidor) */
// ── ESPAÇOS ──
// No servidor, cada pessoa tem um espaço PESSOAL (só ela vê) e pode receber
// pastas COMPARTILHADAS por outras pessoas, como leitor ou editor.
// Na tela, as pastas compartilhadas aparecem como pastas de primeiro nível
// (id "sp_<id do espaço>"), marcadas com o dono e o papel de quem está vendo.
const SP={list:[]};
const ROLE_LBL={owner:'Dono',editor:'Editor',viewer:'Leitor'};

function spaceMeta(id){return SP.list.find(s=>s.id===id)||null;}
function personalSpace(){return SP.list.find(s=>s.kind==='personal')||null;}
/** Espaço ao qual pertence uma pasta ('root' = espaço pessoal). */
function spaceOfFolder(fid){
  if(!API.online||!fid||fid==='root') return personalSpace();
  const top=(getFolderPath(fid)||[])[0];
  return top&&top.space?spaceMeta(top.space.id):personalSpace();
}
function spaceOfFile(fileId){return spaceOfFolder(fileFolderId(fileId));}
function canEditFolder(fid){ if(!API.online) return true; const s=spaceOfFolder(fid); return !!s&&s.role!=='viewer'; }
function canEditFile(fileId){ return canEditFolder(fileFolderId(fileId)); }
/** Usado no começo das ações que alteram dados: avisa e bloqueia quando a pessoa só pode ler. */
function guardEdit(fid){
  if(canEditFolder(fid)) return true;
  showToast('Acesso somente para leitura','var(--amber)');
  return false;
}
function guardEditFile(fileId){ return guardEdit(fileFolderId(fileId)); }
function isSharedRoot(fid){ const n=DATA.folders.find(x=>x.id===fid); return !!(n&&n.space); }

/** Junta os espaços vindos do servidor numa árvore só, para a interface. */
function mergeSpaces(spaces){
  SP.list=spaces.map(s=>({id:s.id,kind:s.kind,name:s.name,role:s.role,owner:s.owner}));
  const out={folders:[],files:{root:[]},alerts:{},sheets:{},vendors:{}};
  const p=spaces.find(s=>s.kind==='personal');
  if(p){ out.folders=p.data.folders||[]; Object.assign(out.files,p.data.files||{}); if(!out.files.root) out.files.root=[]; out.alerts={...(p.data.alerts||{})}; out.sheets={...(p.data.sheets||{})}; out.vendors={...(p.data.vendors||{})}; }
  spaces.filter(s=>s.kind==='shared').forEach(s=>{
    const key='sp_'+s.id, d=s.data||{};
    out.folders.push({id:key,name:s.name||'Pasta compartilhada',children:d.folders||[],space:{id:s.id,role:s.role,owner:s.owner&&s.owner.name}});
    const files=d.files||{};
    out.files[key]=files.root||[];
    Object.keys(files).forEach(k=>{ if(k!=='root') out.files[k]=files[k]; });
    Object.entries(d.alerts||{}).forEach(([k,v])=>{ out.alerts[k==='root'?key:k]=v; });
    Object.entries(d.sheets||{}).forEach(([k,v])=>{ out.sheets[k==='root'?key:k]=v; });
    Object.entries(d.vendors||{}).forEach(([k,v])=>{ out.vendors[k==='root'?key:k]=v; });
  });
  return out;
}

/** Separa a árvore da tela de volta em um conteúdo por espaço (para salvar). */
function splitSpaces(){
  const result=[];
  const sharedIds=new Set();
  const collect=(nodes,set)=>nodes.forEach(n=>{set.add(n.id); collect(n.children||[],set);});
  DATA.folders.filter(n=>n.space).forEach(n=>{
    const ids=new Set(); collect(n.children||[],ids);
    const files={root:DATA.files[n.id]||[]}; const alerts={}; const sheets={}; const SH=DATA.sheets||{}; const vendors={}; const VD=DATA.vendors||{};
    ids.forEach(id=>{ if(DATA.files[id]) files[id]=DATA.files[id]; if(DATA.alerts[id]!==undefined) alerts[id]=DATA.alerts[id]; if(SH[id]) sheets[id]=SH[id]; if(VD[id]) vendors[id]=VD[id]; });
    if(DATA.alerts[n.id]!==undefined) alerts.root=DATA.alerts[n.id];
    if(SH[n.id]) sheets.root=SH[n.id];
    if(VD[n.id]) vendors.root=VD[n.id];
    ids.add(n.id); ids.forEach(id=>sharedIds.add(id));
    result.push({id:n.space.id,data:{folders:n.children||[],files,alerts,sheets,vendors}});
  });
  const p=personalSpace();
  if(p){
    const files={root:DATA.files.root||[]}, alerts={}, sheets={}, vendors={};
    Object.keys(DATA.files).forEach(k=>{ if(k!=='root'&&!sharedIds.has(k)) files[k]=DATA.files[k]; });
    Object.keys(DATA.alerts).forEach(k=>{ if(!sharedIds.has(k)) alerts[k]=DATA.alerts[k]; });
    Object.keys(DATA.sheets||{}).forEach(k=>{ if(!sharedIds.has(k)) sheets[k]=DATA.sheets[k]; });
    Object.keys(DATA.vendors||{}).forEach(k=>{ if(!sharedIds.has(k)) vendors[k]=DATA.vendors[k]; });
    result.unshift({id:p.id,data:{folders:DATA.folders.filter(n=>!n.space),files,alerts,sheets,vendors}});
  }
  return result;
}
function editableSpaces(){ return splitSpaces().filter(s=>{const m=spaceMeta(s.id); return m&&m.role!=='viewer';}); }

// ── tela de compartilhamento ──
function shareSectionHtml(fid){
  if(!API.online) return '';
  const top=(getFolderPath(fid)||[])[0];
  if(top&&top.space){
    const m=spaceMeta(top.space.id)||{};
    const mine=m.role==='owner';
    return `<div class="cd-section-title">Compartilhamento</div>
      <div class="share-box">
        <div class="share-line">${IC_SHARE}<div><strong>${mine?'Você compartilhou este espaço':'Compartilhado por '+esc(top.space.owner||'—')}</strong>
          <span>Seu acesso: ${ROLE_LBL[m.role]||'—'}${top.id!==fid?' · dentro de "'+esc(top.name)+'"':''}</span></div></div>
        <div class="share-actions">
          <button class="btn-save" onclick="openShareModal(${top.space.id})">${mine?'Gerenciar acesso':'Ver quem tem acesso'}</button>
          ${mine?'':`<button class="btn-ghost" onclick="confirmLeaveSpace(${top.space.id})">Sair do espaço</button>`}
        </div>
      </div>`;
  }
  return `<div class="cd-section-title">Compartilhamento</div>
    <div class="share-box">
      <div class="share-line">${IC_LOCK}<div><strong>Privado. Só você vê.</strong><span>Compartilhe para dar acesso a colegas, como leitor ou editor.</span></div></div>
      <div class="share-actions"><button class="btn-save" onclick="confirmShareFolder('${fid}')">Compartilhar espaço</button></div>
    </div>`;
}
const IC_SHARE='<svg width="18" height="18" viewBox="0 0 16 16" fill="none"><circle cx="5" cy="6" r="2.2" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="5" r="1.8" stroke="currentColor" stroke-width="1.3"/><path d="M1.5 13.5a3.5 3.5 0 017 0M9.5 12a3 3 0 015 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
const IC_EYE='<svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" stroke="currentColor" stroke-width="1.4"/><circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.4"/></svg>';
const IC_LOCK='<svg width="18" height="18" viewBox="0 0 14 14" fill="none"><rect x="2" y="6" width="10" height="7" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 6V4.5a2.5 2.5 0 015 0V6" stroke="currentColor" stroke-width="1.3"/></svg>';

function confirmShareFolder(fid){
  const f=findFolder(fid); if(!f) return;
  makeModal(`<div class="modal" style="max-width:460px">
    <div class="modal-title">Compartilhar "${esc(f.name)}"</div>
    <div class="modal-sub">"${esc(f.name)}" e os ${countFiles(fid)} contrato${countFiles(fid)!==1?'s':''} dentro dele viram um <strong>espaço compartilhado</strong>.
      No próximo passo você escolhe quem pode ver ou editar. Ninguém tem acesso até você adicionar.</div>
    <div class="modal-actions"><button class="btn-save" id="shGo" onclick="doShareFolder('${fid}')">Continuar</button><button class="btn-ghost" onclick="closeModal()">Cancelar</button></div>
  </div>`);
}
async function doShareFolder(fid){
  const btn=document.getElementById('shGo'); if(btn){btn.disabled=true; btn.textContent='Compartilhando…';}
  const sp=spaceOfFolder(fid);
  try{
    await API.flush();
    const r=await API.shareFolder(sp.id,fid);
    applyWorkspace(await API.loadSpaces());
    closeModal(); closeDrawer(); selectFolder('sp_'+r.spaceId);
    openShareModal(r.spaceId);
  }catch(e){ showToast(e.message,'var(--red)'); if(btn){btn.disabled=false; btn.textContent='Continuar';} }
}

const SHARE={space:null,members:[]};
async function openShareModal(spaceId){
  SHARE.space=spaceId;
  const m=spaceMeta(spaceId)||{}; const mine=m.role==='owner';
  makeModal(`<div class="modal share-modal" style="width:min(560px,94vw)">
    <div class="modal-title">Acesso a "${esc(m.name||'')}"</div>
    <div class="modal-sub">${mine?'Só as pessoas abaixo veem este espaço. <strong>Leitor</strong> vê e baixa; <strong>Editor</strong> também carrega, altera e exclui.':'Pessoas com acesso a este espaço.'}</div>
    ${mine?`<div class="share-add">
      <input class="modal-input" id="shEmail" placeholder="E-mail corporativo do colega" autocomplete="off" oninput="shareLookup(this.value)" onkeydown="if(event.key==='Enter')shareAdd()">
      <select class="modal-input" id="shRole"><option value="viewer">Leitor</option><option value="editor">Editor</option></select>
      <button class="btn-save" onclick="shareAdd()">Adicionar</button>
    </div><div class="share-suggest" id="shSuggest"></div>`:''}
    <div class="modal-err" id="shErr"></div>
    <div class="share-list" id="shList"><div class="rx-empty">Carregando…</div></div>
    <div class="modal-actions">
      ${mine?`<button class="btn-ghost danger" onclick="confirmDeleteSpace(${spaceId})">Excluir espaço</button>`:''}
      <button class="btn-save" style="margin-left:auto" onclick="closeModal()">Concluir</button>
    </div>
  </div>`);
  try{ SHARE.members=await API.members(spaceId); renderShareList(); }
  catch(e){ document.getElementById('shList').innerHTML=`<div class="modal-err" style="display:block">${esc(e.message)}</div>`; }
}
function renderShareList(){
  const el=document.getElementById('shList'); if(!el) return;
  const mine=(spaceMeta(SHARE.space)||{}).role==='owner'; const me=getSession()?.id;
  el.innerHTML=SHARE.members.map(u=>`<div class="share-member">
    <div class="acc-avatar sm">${esc((u.name||'?').split(' ').filter(Boolean).slice(0,2).map(w=>w[0]).join('').toUpperCase())}</div>
    <div class="share-member-main"><b>${esc(u.name)}${u.userId===me?' <em>(você)</em>':''}${u.active?'':' <em>(desativado)</em>'}</b><span>${esc(u.email)}</span></div>
    ${u.role==='owner'||!mine?`<span class="share-role">${ROLE_LBL[u.role]}</span>`:`
      <select class="modal-input share-role-sel" onchange="shareSetRole(${u.userId},this.value)">
        <option value="viewer" ${u.role==='viewer'?'selected':''}>Leitor</option><option value="editor" ${u.role==='editor'?'selected':''}>Editor</option></select>
      <button class="btn-ghost acc-btn danger" onclick="shareRemove(${u.userId})">Remover</button>`}
  </div>`).join('');
}
let shareTimer=null;
function shareLookup(q){
  clearTimeout(shareTimer);
  const box=document.getElementById('shSuggest'); if(!box) return;
  if(q.trim().length<3){box.innerHTML=''; return;}
  shareTimer=setTimeout(async()=>{
    try{
      const list=(await API.directory(q.trim())).filter(u=>!SHARE.members.some(m=>m.userId===u.id));
      box.innerHTML=list.map(u=>`<button class="share-sug" data-email="${esc(u.email)}" onclick="document.getElementById('shEmail').value=this.dataset.email;document.getElementById('shSuggest').innerHTML=''"><b>${esc(u.name)}</b><span>${esc(u.email)}</span></button>`).join('');
    }catch(e){ box.innerHTML=''; }
  },250);
}
function shareErr(m){const e=document.getElementById('shErr'); if(e){e.textContent=m||''; e.style.display=m?'block':'none';}}
async function shareAdd(){
  const email=(document.getElementById('shEmail')?.value||'').trim().toLowerCase(), role=document.getElementById('shRole')?.value||'viewer';
  shareErr('');
  if(!/\S+@\S+\.\S+/.test(email)) return shareErr('Informe o e-mail do colega');
  try{ SHARE.members=await API.addMember(SHARE.space,email,role); document.getElementById('shEmail').value=''; document.getElementById('shSuggest').innerHTML=''; renderShareList(); showToast('Acesso concedido','var(--green)'); }
  catch(e){ shareErr(e.message); }
}
async function shareSetRole(userId,role){
  try{ SHARE.members=await API.setMemberRole(SHARE.space,userId,role); renderShareList(); showToast('Acesso atualizado','var(--green)'); }
  catch(e){ shareErr(e.message); }
}
async function shareRemove(userId){
  try{ await API.removeMember(SHARE.space,userId); SHARE.members=SHARE.members.filter(m=>m.userId!==userId); renderShareList(); showToast('Acesso removido','var(--green)'); }
  catch(e){ shareErr(e.message); }
}
function confirmLeaveSpace(spaceId){
  const m=spaceMeta(spaceId)||{};
  makeModal(`<div class="modal" style="max-width:420px"><div class="modal-title">Sair de "${esc(m.name||'')}"</div>
    <div class="modal-sub">Você deixa de ver este espaço. Para voltar, o dono precisa compartilhar de novo.</div>
    <div class="modal-actions"><button class="btn-danger" onclick="doLeaveSpace(${spaceId})">Sair do espaço</button><button class="btn-ghost" onclick="closeModal()">Cancelar</button></div></div>`);
}
async function doLeaveSpace(spaceId){
  try{ await API.removeMember(spaceId,getSession()?.id); closeModal(); closeDrawer(); S.view='planilhas'; S.folder=null; applyWorkspace(await API.loadSpaces()); showToast('Você saiu do espaço','var(--green)'); }
  catch(e){ showToast(e.message,'var(--red)'); }
}
function confirmDeleteSpace(spaceId){
  const m=spaceMeta(spaceId)||{}; const n=countFiles('sp_'+spaceId);
  makeModal(`<div class="modal" style="max-width:420px"><div class="modal-title">Excluir "${esc(m.name||'')}"</div>
    <div class="modal-sub">O espaço e ${n} contrato${n!==1?'s':''} serão excluídos para você e para todos com acesso. Esta ação não pode ser desfeita.</div>
    <div class="modal-actions"><button class="btn-danger" onclick="doDeleteSpace(${spaceId})">Excluir</button><button class="btn-ghost" onclick="closeModal()">Cancelar</button></div></div>`);
}
async function doDeleteSpace(spaceId){
  try{ await API.deleteSpace(spaceId); closeModal(); closeDrawer(); S.view='planilhas'; S.folder=null; applyWorkspace(await API.loadSpaces()); showToast('Espaço excluído','var(--red)'); }
  catch(e){ showToast(e.message,'var(--red)'); }
}
async function renameSharedRoot(fid,name){
  const n=DATA.folders.find(x=>x.id===fid); if(!n||!n.space) return false;
  try{ await API.renameSpace(n.space.id,name); n.name=name; const m=spaceMeta(n.space.id); if(m) m.name=name; return true; }
  catch(e){ showToast(e.message,'var(--red)'); return false; }
}
