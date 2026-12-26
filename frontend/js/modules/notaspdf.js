/* Autec — Notas fiscais em PDF (sem IA): lê número, CNPJ, data e valor pelo texto e pela posição na página.
   O PDF é lido no próprio navegador e não é guardado. Se algum dado ficar em dúvida (ou o PDF for uma
   imagem escaneada), a pessoa confere numa janela com a nota ao lado. */

const NP_VAL=/(\d{1,3}(?:\.\d{3})+,\d{2}|\d+,\d{2})(?!\d)/, NP_DAY=/(\d{2}\/\d{2}\/\d{4})/, NP_CNPJ=/(?<!\d)\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}(?!\d)/g;
const NP_BRUTO=/valor\s+total\s+(da|desta)\s+(nota|nfs-?e)|valor\s+(total\s+)?(bruto\s+)?(d[oae]s?\s+)?(presta[çc][ãa]o\s+de\s+)?servi[çc]os?(\s+prestados?)?|valor\s+bruto(\s+da\s+(nota|nfs-?e))?|total\s+(geral\s+)?da\s+nota/i;
const NP_LIQ=/valor\s+l[íi]quido(\s+da\s+(nota\s+fiscal|nota|nfs-?e))?/i;

function npCnpjOk(c){
  if(!/^\d{14}$/.test(c)||/^(\d)\1+$/.test(c)) return false;
  const dv=n=>{ let s=0,w=n-7; for(let i=0;i<n;i++){ s+=+c[i]*w--; if(w<2) w=9; } s%=11; return s<2?0:11-s; };
  return dv(12)===+c[12]&&dv(13)===+c[13];
}
function npDvOk(k){ let s=0,w=2; for(let i=k.length-2;i>=0;i--){ s+=+k[i]*w; if(++w>9) w=2; } const d=11-s%11; return (d>9?0:d)===+k[k.length-1]; }
/** Chave de acesso: 44 números (produto) ou 50 (serviço, padrão nacional). Já traz CNPJ, número e mês. */
function npChave(text){
  for(const m of text.matchAll(/[\d .\-\/]{44,}/g)){ const D=m[0].replace(/\D/g,'');
    for(let i=0;i+50<=D.length;i++){ const k=D.slice(i,i+50); if(k[8]==='2'&&npCnpjOk(k.slice(9,23))&&npDvOk(k)) return {k,cnpj:k.slice(9,23),n:String(+k.slice(23,36)),ym:`20${k.slice(36,38)}-${k.slice(38,40)}`}; }
    for(let i=0;i+44<=D.length;i++){ const k=D.slice(i,i+44); if(/^(55|65)$/.test(k.slice(20,22))&&npCnpjOk(k.slice(6,20))&&npDvOk(k)) return {k,cnpj:k.slice(6,20),n:String(+k.slice(25,34)),ym:`20${k.slice(2,4)}-${k.slice(4,6)}`}; }
  }
  return null;
}
/** Junta as letras soltas do PDF em trechos, com a posição de cada um. */
function npSegs(items,H,off){
  const L=items.filter(i=>i.str.trim()&&Math.abs(i.transform[1])<.01).map(i=>({x:i.transform[4],y:off+H-i.transform[5],w:i.width,h:Math.abs(i.transform[3])||8,s:i.str})).sort((a,b)=>a.y-b.y);
  const lines=[]; L.forEach(i=>{ const l=lines[lines.length-1]; if(l&&Math.abs(l.y-i.y)<=2.5) l.a.push(i); else lines.push({y:i.y,a:[i]}); });
  return lines.map(l=>{ const out=[]; l.a.sort((a,b)=>a.x-b.x).forEach(i=>{ const p=out[out.length-1], gap=p?i.x-p.x-p.w:0; if(p&&gap<=i.h*.9){ p.s+=(gap>i.h*.15&&!/\s$/.test(p.s)?' ':'')+i.s; p.w=i.x+i.w-p.x; } else out.push({...i,y:l.y}); }); return out.map(s=>({...s,s:s.s.trim()})); });
}
/** Valores perto de um rótulo: no mesmo trecho, logo à direita ou logo abaixo. */
function npNear(lines,label,val){
  const out=[];
  lines.forEach((l,li)=>l.forEach((s,si)=>{
    const m=s.s.match(label); if(!m) return;
    const a=s.s.slice(m.index+m[0].length).match(val); if(a) return void out.push(a[1]||a[0]);
    const nx=l[si+1], r=nx&&nx.x-s.x-s.w<260?nx.s.match(val):null; if(r) return void out.push(r[1]||r[0]);
    const lim=Math.min(nx?nx.x-4:Infinity,s.x+s.w+130);
    for(let j=li+1;j<lines.length&&lines[j][0].y-s.y<=30;j++){ const c=lines[j].filter(b=>b.x<lim&&b.x+b.w>s.x-10&&val.test(b.s)).sort((p,q)=>Math.abs(p.x-s.x)-Math.abs(q.x-s.x))[0]; if(c){ const v=c.s.match(val); out.push(v[1]||v[0]); return; } }
  }));
  return out;
}
/** Transforma a página em dados da nota. `sure` = pode entrar sem conferência. */
function npParse(lines,C){
  const text=lines.map(l=>l.map(s=>s.s).join('   ')).join('\n');
  if(!/nota\s+fiscal|nfs-?e|danfe|danfs|nf-e/i.test(text)) return null;
  if(/(nota|nfs-?e|nf-?e|situa[çc][ãa]o|status)[^\n]{0,30}\bcancelada\b/i.test(text)) return {canc:true};
  const ch=npChave(text), uniq=a=>[...new Set(a)];
  const low=text.toLowerCase(), pi=low.search(/prestador|emitente/), ti=low.indexOf('tomador',pi+1), sec=pi>=0?text.slice(pi,ti>pi?ti:undefined):'';
  const cn=t=>uniq((t.match(NP_CNPJ)||[]).map(cnpjKey).filter(npCnpjOk)), all=cn(text), known=all.filter(c=>C.some(q=>q.sup.some(s=>cpSame(s,c))));
  const inSec=cn(sec)[0], cnpj=ch?.cnpj||inSec||(known.length===1?known[0]:'')||'';
  const br=uniq(npNear(lines,NP_BRUTO,NP_VAL)).map(cpNum).filter(v=>v>0), lq=uniq(npNear(lines,NP_LIQ,NP_VAL)).map(cpNum).filter(v=>v>0);
  const v=br[0]||lq[0]||0;
  const dt=cpDay(npNear(lines,/data\s*(e\s*hora\s*)?(d[ae]\s*)?emiss[ãa]o|emitid[ao]\s+em|emiss[ãa]o\s*:/i,NP_DAY)[0]);
  const cp=npNear(lines,/compet[êe]ncia/i,/(\d{2}\/\d{2}\/\d{4}|\d{2}\/\d{4})/)[0]||'', comp=/^\d{2}\/\d{4}$/.test(cp)?`${cp.slice(3)}-${cp.slice(0,2)}`:cpDay(cp).slice(0,7);
  const n=ch?.n||String(npNear(lines,/n[úu]mero\s+da\s+(nota(\s+fiscal)?|nfs-?e)|n[úu]mero\s*\/\s*s[ée]rie|n[º°o]\.?\s+da\s+nota|nota\s+fiscal[^\n]{0,30}n[º°]/i,/(?<![\d,.\/])(\d[\d.]{0,16})(?![\d,\/])/)[0]||'').replace(/\D/g,'').replace(/^0+(?=.)/,'');
  const nm=(text.match(/recebemos\s+de\s+(.{3,120}?)\s+(os\s+produtos|as\s+mercadorias)/i)||[])[1]||npNear(lines.filter(l=>!sec||sec.includes(l[0].s)),/raz[ãa]o\s+social|nome\s*\/\s*nome\s+empresarial|nome\s*:/i,/([^\d\s:\/][^\n]{2,120})/)[0]||'';
  const okDt=okIso(dt)&&dt<=addDays(todayISO(),2)&&dt>'2000';
  return {id:ch?.k||'',n,cnpj,name:nm.replace(/^[\s:]+/,'').slice(0,200),dt:okDt?dt:'',comp:/^20\d\d-(0[1-9]|1[0-2])$/.test(comp)?comp:'',v,
    sure:!!(cnpj&&n&&okDt&&br.length===1&&(ch?ch.ym===dt.slice(0,7):inSec))};
}
/** Lê o arquivo. Um PDF pode trazer várias notas, uma por página. */
async function npRead(file,C){
  const lib=await loadPdfJs(); let pdf;
  try{ pdf=await lib.getDocument({data:new Uint8Array(await file.arrayBuffer()),verbosity:0,isEvalSupported:false}).promise; }catch(e){ return {bad:true}; }
  try{
    const pages=[]; let off=0;
    for(let p=1;p<=Math.min(pdf.numPages,200);p++){ const pg=await pdf.getPage(p), H=pg.getViewport({scale:1}).height, tc=await pg.getTextContent(); pages.push(npSegs(tc.items,H,off)); off+=H+50; pg.cleanup(); }
    if(!pages.some(l=>l.length)) return {ask:[{sure:false,scan:true}]}; // escaneada: não tem texto
    const per=pages.map((l,i)=>l.length?{...npParse(l,C),page:i+1}:null).filter(r=>r&&(r.canc||(r.v&&r.n))), key=r=>r.canc?'c'+r.page:r.id||r.cnpj+'|'+r.n;
    const many=[...new Map(per.map(r=>[key(r),r])).values()];
    const list=many.length>1?many:[npParse(pages.flat(),C)].filter(Boolean);
    if(!list.length) return {bad:true};
    return {canc:list.filter(r=>r.canc).length,ok:list.filter(r=>r.sure),ask:list.filter(r=>!r.sure&&!r.canc)};
  } finally { pdf.destroy(); }
}

// ── conferência, uma nota por vez ──
let NP=null;
function npReview(queue){ if(!queue.length) return; NP={q:queue,i:0,saved:0}; npShow(); }
function npShow(){
  const it=NP.q[NP.i], r=it.r, C=NP.C=cpContracts().filter(c=>c.x.can).sort((a,b)=>a.x.name.localeCompare(b.x.name,'pt-BR'));
  const m=r.cnpj?cpMatch({...r,cnpj:r.cnpj,dt:r.dt||todayISO(),comp:r.comp||''},C).m:null;
  const f=(id,lbl,v,ph,ex='')=>`<label class="np-f"><span>${lbl}</span><input class="modal-input ${v?'':'np-miss'}" id="${id}" value="${esc(v||'')}" placeholder="${ph}" ${ex}></label>`;
  makeModal(`<div class="modal np-modal"><div class="modal-title">Confira esta nota</div>
    <div class="modal-sub" style="margin-bottom:12px">${NP.i+1} de ${NP.q.length} · ${esc(it.file.name.split('/').pop())}<br>${r.scan?'Este PDF é uma imagem, então o Autec não consegue ler. Preencha olhando a nota.':'Alguns dados ficaram em dúvida. Compare com a nota antes de salvar.'}</div>
    <div class="np-body"><div class="np-view" id="npView"><span class="acc-note">Abrindo a nota…</span></div>
      <div class="np-form">
        <label class="np-f"><span>Contrato</span><select class="modal-input" id="npC" onchange="npPick(this.value)"><option value="">Achar pelo CNPJ</option>${C.map((c,i)=>`<option value="${i}" ${c===m?'selected':''}>${esc(c.x.name)}</option>`).join('')}</select></label>
        ${f('npCnpj','CNPJ de quem emitiu',r.cnpj?npMask(r.cnpj):'','00.000.000/0000-00','inputmode="numeric"')}
        ${f('npN','Número da nota',r.n,'Ex.: 1234','maxlength="40"')}
        ${f('npDt','Data de emissão',r.dt?fmtDate(r.dt):'','DD/MM/AAAA')}
        ${f('npV','Valor total',r.v?r.v.toLocaleString('pt-BR',{minimumFractionDigits:2}):'','0,00','inputmode="decimal"')}
        <div class="modal-err" id="npErr"></div></div></div>
    <div class="modal-actions"><button class="btn-save" style="flex:1;padding:9px" onclick="npSave()">${NP.i+1<NP.q.length?'Salvar e ver a próxima':'Salvar'}</button><button class="btn-ghost" onclick="npNext()">Pular</button><button class="btn-ghost" onclick="npStop()">Parar</button></div></div>`);
  npRender(it);
}
const npMask=c=>c.length===14?c.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/,'$1.$2.$3/$4-$5'):c;
async function npRender(it){
  try{
    const lib=await loadPdfJs(), pdf=await lib.getDocument({data:new Uint8Array(await it.file.arrayBuffer()),verbosity:0,isEvalSupported:false}).promise;
    const pg=await pdf.getPage(it.r.page||1), vp=pg.getViewport({scale:1}), s=Math.min(2.2,1100/vp.width), v2=pg.getViewport({scale:s}), cv=document.createElement('canvas'); cv.width=v2.width; cv.height=v2.height;
    await pg.render({canvasContext:cv.getContext('2d'),viewport:v2}).promise; pdf.destroy();
    const box=document.getElementById('npView'); if(box&&NP&&NP.q[NP.i]===it) box.replaceChildren(cv);
  }catch(e){ const b=document.getElementById('npView'); if(b) b.innerHTML='<span class="acc-note">Não foi possível mostrar a nota.</span>'; }
}
function npPick(i){ const c=NP.C[i]; if(c?.sup[0]) document.getElementById('npCnpj').value=npMask(c.sup[0]); }
function npSave(){
  const g=id=>document.getElementById(id).value.trim(), err=t=>{ const e=document.getElementById('npErr'); e.textContent=t; e.style.display='block'; };
  const it=NP.q[NP.i], c=g('npC')===''?null:NP.C[g('npC')], cnpj=cnpjKey(g('npCnpj')), dt=parseDateInput(g('npDt')), v=cpNum(g('npV').replace(/[^\d,.]/g,''));
  if(cnpj.length===14?!npCnpjOk(cnpj):cnpj.length!==11) return err('CNPJ incompleto ou com número errado. Confira na nota.');
  if(!g('npN')) return err('Informe o número da nota.');
  if(!dt||dt==='—'||dt>addDays(todayISO(),2)) return err('Informe uma data válida, como 05/12/2026.');
  if(!(v>0)) return err('Informe o valor total da nota.');
  const r=it.r, same=r.cnpj===cnpj&&r.n===g('npN');
  const nota={id:same&&r.id?r.id:`${cnpj}-${g('npN')}-${dt}`.replace(/[^\w.-]/g,'').slice(0,80),n:g('npN'),cnpj,name:same&&r.name||(c?c.x.party:'')||'',dt,comp:same&&r.comp||'',v:Math.round(v*100)/100};
  if(cpHas(cpNotas(),nota)) return err('Esta nota já está no Autec. Clique em Pular.');
  const m=c||cpMatch(nota,NP.C).m; if(!cpPut(m?m.x.spaceId:'root',nota)) return err('Este fornecedor chegou ao limite de notas.');
  if(c&&cpMatch(nota,NP.C).m!==c){ const o=cpNotas().find(q=>q.id===nota.id); if(o) o.o.c=c.ref; }
  saveData(); NP.saved++; renderWorkspace(); npNext();
}
function npNext(){ if(++NP.i<NP.q.length) return npShow(); npStop(); }
function npStop(){ const {saved,q}=NP, left=q.length-saved; NP=null; closeModal(); renderWorkspace(); showToast([saved?finPl(saved,'nota conferida e salva','notas conferidas e salvas'):'',left?`${finPl(left,'ficou','ficaram')} de fora`:''].filter(Boolean).join(' · '),left?'var(--amber)':'var(--green)'); }
