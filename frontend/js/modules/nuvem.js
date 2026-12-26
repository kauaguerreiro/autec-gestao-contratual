/* Autec — Traz para a nuvem (Supabase) os contratos guardados só neste navegador */
// A cópia deste navegador nunca é apagada aqui: se algo falhar no meio, é só tentar de novo.
const NUVEM={busy:false};
const nuvemKey=()=>'autec_nuvem_'+(getSession()?.id||'');

/** Conta local com o mesmo e-mail de quem entrou e que tem algum conteúdo. */
function nuvemLocalData(){
  const email=(getSession()?.email||'').toLowerCase(), u=getUsers().find(x=>x.email===email);
  if(!u) return null;
  try{
    const d=JSON.parse(LS.getItem(dataKeyFor(u.id))||'null');
    if(!d||!Array.isArray(d.folders)||!d.files) return null;
    const docs=Object.values(d.files).flat();
    return docs.length||d.folders.length||Object.keys(d.sheets||{}).length?{d,docs}:null;
  }catch(e){ return null; }
}
/** Troca os identificadores por outros próprios da conta na nuvem (sempre os mesmos: repetir não duplica). */
function nuvemRemap(d,suffix){
  const ids=new Set(Object.values(d.files).flat().map(f=>f.id));
  (function walk(ns){ ns.forEach(n=>{ ids.add(n.id); walk(n.children||[]); }); })(d.folders);
  const to=id=>ids.has(id)&&id!=='root'?id+suffix:id;
  return (function deep(v){
    if(typeof v==='string') return to(v);
    if(Array.isArray(v)) return v.map(deep);
    if(v&&typeof v==='object') return Object.fromEntries(Object.entries(v).map(([k,x])=>[to(k),deep(x)]));
    return v;
  })(d);
}
function nuvemOffer(){
  if(!API.cloud||LS.getItem(nuvemKey())) return;
  const L=nuvemLocalData(); if(!L) return;
  const mb=L.docs.reduce((t,f)=>t+(f.hasBlob?Number(f.size)||0:0),0)/1048576;
  makeModal(`<div class="modal" style="max-width:460px">
    <div class="modal-title">Trazer seus contratos para a nuvem?</div>
    <div class="modal-sub">Encontramos ${L.docs.length} contrato${L.docs.length===1?'':'s'}${mb>=0.1?` (${mb.toLocaleString('pt-BR',{maximumFractionDigits:1})} MB)`:''} guardado${L.docs.length===1?'':'s'} só neste navegador. Eles passam para a sua conta e você abre de qualquer computador. A cópia daqui continua.</div>
    <div class="modal-err" id="nvErr"></div>
    <div class="modal-actions"><button class="btn-save" id="nvGo" onclick="nuvemImport()">Trazer agora</button><button class="btn-ghost" onclick="closeModal()">Agora não</button></div>
  </div>`);
}
async function nuvemImport(){
  if(NUVEM.busy) return; NUVEM.busy=true;
  const btn=document.getElementById('nvGo'), say=t=>{ if(btn){ btn.disabled=true; btn.textContent=t; } };
  const uid=getSession()?.id, suffix='-u'+uid; let failed=0, why='';
  try{
    const L=nuvemLocalData(), d=nuvemRemap(L.d,suffix), sp=personalSpace();
    const have=new Set(allFilesList().map(f=>f.id));
    // pastas primeiro (as que já vieram antes ficam como estão)
    const addFolders=(src,dst)=>src.forEach(n=>{ const e=dst.find(x=>x.id===n.id); if(e) addFolders(n.children||[],e.children||(e.children=[])); else dst.push(n); });
    addFolders(d.folders,DATA.folders);
    const todo=Object.entries(d.files).flatMap(([k,l])=>l.filter(f=>!have.has(f.id)).map(f=>[k,f]));
    let i=0;
    for(const [k,f] of todo){
      say(`Enviando ${++i} de ${todo.length}…`);
      if(getSession()?.id!==uid) return; // saiu da conta no meio
      if(f.hasBlob){
        try{
          const blob=await blobDB.getLocal(f.id.slice(0,-suffix.length));
          if(blob) await API.putFile(sp.id,f.id,blob); else f.hasBlob=false;
        }catch(e){ failed++; why=e.message; if(e.status===0||e.status===401||e.status===507) break; continue; }
      }
      (DATA.files[k]=DATA.files[k]||[]).push(f);
    }
    if(getSession()?.id!==uid) return;
    ['alerts','sheets','vendors'].forEach(kind=>Object.entries(d[kind]||{}).forEach(([k,v])=>{ if(DATA[kind][k]===undefined) DATA[kind][k]=v; }));
    saveData(); await API.flush();
    const safe=API.isSaved(); refreshAll();
    if(!safe||failed){
      const e=document.getElementById('nvErr');
      if(e){ e.textContent=!safe?'Não foi possível salvar tudo na nuvem. Tente de novo.':`${failed} arquivo${failed===1?' não foi':'s não foram'}. ${why} Você pode tentar de novo.`; e.style.display='block'; }
      if(btn){ btn.disabled=false; btn.textContent='Tentar de novo'; }
      return;
    }
    LS.setItem(nuvemKey(),todayISO()); closeModal(); showToast('Seus contratos já estão na nuvem','var(--green)');
  }catch(e){
    const el=document.getElementById('nvErr'); if(el){ el.textContent=e.message; el.style.display='block'; }
    if(btn){ btn.disabled=false; btn.textContent='Tentar de novo'; }
  }finally{ NUVEM.busy=false; }
}
