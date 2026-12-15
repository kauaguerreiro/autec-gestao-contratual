/* Autec — Planilha ligada ao OneDrive / SharePoint (Microsoft Graph).
   Usa o mesmo cadastro do "Entrar com a Microsoft" (oauthCfg().microsoft). A TI precisa liberar a
   permissão Files.Read.All no cadastro do Autec no Azure. O arquivo é lido direto do navegador:
   nada passa pelo servidor do Autec além da planilha já lida. */

let MS_APP=null;
async function msApp(){
  const cfg=oauthCfg().microsoft; if(!cfg) return null;
  if(MS_APP) return MS_APP;
  await loadScriptOnce('https://cdn.jsdelivr.net/npm/@azure/msal-browser@2.38.4/lib/msal-browser.min.js',()=>window.msal&&msal.PublicClientApplication);
  MS_APP=new msal.PublicClientApplication({auth:{clientId:cfg.clientId,authority:'https://login.microsoftonline.com/'+(cfg.tenant||'common'),redirectUri:location.origin+location.pathname},cache:{cacheLocation:'sessionStorage'}});
  if(MS_APP.initialize) await MS_APP.initialize();
  return MS_APP;
}
const MS_SCOPES=['Files.Read.All'];
/** Token do Graph. `interactive` abre a janela da Microsoft (só a partir de um clique). */
async function msToken(interactive){
  const app=await msApp(); if(!app) throw new Error('nocfg');
  const acc=app.getAllAccounts()[0];
  if(acc){ try{ return (await app.acquireTokenSilent({scopes:MS_SCOPES,account:acc})).accessToken; }catch(e){ if(!interactive) throw e; } }
  if(!interactive) throw new Error('login');
  return (await app.acquireTokenPopup({scopes:MS_SCOPES,prompt:acc?undefined:'select_account'})).accessToken;
}
/** Link de compartilhamento → identificador do Graph (u!base64url). */
function msShareId(url){ return 'u!'+btoa(unescape(encodeURIComponent(url))).replace(/=+$/,'').replace(/\//g,'_').replace(/\+/g,'-'); }
function msValidUrl(u){ try{ const x=new URL(u); return x.protocol==='https:'&&/(^|\.)(sharepoint\.com|1drv\.ms|onedrive\.live\.com|sharepoint\.us)$/i.test(x.hostname); }catch(e){ return false; } }
/** Baixa o arquivo do link e devolve um File (para o mesmo leitor da importação). */
async function msFetchFile(url,interactive){
  const tok=await msToken(interactive);
  const base='https://graph.microsoft.com/v1.0/shares/'+msShareId(url)+'/driveItem';
  const meta=await fetch(base+'?$select=name,file,lastModifiedDateTime',{headers:{Authorization:'Bearer '+tok}});
  if(meta.status===401||meta.status===403) throw new Error('Sem acesso a este arquivo com a sua conta Microsoft.');
  if(meta.status===404) throw new Error('Arquivo não encontrado. Confira se o link está certo e compartilhado com você.');
  if(!meta.ok) throw new Error('A Microsoft não respondeu ('+meta.status+').');
  const m=await meta.json();
  if(!/\.(xlsx|csv)$/i.test(m.name||'')) throw new Error('O link precisa ser de uma planilha .xlsx ou .csv.');
  const r=await fetch(base+'/content',{headers:{Authorization:'Bearer '+tok}});
  if(!r.ok) throw new Error('Não foi possível baixar o arquivo ('+r.status+').');
  const f=new File([await r.blob()],m.name); f.modified=m.lastModifiedDateTime; return f;
}
function msErrText(e){
  const s=String(e&&(e.errorCode||e.message)||e);
  if(s==='nocfg') return 'A ligação com a Microsoft ainda não foi configurada. Peça à TI para cadastrar o Autec no Azure com a permissão Files.Read.All.';
  if(/consent|AADSTS65001|AADSTS90094/i.test(s)) return 'A Microsoft pede a aprovação de um administrador para ler arquivos. Peça à TI para conceder a permissão Files.Read.All ao Autec.';
  if(/user_cancelled|cancel/i.test(s)) return '';
  return e.message||s;
}

// ── na importação ──
function shLinkBlock(){
  const ok=!!oauthCfg().microsoft;
  return `<div class="od">
    <div class="modal-label">Ou ligue a um arquivo do OneDrive / SharePoint</div>
    <div class="od-row"><input class="modal-input" id="odUrl" placeholder="Cole o link de compartilhamento do Excel" ${ok?'':'disabled'}><button class="btn-ghost" id="odBtn" onclick="shFromLink()" ${ok?'':'disabled'}>Ligar</button></div>
    <div class="od-note">${ok?'A planilha se atualiza sozinha a partir do arquivo, sem importar de novo.':'Disponível depois que a TI configurar a entrada com a Microsoft (Azure, permissão Files.Read.All).'}</div>
  </div>`;
}
async function shFromLink(){
  const url=(document.getElementById('odUrl')?.value||'').trim(), err=document.getElementById('shErr'), btn=document.getElementById('odBtn');
  if(!msValidUrl(url)){ err.textContent='Cole um link do OneDrive ou SharePoint (começa com https://…sharepoint.com ou 1drv.ms).'; err.style.display='block'; return; }
  err.style.display='none'; btn.disabled=true; btn.textContent='Lendo…';
  try{
    const file=await msFetchFile(url,true);
    await shPickFile(file,{kind:'graph',url});
  }catch(e){ const t=msErrText(e); if(t){ err.textContent=t; err.style.display='block'; } }
  finally{ if(btn){ btn.disabled=false; btn.textContent='Ligar'; } }
}

// ── sincronização ──
const SH_SYNCING=new Set();
async function shSync(id,interactive){
  const cur=shFind(id); if(!cur||!cur.sh.source||SH_SYNCING.has(id)) return;
  const sh=cur.sh; SH_SYNCING.add(id); if(interactive) renderWorkspace();
  try{
    const tabs=await shReadFile(await msFetchFile(sh.source.url,interactive));
    const t=tabs.find(x=>x.name===sh.sheetName)||tabs[0];
    const now=new Date().toISOString();
    const rec=shBuildRec({cols:t.cols,rows:t.rows,lines:t.lines,map:shGuessMap(t.cols,sh),sheetName:t.name},sh.name,now);
    if(!rec) throw new Error('O arquivo não tem mais linhas com contrato.');
    const before=JSON.stringify([sh.cols,sh.rows]);
    if(before===JSON.stringify([rec.cols,rec.rows])) sh.source={...sh.source,syncedAt:now};
    else{ shReplace(sh,rec); sh.source={...sh.source,syncedAt:now}; }
    saveData();
    if(interactive) showToast(before===JSON.stringify([sh.cols,sh.rows])?'Planilha já estava em dia':'Planilha sincronizada','var(--green)');
  }catch(e){ if(interactive){ const t=msErrText(e); if(t) showToast(t,'var(--red)'); } else sh._syncErr=true; }
  finally{ SH_SYNCING.delete(id); if(S.view==='planilhas'&&S.sheet===id) renderWorkspace(); }
}
/** Sincroniza sozinho, sem abrir janela, quando a última leitura tem mais de 1 hora. */
function shAutoSync(sh){
  if(!sh.source||sh._syncErr||!oauthCfg().microsoft||!canEditFolder(shFind(sh.id)?.fid)) return;
  const age=Date.now()-Date.parse(sh.source.syncedAt||0);
  if(age>3600e3) setTimeout(()=>shSync(sh.id,false),50);
}
function shSourceHtml(sh,can){
  if(!sh.source) return '';
  const busy=SH_SYNCING.has(sh.id);
  return ` · <span class="od-tag" title="${esc(sh.source.url)}">Ligada ao OneDrive${sh.source.syncedAt?`, lida ${shWhen(sh.source.syncedAt)}`:''}</span>${can?` <button class="sh-link" ${busy?'disabled':''} onclick="shSync('${sh.id}',true)">${busy?'Sincronizando…':'Sincronizar agora'}</button> <button class="sh-link" onclick="shUnlink('${sh.id}')">Desligar</button>`:''}`;
}
function shUnlink(id){ const cur=shFind(id); if(!cur) return; delete cur.sh.source; saveData(); renderWorkspace(); showToast('Planilha desligada do OneDrive. Os dados continuam aqui.'); }
