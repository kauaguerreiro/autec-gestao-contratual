/* Autec — Estado, utilitários, árvore de pastas e navegação */
// ── STATE ──
const S = {
  folder: null,
  file: null,
  sort: 'nome',
  view: 'planilhas',
  prevView: 'planilhas',
  search: '',
  expandedFolders: new Set(),
  drawerMode: null,
  bannerDismissed: false
};

// ── HELPERS ──
function fmtDate(d){
  if(!d||d==='—') return '—';
  const[y,m,day]=d.split('-'); return `${day}/${m}/${y}`;
}
function daysUntil(d){
  if(!d||d==='—') return null;
  const[y,m,day]=d.split('-').map(Number);
  const end=new Date(y,m-1,day), now=new Date(); now.setHours(0,0,0,0);
  return Math.round((end-now)/86400000);
}
function parseVal(v){
  if(!v||v==='—'||v==='Variável') return 0;
  return parseFloat(v.replace(/[^\d,]/g,'').replace(',','.'))||0;
}
// dinheiro: completo e abreviado (a partir de R$ 10 mil)
const brl=n=>n>0?n.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' '):'—';
const brlShort=n=>n>=1e6?'R$ '+(n/1e6).toLocaleString('pt-BR',{maximumFractionDigits:1})+' mi':n>=1e4?'R$ '+(n/1e3).toLocaleString('pt-BR',{maximumFractionDigits:1})+' mil':brl(n);
const scriptLoads=new Map(); // endereço -> carregamento em andamento ou concluído
/** Carrega um script externo uma vez só. Se falhar, a próxima chamada tenta de novo. */
function loadScriptOnce(src,check,msg='Não foi possível carregar um componente. Verifique a internet.'){
  if(check()) return Promise.resolve();
  if(!scriptLoads.has(src)) scriptLoads.set(src,new Promise((res,rej)=>{
    const el=document.createElement('script'); el.src=src; el.async=true;
    const fail=()=>{ scriptLoads.delete(src); el.remove(); rej(new Error(msg)); };
    el.onload=()=>check()?res():fail(); el.onerror=fail;
    document.head.appendChild(el);
  }));
  return scriptLoads.get(src);
}
function findFolder(id,nodes=DATA.folders){
  for(const n of nodes){if(n.id===id) return n; if(n.children){const f=findFolder(id,n.children); if(f) return f;}} return null;
}
function getFolderPath(id,nodes=DATA.folders,path=[]){
  for(const n of nodes){const p=[...path,n]; if(n.id===id) return p; if(n.children){const f=getFolderPath(id,n.children,p); if(f) return f;}} return null;
}
function getAllDescendantFiles(fid){
  const files=DATA.files[fid]||[];
  const folder=findFolder(fid);
  if(!folder||!folder.children) return files;
  return files.concat(...folder.children.map(c=>getAllDescendantFiles(c.id)));
}
function countFiles(fid){
  return getAllDescendantFiles(fid).length;
}
function findFile(id){
  for(const arr of Object.values(DATA.files)){const f=arr.find(x=>x.id===id); if(f) return f;} return null;
}
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function todayISO(){const t=new Date();return `${t.getFullYear()}-${String(t.getMonth()+1).padStart(2,'0')}-${String(t.getDate()).padStart(2,'0')}`;}
function allFilesList(){return Object.values(DATA.files).flat();}
function fileFolderId(fileId){for(const [k,arr] of Object.entries(DATA.files)){if(arr.some(x=>x.id===fileId)) return k;} return null;}
const DEFAULT_ALERT_DAYS=30;
function alertDaysFor(fid){
  const path=getFolderPath(fid)||[];
  for(let i=path.length-1;i>=0;i--){const a=DATA.alerts[path[i].id]; if(a) return a;}
  return DATA.alerts.__global||DEFAULT_ALERT_DAYS;
}
// ── Vínculos entre documentos (contrato principal ↔ aditivos/distratos) ──
function childrenOf(id){return allFilesList().filter(x=>x.parentId===id&&x.id!==id);}
function parentOf(f){return f&&f.parentId?findFile(f.parentId):null;}
// Distrato/resilição vinculado que encerra o contrato
function terminationDoc(f){
  if(!f) return null;
  if(f.contractType==='Distrato') return f;
  const root=f.contractType==='Principal'?f:parentOf(f);
  if(!root) return null;
  return childrenOf(root.id).find(x=>x.contractType==='Distrato')||null;
}
// Término efetivo: considera prorrogações feitas por aditivos vinculados
function effEnd(f){
  const root=f.contractType==='Principal'?f:(parentOf(f)||f);
  const ends=[root,...childrenOf(root.id).filter(x=>x.contractType==='Aditivo'),f]
    .map(x=>x.endDate).filter(d=>d&&d!=='—');
  if(f.contractType==='Principal'||f.contractType==='Aditivo'){
    // sem término definido em nenhum documento = prazo indeterminado
    if(!ends.length) return '—';
    return ends.sort().pop();
  }
  return f.endDate||'—';
}
// Status efetivo:
//  Encerrado = existe distrato/resilição vinculado (ou o próprio documento é o distrato)
//  Vencido   = prazo passou, mas não há distrato
//  Vencendo  = dentro da janela de alerta
function st(f){
  if(f.statusMode==='manual') return f.status;
  if(f.hasBlob&&!f.aiAt&&!f.manualAt&&(!f.endDate||f.endDate==='—')) return 'pending';
  if(terminationDoc(f)) return 'expired';
  const d=daysUntil(effEnd(f));
  if(d===null) return 'active';
  if(d<0) return 'overdue';
  if(d<=alertDaysFor(fileFolderId(f.id))) return 'expiring';
  return 'active';
}
function daysLabel(d){
  if(d===null) return '—';
  if(d<0) return `Venceu há ${-d} dia${d===-1?'':'s'}`;
  if(d===0) return 'Vence hoje';
  if(d===1) return 'Vence amanhã';
  return `${d} dias`;
}

// ── BADGE BUILDERS ──
const STATUS_LBL={active:'Ativo',expiring:'Vencendo',overdue:'Vencido',expired:'Encerrado',pending:'Não lido'};
function typeBadge(t){
  const map={Principal:'badge-principal',Aditivo:'badge-aditivo',Distrato:'badge-distrato'};
  return `<span class="badge ${map[t]||'badge-outro'}"><span class="badge-dot"></span>${t}</span>`;
}
function statusBadge(s){
  const map={active:'badge-active',expiring:'badge-expiring',overdue:'badge-overdue',expired:'badge-expired',pending:'badge-pending'};
  const lbl=STATUS_LBL;
  return `<span class="badge ${map[s]||'badge-outro'}"><span class="badge-dot"></span>${lbl[s]||'—'}</span>`;
}

// ── NAV TREE ──
const ICONS={
  building:`<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><rect x="2" y="4" width="12" height="11" rx="1" stroke="currentColor" stroke-width="1.3"/><path d="M5 4V3a1 1 0 011-1h4a1 1 0 011 1v1" stroke="currentColor" stroke-width="1.3"/><path d="M6 9h4M8 7v4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  truck:`<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><rect x="1" y="5" width="10" height="7" rx="1" stroke="currentColor" stroke-width="1.3"/><path d="M11 7l3 2v3h-3V7z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><circle cx="4" cy="13" r="1.5" fill="currentColor"/><circle cx="12" cy="13" r="1.5" fill="currentColor"/></svg>`,
  users:`<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><circle cx="6" cy="5" r="3" stroke="currentColor" stroke-width="1.3"/><path d="M1 14a5 5 0 0110 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><circle cx="13" cy="6" r="2" stroke="currentColor" stroke-width="1.3"/><path d="M15 14a3 3 0 00-4-2.8" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`,
  briefcase:`<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><rect x="1" y="5" width="14" height="9" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M5 5V4a1 1 0 011-1h4a1 1 0 011 1v1" stroke="currentColor" stroke-width="1.3"/><path d="M1 9h14" stroke="currentColor" stroke-width="1.3"/></svg>`,
  folder:`<svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M2 4a1 1 0 011-1h3l2 2h5a1 1 0 011 1v6a1 1 0 01-1 1H3a1 1 0 01-1-1V4z" stroke="currentColor" stroke-width="1.3"/></svg>`
};

// ── ACESSO RÁPIDO (lateral) ──
// A lateral não lista a árvore de pastas: as pastas são navegadas na área principal, como no OneDrive.
// Aqui ficam só os últimos espaços/pastas abertos, no máximo 5.
const RECENT_KEY='autec_recent_folders';
function recentFolders(){ try{ return (JSON.parse(LS.getItem(RECENT_KEY)||'[]')||[]).filter(id=>findFolder(id)).slice(0,5); }catch(e){ return []; } }
function rememberFolder(id){ if(!id) return; try{ LS.setItem(RECENT_KEY,JSON.stringify([id,...recentFolders().filter(x=>x!==id)].slice(0,5))); }catch(e){} }
function buildQuickAccess(){
  return recentFolders().map(id=>{
    const n=findFolder(id), path=getFolderPath(id)||[], parent=path.slice(0,-1).map(x=>x.name).join(' / ');
    const act=S.view==='folder'&&S.folder===id;
    return `<div class="qa-item ${act?'active':''}" onclick="selectFolder('${id}')" title="${esc(path.map(x=>x.name).join(' / '))}" ondragover="dndOver(event,'${id}')" ondragleave="dndLeave(event)" ondrop="dndDrop(event,'${id}')">
      <span class="qa-ico">${ICONS.folder}</span>
      <span class="qa-text"><span class="qa-name">${esc(n.name)}</span>${parent?`<span class="qa-path">${esc(parent)}</span>`:''}</span>
      ${n.space?`<span class="tree-shared">${n.space.role==='viewer'?IC_EYE:IC_SHARE}</span>`:''}
    </div>`;
  }).join('');
}

function renderNav(){
  const html=buildQuickAccess();
  document.getElementById('navTree').innerHTML=html;
  document.getElementById('navQaLabel')?.classList.toggle('hidden',!html);
  updateNavActive();
}
function updateNavActive(){
  const map={vencimentos:'navVenc',relatorios:'navRel',planilhas:'navPlan',files:'navFiles',folder:'navFiles'};
  document.body.classList.toggle('explorer',S.view==='files'||S.view==='folder');
  ['navVenc','navRel','navPlan','navFiles'].forEach(id=>document.getElementById(id)?.classList.toggle('active',map[S.view]===id));
}

// ── FOLDER NAVIGATION ──
function clearSearch(){
  S.search='';
  const inp=document.getElementById('searchInput'); if(inp) inp.value='';
}
function selectFolder(id){
  closeNav();
  if(id&&id===S.folder&&S.view==='folder') return;
  clearSearch(); if(S.sel) S.sel.clear();
  S.view=id?'folder':'planilhas'; if(!id) S.sheet=null;
  S.folder=id; S.file=null; S.bannerDismissed=false;
  if(id){ S.expandedFolders.add(id); rememberFolder(id); }
  renderNav(); renderBreadcrumb(); renderWorkspace(); closeDrawer();
}
function toggleNav(){document.body.classList.toggle('nav-open');}
function closeNav(){document.body.classList.remove('nav-open');}
function goView(v){closeNav(); clearSearch(); if(S.sel) S.sel.clear(); S.view=v; S.folder=null; S.file=null; S.bannerDismissed=false; renderNav(); renderBreadcrumb(); renderWorkspace(); closeDrawer();}
function goHome(){goPlanilhas();}
function goVencimentos(){goView('vencimentos');}
function goRelatorios(){goView('relatorios');}
function refreshAll(){renderNav(); renderBreadcrumb(); renderWorkspace(); updateExpiringCount();}
function updateExpiringCount(){
  const el=document.getElementById('expiringNavCount');
  const n=allFilesList().filter(f=>st(f)==='expiring').length;
  if(el){el.textContent=n; el.style.display=n?'':'none';}
}

// ── BREADCRUMB ──
function renderBreadcrumb(){
  const nb=document.querySelector('#tbNewFolder span'); if(nb) nb.textContent=newFolderLabel();
  const el=document.getElementById('breadcrumb');
  const titles={vencimentos:'Vencimentos',relatorios:'Relatórios',planilhas:'Painel de controle',search:'Resultados da busca',files:'Todos os arquivos'};
  const cs=S.view==='planilhas'&&S.sheet&&typeof shFind==='function'&&shFind(S.sheet);
  if(cs){el.innerHTML=`<span class="bc-item" onclick="goHome()">Início</span><span class="bc-sep">›</span><span class="bc-item" onclick="goPlanilhas()">Painel de controle</span><span class="bc-sep">›</span><span class="bc-item last">${esc(cs.sh.name)}</span>`; return;}
  if(S.view==='files'||S.view==='folder'){el.innerHTML=`<span class="bc-item last">Arquivos</span>`; return;}
  if(S.view!=='folder'||!S.folder){
    el.innerHTML=S.view==='planilhas'?`<span class="bc-item last">Painel de controle</span>`:`<span class="bc-item" onclick="goHome()">Início</span><span class="bc-sep">›</span><span class="bc-item last">${titles[S.view]||''}</span>`;
    return;
  }
  const path=getFolderPath(S.folder)||[];
  let h=`<span class="bc-item" onclick="goHome()">Início</span>`;
  path.forEach((n,i)=>{
    h+=`<span class="bc-sep">›</span>`;
    if(i===path.length-1) h+=`<span class="bc-item last">${esc(n.name)}</span>`;
    else h+=`<span class="bc-item" onclick="selectFolder('${n.id}')">${esc(n.name)}</span>`;
  });
  el.innerHTML=h;
}

// ── WORKSPACE RENDERER ──
function renderWorkspace(){
  const el=document.getElementById('workspaceContent');
  updateExpiringCount();
  if(S.view==='search') renderSearch(el);
  else if(S.view==='vencimentos') renderVencimentos(el);
  else if(S.view==='relatorios') renderRelatorios(el);
  else if(S.view==='planilhas') renderPlanilhas(el);
  else if(S.view==='files'||(S.view==='folder'&&S.folder&&findFolder(S.folder))){ renderExplorer(el); el.insertAdjacentHTML('afterbegin',explorerHead()); return; }
  else {S.view='planilhas'; S.folder=null; S.sheet=null; renderPlanilhas(el);}
  if(S.view!=='relatorios'&&S.view!=='planilhas') el.insertAdjacentHTML('afterbegin',pageHead());
}

function pageHead(){
  const hoje=new Date().toLocaleDateString('pt-BR',{day:'2-digit',month:'long',year:'numeric'});
  let t='',sub='';
  if(S.view==='vencimentos'){t='Vencimentos'; sub='Prazos e alertas de vencimento.';}
  else if(S.view==='relatorios'){t='Relatórios'; sub='Carteira por unidade, região e fornecedor: contratos ativos, vencidos e encerrados.';}
  else if(S.view==='search'){t='Resultados da busca'; sub='Contratos que correspondem ao termo pesquisado.';}
  else { const f=findFolder(S.folder); const p=(getFolderPath(S.folder)||[]).slice(0,-1).map(n=>n.name).join(' / ');
    t=f?f.name:''; sub=p?`Em ${p}`:'Espaço de trabalho'; }
  return `<div class="page-head"><div><h1 class="page-title">${esc(t)}</h1><div class="page-sub">${esc(sub)}</div></div>${S.view==='vencimentos'?`<button class="tb-btn tb-btn-primary" onclick="openAvisos()"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M4 6.5a4 4 0 018 0c0 3.5 1.5 4.5 1.5 4.5h-11S4 10 4 6.5zM6.5 13.5a1.6 1.6 0 003 0" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Avisos de vencimento</span></button>`:`<div class="page-meta">${hoje}</div>`}</div>`;
}
