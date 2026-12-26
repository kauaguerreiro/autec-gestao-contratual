/* Autec — Busca dentro dos documentos (sem IA)
   O texto de cada PDF/Word é lido uma vez no próprio navegador (pdf.js) e guardado.
   Modo local: guardado no IndexedDB, junto com os arquivos. Modo servidor: só na memória
   desta aba (o servidor guarda tudo criptografado; o texto puro não fica no computador).
   Supabase: guardado no banco, com o mesmo controle de acesso do contrato. */
const FT={map:new Map(),busy:false,done:0,total:0,started:false,scan:0};
const FT_MAX_PAGES=200;
const ftNorm=s=>String(s||'').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g,'').replace(/\s+/g,' ');
const ftSig=f=>`${f.size||0}|${f.uploadedAt||''}|${f.type||''}`;

const ftDB={
  db:null,
  open(){ return new Promise((res,rej)=>{
    if(this.db) return res(this.db);
    if(!window.indexedDB) return rej(new Error('IndexedDB indisponível'));
    const r=indexedDB.open('autec_text',1);
    r.onupgradeneeded=()=>r.result.createObjectStore('txt');
    r.onsuccess=()=>{ this.db=r.result; res(this.db); };
    r.onerror=()=>rej(r.error);
  }); },
  async all(){ try{ const db=await this.open(); return await new Promise((res,rej)=>{ const out=new Map(), q=db.transaction('txt').objectStore('txt').openCursor();
    q.onsuccess=()=>{ const c=q.result; if(c){ out.set(c.key,c.value); c.continue(); } else res(out); }; q.onerror=()=>rej(q.error); }); }catch(e){ return new Map(); } },
  async put(id,v){ try{ const db=await this.open(); db.transaction('txt','readwrite').objectStore('txt').put(v,id); }catch(e){} },
  async del(id){ try{ const db=await this.open(); db.transaction('txt','readwrite').objectStore('txt').delete(id); }catch(e){} },
};

async function ftExtract(f){
  const blob=await blobDB.get(f.id); if(!blob) return null;
  const t=(f.type||'pdf').toLowerCase();
  if(t==='pdf'){
    const lib=await loadPdfJs();
    const pdf=await lib.getDocument({data:new Uint8Array(await blob.arrayBuffer()),verbosity:0,isEvalSupported:false}).promise;
    const parts=[];
    for(let p=1;p<=Math.min(pdf.numPages,FT_MAX_PAGES);p++){
      const pg=await pdf.getPage(p), tc=await pg.getTextContent();
      parts.push(tc.items.map(it=>it.str+(it.hasEOL?'\n':' ')).join('')); pg.cleanup();
    }
    pdf.destroy();
    return parts.join('\n');
  }
  try{ return await docText(f,blob); }catch(e){ return ''; }
}

/** Lê, em segundo plano e um por vez, os documentos que ainda não têm o texto guardado. */
async function ftIndexAll(){
  if(FT.busy) return;
  FT.busy=true;
  try{
    if(!FT.started){ FT.started=true; if(!API.online) (await ftDB.all()).forEach((v,k)=>FT.map.set(k,v)); }
    const files=allFilesList().filter(f=>f.hasBlob&&['pdf','docx','doc'].includes((f.type||'').toLowerCase()));
    const todo=files.filter(f=>FT.map.get(f.id)?.sig!==ftSig(f));
    // no Supabase, o texto já lido por alguém vem do banco: só os documentos novos são baixados
    if(API.cloud&&todo.length){
      try{ const got=await API.texts(todo.map(f=>f.id)); for(let i=todo.length-1;i>=0;i--){ const v=got[todo[i].id]; if(v&&v.sig===ftSig(todo[i])){ FT.map.set(todo[i].id,v); todo.splice(i,1); } } }catch(e){}
    }
    FT.total=todo.length; FT.done=0;
    for(const f of todo){
      let text='', ok=false;
      try{ const x=await ftExtract(f); ok=x!==null; text=x||''; }catch(e){ text=''; }
      const v={sig:ftSig(f),text:text.slice(0,600000),at:todayISO()};
      FT.map.set(f.id,v); if(!API.online) ftDB.put(f.id,v);
      else if(API.cloud&&ok&&canEditFile(f.id)) API.putText(f.id,v.sig,v.text).catch(()=>{});
      FT.done++;
      if(S.view==='search'&&FT.done%5===0) renderWorkspace();
      await new Promise(r=>setTimeout(r,0));
    }
    const live=new Set(files.map(f=>f.id));
    [...FT.map.keys()].forEach(k=>{ if(!live.has(k)){ FT.map.delete(k); if(!API.online) ftDB.del(k); } });
    FT.scan=files.filter(f=>(FT.map.get(f.id)?.text||'').replace(/\s/g,'').length<40).length;
  }finally{ FT.busy=false; FT.total=0; if(S.view==='search') renderWorkspace(); const pi=document.getElementById('palInput'); if(pi&&typeof filterPalette==='function') filterPalette(pi.value); }
}

/** Documentos cujo texto tem o termo (ou, se não tiver a frase, todas as palavras). */
function ftSearch(term,limit=60){
  const q=ftNorm(term).trim(); if(q.length<3) return [];
  const toks=q.split(' ').filter(t=>t.length>1);
  const out=[];
  for(const f of allFilesList()){
    const v=FT.map.get(f.id); if(!v||!v.text) continue;
    const n=v.norm||(v.norm=ftNorm(v.text));
    let w=q, at=n.indexOf(q);
    if(at<0){ if(!toks.length||!toks.every(t=>n.includes(t))) continue; w=toks[0]; at=n.indexOf(w); }
    const len=w.length; let count=0; for(let i=at;i>=0&&count<99;i=n.indexOf(w,i+len)) count++;
    out.push({f,at,len,count:Math.max(1,count),snip:ftSnippet(v,n,at,len)});
    if(out.length>=limit) break;
  }
  return out.sort((a,b)=>b.count-a.count);
}
/** Trecho em volta do achado, com o termo destacado (o texto original mantém acentos). */
function ftSnippet(v,n,at,len){
  // o texto normalizado tem o mesmo comprimento do original, exceto espaços repetidos; refaz o original no mesmo formato
  const o=v.flat||(v.flat=String(v.text).replace(/\s+/g,' '));
  const same=o.length===n.length, src=same?o:n;
  const a=Math.max(0,at-70), b=Math.min(src.length,at+len+90);
  return `${a>0?'…':''}${esc(src.slice(a,at))}<mark>${esc(src.slice(at,at+len))}</mark>${esc(src.slice(at+len,b))}${b<src.length?'…':''}`;
}

/** Bloco da tela de busca: o que foi achado dentro dos documentos. */
function ftResultsHtml(term,skip){
  if(!FT.started&&!FT.busy) setTimeout(ftIndexAll,0);
  const hits=ftSearch(term).filter(h=>!skip.has(h.f.id));
  const reading=FT.busy&&FT.total?`<span class="ft-reading"><span class="ft-spin"></span>Lendo os documentos… ${FT.done} de ${FT.total}</span>`:'';
  const scan=!FT.busy&&FT.scan?`<p class="ft-note">${FT.scan===1?'1 documento parece digitalizado':FT.scan+' documentos parecem digitalizados'} (imagem), sem texto para buscar.</p>`:'';
  if(ftNorm(term).trim().length<3) return '';
  return `<section class="ft-box">
    <header class="ft-head"><div><h3>Dentro dos documentos</h3><p>O texto de cada PDF ou Word, lido no seu navegador, sem IA.</p></div>${reading}</header>
    ${hits.length?`<div class="ft-list">${hits.map(h=>{ const fid=fileFolderId(h.f.id), path=fid&&fid!=='root'?(getFolderPath(fid)||[]).map(n=>n.name).join(' › '):'Sem pasta';
      return `<button class="ft-row" onclick="selectFile('${h.f.id}')">
        <span class="ft-top">${FILE_SVG((h.f.type||'pdf').toLowerCase(),16)}<span class="ft-name">${esc(h.f.name)}</span><span class="ft-count">${h.count>1?`${h.count>=99?'99+':h.count} vezes`:'1 vez'}</span></span>
        <span class="ft-path">${esc(path)}</span>
        <span class="ft-snip">${h.snip}</span></button>`; }).join('')}</div>`
      :`<div class="ft-empty">${FT.busy?'Ainda lendo; os resultados aparecem aqui.':`Nenhum documento tem “${esc(term)}” no texto.`}</div>`}
    ${scan}
  </section>`;
}

// quando houver documentos, começa a ler alguns segundos depois de entrar (só no modo local: no servidor, só ao buscar)
setTimeout(()=>{ try{ if(!API.online&&document.getElementById('appRoot')?.style.display!=='none'&&allFilesList().some(f=>f.hasBlob)) ftIndexAll(); }catch(e){} },6000);
