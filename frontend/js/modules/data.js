/* Autec — Dados e persistência (sem dados de exemplo) */
// ── DATA ──
// Começa vazio: a plataforma mostra apenas o que for inserido nela.
const DATA = { folders:[], files:{ root:[] } };

DATA.alerts={};
DATA.sheets={}; // planilhas de controle por pasta (ver sheets.js)
DATA.vendors={}; // fornecedores por pasta e CNPJ: documentos com validade (ver gestao.js)

// Remove os dados de exemplo das versões antigas: só aparece o que foi inserido na plataforma.
const SAMPLE_DOC_IDS=new Set(['c1','c2','c3','c4','c5','c6','c7','c8','c9','c10','c11','c12','c13','c14','c15','c16']);
const SAMPLE_FOLDER_IDS=new Set(['f1','f1a','f1a1','f1a2','f1b','f1b1','f1b2','f1c','f2','f2a','f2b','f3','f4']);
function purgeSampleData(){
  let changed=false;
  for(const k of Object.keys(DATA.files)){
    const before=DATA.files[k].length;
    DATA.files[k]=DATA.files[k].filter(f=>!(SAMPLE_DOC_IDS.has(f.id)&&!f.hasBlob));
    if(DATA.files[k].length!==before) changed=true;
  }
  const prune=nodes=>nodes.filter(n=>{
    n.children=prune(n.children||[]);
    const empty=!(DATA.files[n.id]||[]).length&&!n.children.length;
    if(SAMPLE_FOLDER_IDS.has(n.id)&&empty){ delete DATA.files[n.id]; delete DATA.alerts[n.id]; changed=true; return false; }
    return true;
  });
  DATA.folders=prune(DATA.folders);
  return changed;
}


// ── PERSISTÊNCIA (dados no localStorage, arquivos no IndexedDB) ──
// Modo local: cada conta tem seus próprios dados neste navegador (autec_data_v1_<id do usuário>).
const DATA_KEY_LEGACY='autec_data_v1'; // versões antigas guardavam tudo numa chave só, compartilhada
let localUserId=null;
function dataKeyFor(uid){ return DATA_KEY_LEGACY+'_'+uid; }
function saveData(){
  // modo servidor: envia ao back-end (com pequeno atraso para agrupar alterações)
  if(API.online){ if(API.authed) API.scheduleSave(editableSpaces); return; }
  if(!localUserId) return; // ninguém conectado: nada a salvar
  try{ LS.setItem(dataKeyFor(localUserId), JSON.stringify({folders:DATA.folders,files:DATA.files,alerts:DATA.alerts,sheets:DATA.sheets,vendors:DATA.vendors})); }
  catch(e){ showToast('Não foi possível salvar os dados neste navegador','var(--red)'); }
}
function clearData(){ DATA.folders=[]; DATA.files={root:[]}; DATA.alerts={}; DATA.sheets={}; DATA.vendors={}; }
function loadData(){
  clearData();
  if(API.online||!localUserId) return; // modo servidor: dados chegam após o login (applyWorkspace)
  const key=dataKeyFor(localUserId);
  // migração: os dados da chave antiga (compartilhada) passam para a primeira conta que entrar
  if(LS.getItem(key)===null&&LS.getItem(DATA_KEY_LEGACY)!==null){
    LS.setItem(key,LS.getItem(DATA_KEY_LEGACY)); LS.removeItem(DATA_KEY_LEGACY);
  }
  try{
    const r=JSON.parse(LS.getItem(key)||'null');
    if(r&&Array.isArray(r.folders)&&r.files){ DATA.folders=r.folders; DATA.files=r.files; DATA.alerts=r.alerts||{}; DATA.sheets=r.sheets||{}; DATA.vendors=r.vendors||{}; }
  }catch(e){}
  normalizeData();
}
/** Modo local: carrega os dados da conta que acabou de entrar (ou limpa a tela ao sair). */
function useLocalUser(uid){
  if(API.online) return;
  localUserId=uid||null;
  aiQueue.splice(0);
  loadData(); relinkAll();
  allFilesList().forEach(f=>{ if(f.processing==='processing'){ if(f.hasBlob&&aiAvailable()) setTimeout(()=>enqueueAI(f.id),800); else f.processing=f.hasBlob?'pending':'done'; } });
  if(localUserId&&aiAvailable()) setTimeout(refineObjects,2000);
  S.view='planilhas'; S.folder=null; S.file=null;
  refreshAll();
}
/** Modo local: apaga os contratos e arquivos de uma conta neste navegador. */
function wipeLocalUserData(uid){
  try{
    const r=JSON.parse(LS.getItem(dataKeyFor(uid))||'null');
    if(r&&r.files) Object.values(r.files).flat().forEach(f=>{ if(f&&f.hasBlob) blobDB.del(f.id); });
  }catch(e){}
  LS.removeItem(dataKeyFor(uid));
}
/** Recebe os espaços do servidor (pessoal + compartilhados) e atualiza a tela. */
function applyWorkspace(res){
  const ws=mergeSpaces((res&&res.spaces)||[]);
  DATA.folders=ws.folders; DATA.files=ws.files; DATA.alerts=ws.alerts; DATA.sheets=ws.sheets; DATA.vendors=ws.vendors||{};
  API.setSnapshots(splitSpaces());
  normalizeData();
  relinkAll();
  allFilesList().forEach(f=>{ if(f.processing==='processing'&&f.hasBlob&&canEditFile(f.id)) setTimeout(()=>enqueueAI(f.id),800); });
  if(aiAvailable()) setTimeout(refineObjects,2000);
  if(S.view==='folder'&&!findFolder(S.folder)){S.view='planilhas'; S.folder=null;}
  refreshAll();
}
window.applyWorkspace=applyWorkspace;
/** Ajustes e migrações aplicados a dados antigos. */
function normalizeData(){
  if(!DATA.files.root) DATA.files.root=[];
  if(purgeSampleData()) saveData();
  if(!DATA.alerts) DATA.alerts={};
  let changed=false;
  Object.values(DATA.files).flat().forEach(f=>{
    if(f.payment&&f.payment!=='—'){const p=normalizePayment(f.payment); if(p!==f.payment){f.payment=p; changed=true;}}
    if(f.aiAt&&f.object){const o=shortObject(f.object); if(o!==f.object){f.object=o; changed=true;}}
    if(f.hasBlob&&!f.aiAt&&!f.manualAt&&f.processing==='done'){
      f.processing='pending'; f.confidence=0;
      if(f.startDate&&f.startDate===f.updatedAt) f.startDate='—'; // data de envio gravada por engano como início
      changed=true;
    }
  });
  Object.values(DATA.files).flat().forEach(f=>{
    if(!f.aiAt&&f.hasBlob&&f.contractType==='Principal'){const g=guessTypeFromName(f.name); if(g!=='Principal'){f.contractType=g; changed=true;}}
  });
  if(changed) saveData();
}
function pendingFiles(list){return (list||allFilesList()).filter(f=>f.hasBlob&&f.processing==='pending'&&canEditFile(f.id));}
function readFolderUnread(fid){
  aiConfigPrompted=false;
  const ids=(DATA.files[fid]||[]).filter(x=>x.hasBlob&&['pending','error'].includes(x.processing)&&canEditFile(x.id)).map(x=>x.id);
  ids.forEach(id=>enqueueAI(id));
  if(ids.length) showToast(`${ids.length} documento${ids.length>1?'s':''} na fila de leitura da IA`,'var(--blue)');
}
function readAllPending(scope){
  const cf=curFolderId();
  const ids=(scope==='folder'&&cf&&cf!=='root'?pendingFiles(getAllDescendantFiles(cf)):pendingFiles()).map(f=>f.id);
  aiConfigPrompted=false; ids.forEach(id=>enqueueAI(id));
  showToast(`${ids.length} contrato${ids.length>1?'s':''} na fila de leitura da IA`,'var(--blue)');
}
function pendingBanner(list,scope){
  const n=pendingFiles(list).length; if(!n) return '';
  return `<div class="pending-banner">
    <span class="pending-ico">${IC.info}</span>
    <div class="pending-txt"><strong>${n} contrato${n>1?'s ainda não foram lidos':' ainda não foi lido'} pela IA</strong><span>Valor, datas, partes e tipo ficam vazios até a leitura.</span></div>
    <button class="btn-save" onclick="readAllPending('${scope}')">Ler ${n>1?'todos':''} agora</button>
  </div>`;
}
const blobDB={
  db:null,
  open(){return new Promise((res,rej)=>{
    if(this.db) return res(this.db);
    if(!window.indexedDB) return rej(new Error('IndexedDB indisponível'));
    const r=indexedDB.open('autec_files',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('files');
    r.onsuccess=()=>{this.db=r.result;res(this.db);};
    r.onerror=()=>rej(r.error);
  });},
  mem:new Map(), // reserva quando o IndexedDB está bloqueado (arquivos ficam só até fechar a página)
  async put(id,blob,folderId){
    if(API.online){ const sp=spaceOfFolder(folderId); if(!sp) throw new Error('Pasta não encontrada'); await API.putFile(sp.id,id,blob); return; }
    this.mem.set(id,blob);
    try{const db=await this.open();await new Promise((res,rej)=>{const tx=db.transaction('files','readwrite');tx.objectStore('files').put(blob,id);tx.oncomplete=()=>res();tx.onerror=()=>rej(tx.error);tx.onabort=()=>rej(tx.error);});this.mem.delete(id);}
    catch(e){ if(!this.warned){this.warned=true; setTimeout(()=>showToast('Este navegador não permite guardar arquivos: eles ficarão disponíveis só até fechar a página','var(--amber)'),1500);} }
  },
  async get(id){ return API.online?API.getFile(id):this.getLocal(id); },
  async getLocal(id){
    if(this.mem.has(id)) return this.mem.get(id);
    try{const db=await this.open();return await new Promise((res,rej)=>{const q=db.transaction('files').objectStore('files').get(id);q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error);});}
    catch(e){return undefined;}
  },
  async del(id){if(API.online) return; /* no servidor, o arquivo é apagado junto com o documento ao salvar */ this.mem.delete(id); try{const db=await this.open();db.transaction('files','readwrite').objectStore('files').delete(id);}catch(e){}}
};
