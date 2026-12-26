/* Autec — Planilhas de controle: importação, painel, conferência com os contratos e exportação */
// Cada planilha fica ligada a um espaço (ou pasta): DATA.sheets[idDaPasta] = [planilha, …]
// planilha = { id, name, cols:[cabeçalhos], rows:[[células]], map:{campo:índiceDaColuna}, importedAt, updatedAt }

// Detecção das colunas: os títulos são comparados já sem acentos e em minúsculas (shNorm).
// Para cada campo, a lista vai do título mais certeiro ao mais genérico; vence a coluna que casa mais cedo na lista.
const SH_FIELDS=[
  {k:'numero',lbl:'Nº do contrato',res:[/^(id|n|no|num|numero|cod|codigo)( do)? contrato$/,/^contrato (n|no|num|numero)$/,/^(id|n|no|numero|codigo)$/,/\b(id|numero|codigo)\b.*\bcontrato\b/]},
  {k:'cnpj',lbl:'CNPJ',res:[/\bcnpj\b/,/\bcpf\b/]},
  {k:'inicio',lbl:'Início da vigência',res:[/inicio.*vigencia|vigencia.*inicio/,/^data (de )?inicio/,/\binicio\b/,/assinatura|data inicial/]},
  {k:'fim',lbl:'Término da vigência',res:[/(fim|termino|final).*vigencia|vigencia.*(fim|termino|final)/,/\btermino\b|data final|validade|expira/,/\bfim\b/,/vencimento do contrato/]},
  {k:'valor',lbl:'Valor mensal',res:[/^valor (mensal|original|previsto|contratado|do contrato)$/,/^valor$/,/^valor\b(?!.*\b(lancado|rateio|novo|aditivo|risco)\b)/,/\b(mensal|preco|montante)\b/]},
  {k:'fornecedor',lbl:'Fornecedor',res:[/razao social/,/fornecedor|contratad[ao]|prestador|credor/,/\bempresa\b|\bparte\b/]},
  {k:'responsavel',lbl:'Responsável',res:[/^responsavel/,/respons|gestor|fiscal/]},
  {k:'objeto',lbl:'Objeto',res:[/^objeto/,/detalhamento|descricao|\bdescri/,/\bservico\b|\btitulo\b/,/^contrato$/]},
  {k:'status',lbl:'Status na planilha',res:[/^(status|situacao) do contrato$/,/^(status|situacao)$/]},
  {k:'aviso',lbl:'Aviso prévio',res:[/aviso previo|antecedencia|denuncia/]},
  {k:'lado',lbl:'Pagar ou receber',res:[/pagar.*receber|receber.*pagar/,/(entrada|receita).*(saida|despesa)|(saida|despesa).*(entrada|receita)/]},
  {k:'indice',lbl:'Índice de reajuste',res:[/^indice|indice de reajuste|^reajuste$|indexador/]},
];
// ordem em que os campos aparecem na tela
const SH_SHOW=['numero','objeto','fornecedor','cnpj','valor','inicio','fim','responsavel','status'].map(k=>SH_FIELDS.find(f=>f.k===k));
const SH_KEYS=['numero','fornecedor','objeto','cnpj']; // linha sem nenhum destes é linha vazia (ex.: fórmulas já preparadas)
const SH_STATUS_LBL={ativo:'Ativo',vencendo:'Vencendo',vencido:'Vencido',semprazo:'Sem término',encerrado:'Encerrado'};
const SH_STATUS_BADGE={ativo:'badge-active',vencendo:'badge-expiring',vencido:'badge-overdue',semprazo:'badge-active',encerrado:'badge-expired'};
S.sheet=null;
const SHEET_RE=/\.(xlsx|xls|csv)$/i;
let shDraft=null; // importação em andamento

// ── leitura de valores ──
const shNorm=s=>String(s??'').normalize('NFD').replace(/[̀-ͯ]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const shDigits=s=>String(s??'').replace(/\D/g,'');
const shPad=n=>String(n).padStart(2,'0');
function shDate(v){
  const s=String(v??'').trim(); if(!s||s==='—') return null;
  let m=s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/); if(m) return `${m[1]}-${shPad(m[2])}-${shPad(m[3])}`;
  m=s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{2,4})$/);
  if(m){ const y=m[3].length===2?'20'+m[3]:m[3]; if(+m[2]>=1&&+m[2]<=12&&+m[1]>=1&&+m[1]<=31) return `${y}-${shPad(m[2])}-${shPad(m[1])}`; }
  if(/^\d{5}(\.\d+)?$/.test(s)){ const n=+s; if(n>20000&&n<80000){ const d=new Date(Date.UTC(1899,11,30)+Math.floor(n)*86400000); return `${d.getUTCFullYear()}-${shPad(d.getUTCMonth()+1)}-${shPad(d.getUTCDate())}`; } }
  return null;
}
function shMoney(v){
  let s=String(v??'').replace(/[^\d,.-]/g,''); if(!s) return 0;
  const c=s.lastIndexOf(','), d=s.lastIndexOf('.');
  if(c>-1&&d>-1) s=c>d?s.replace(/\./g,'').replace(',','.'):s.replace(/,/g,'');
  else if(c>-1) s=/,\d{1,2}$/.test(s)?s.replace(/\./g,'').replace(',','.'):s.replace(/,/g,'');
  else if(d>-1&&/\.\d{3}$/.test(s)&&(s.match(/\./g)||[]).length>=1&&!/\.\d{1,2}$/.test(s)) s=s.replace(/\./g,'');
  return parseFloat(s)||0;
}
function shCellText(v){
  if(v===null||v===undefined) return '';
  if(v instanceof Date) return isNaN(v)?'':`${shPad(v.getUTCDate())}/${shPad(v.getUTCMonth()+1)}/${v.getUTCFullYear()}`;
  if(typeof v==='object'){
    if(v.result!==undefined) return shCellText(v.result);
    if(Array.isArray(v.richText)) return v.richText.map(t=>t.text).join('').trim();
    if(v.text!==undefined) return String(v.text).trim();
    return '';
  }
  return String(v).trim();
}
const shWhen=iso=>{const d=new Date(iso||''); return isNaN(d)?'—':d.toLocaleDateString('pt-BR');};
const shGet=(sh,row,k)=>{const i=sh.map?.[k]; return i>=0&&i<row.length?row[i]:'';};

// ── arquivo → tabela ──
function shParseCSV(text){
  text=text.replace(/^﻿/,'');
  const first=text.split(/\r?\n/,1)[0]||'';
  const delim=[';','\t',','].map(d=>[d,first.split(d).length]).sort((a,b)=>b[1]-a[1])[0][0];
  const rows=[]; let row=[], cell='', q=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(q){ if(ch==='"'){ if(text[i+1]==='"'){cell+='"'; i++;} else q=false; } else cell+=ch; continue; }
    if(ch==='"') q=true;
    else if(ch===delim){ row.push(cell.trim()); cell=''; }
    else if(ch==='\n'||ch==='\r'){ if(ch==='\r'&&text[i+1]==='\n') i++; row.push(cell.trim()); rows.push(row); row=[]; cell=''; }
    else cell+=ch;
  }
  if(cell||row.length){ row.push(cell.trim()); rows.push(row); }
  return rows;
}
/** Pontua uma linha como cabeçalho: quantos campos do Autec ela parece trazer. */
function shHeaderScore(cells){ const n=cells.map(shNorm); return SH_FIELDS.filter(f=>n.some(c=>c&&f.res.some(re=>re.test(c)))).length; }
/** grade [{n:nºDaLinhaNoArquivo, v:[células]}] → tabela com cabeçalho */
function shTableFrom(grid,name){
  grid=grid.filter(r=>r.v.some(c=>c!==''));
  if(!grid.length) return null;
  let h=-1, best=1;
  grid.slice(0,40).forEach((r,i)=>{ const s=shHeaderScore(r.v); if(s>best){best=s; h=i;} });
  if(h<0) h=grid.findIndex(r=>r.v.filter(c=>c!=='').length>=2);
  if(h<0) return null;
  const width=Math.max(...grid.slice(h).map(r=>r.v.length));
  // colunas que o próprio Autec acrescenta ao exportar não voltam como dados
  const hasData=i=>grid.slice(h+1).some(r=>(r.v[i]??'')!=='');
  const keep=Array.from({length:width},(_,i)=>i).filter(i=>!/\(Autec\)\s*$/.test(grid[h].v[i]||'')&&(String(grid[h].v[i]||'').trim()!==''||hasData(i))).slice(0,60);
  const cols=keep.map(i=>(String(grid[h].v[i]||'').replace(/\s+/g,' ').trim()||`Coluna ${i+1}`).slice(0,200));
  const body=grid.slice(h+1).filter(r=>keep.some(i=>(r.v[i]??'')!=='')).slice(0,5000);
  const rows=body.map(r=>keep.map(i=>String(r.v[i]??'').slice(0,1000)));
  const lines=body.map(r=>r.n);
  const map=shGuessMap(cols);
  const usable=shUsable(rows,map).length;
  // a aba de cadastro vem antes de resumos, legendas e controles mensais
  let score=best*1000+Math.min(usable,999);
  if(/contrat|cadastr|ativos/i.test(name)) score+=600;
  if(/resumo|legenda|an[aá]lise|rateio|lan[cç]amento|encerrad|painel/i.test(name)) score-=600;
  if(/janeiro|fevereiro|mar[cç]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro/i.test(name)) score-=400;
  return {name,cols,rows,lines,score,usable};
}
// ── leitor próprio de .xlsx ──
const shXmlText=t=>t.replace(/&(amp|lt|gt|quot|apos|#x[0-9a-f]+|#\d+);/gi,(m,e)=>{ e=e.toLowerCase(); return e==='amp'?'&':e==='lt'?'<':e==='gt'?'>':e==='quot'?'"':e==='apos'?"'":String.fromCodePoint(e[1]==='x'?parseInt(e.slice(2),16):+e.slice(1)); });
const shAttr=(a,k)=>{ const m=new RegExp('(?:^|\\s)'+k+'="([^"]*)"').exec(a); return m?m[1]:null; };
/** Lê uma aba em pedaços. Planilhas com formatação até a linha 1.048.576 têm centenas de MB de linhas vazias:
 *  só as linhas com algum valor são guardadas, e a leitura para depois de muitas linhas vazias seguidas. */
async function shStreamSheet(stream,ss,dateXf,colIdx){
  const reader=stream.pipeThrough(new TextDecoderStream()).getReader();
  const grid=[]; let buf='', emptyRun=0, done=false;
  const rowRe=/<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
  const cellRe=/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
  const parseRow=(attrs,inner)=>{
    if(!inner||!/<(?:\w+:)?(v|is)\b/.test(inner)) return null;
    const v=[]; let auto=0, any=false, m;
    cellRe.lastIndex=0;
    while((m=cellRe.exec(inner))){
      const a=m[1], body=m[2]||''; let i=colIdx(shAttr(a,'r')); if(i<0) i=auto; auto=i+1; if(i>=80) continue;
      const t=shAttr(a,'t'), vm=/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(body), raw=vm?shXmlText(vm[1]):'';
      let val='';
      if(t==='s') val=ss[+raw]??'';
      else if(t==='inlineStr') val=shXmlText([...body.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)].map(x=>x[1]).join(''));
      else if(t==='b') val=raw==='1'?'Sim':raw==='0'?'Não':'';
      else if(t==='e') val='';
      else if(t==='str'||t==='d') val=raw;
      else if(raw!==''){
        const num=+raw;
        if(dateXf[+(shAttr(a,'s')||0)]&&num>0&&num<2958466){ const d=new Date(Date.UTC(1899,11,30)+Math.round(num*86400000)); val=`${shPad(d.getUTCDate())}/${shPad(d.getUTCMonth()+1)}/${d.getUTCFullYear()}`; }
        else val=isFinite(num)?String(+num.toPrecision(15)):raw;
      }
      val=String(val).trim(); if(val) any=true;
      while(v.length<i) v.push('');
      v[i]=val;
    }
    return any?{n:+shAttr(attrs,'r')||0,v}:null;
  };
  while(!done){
    const r=await reader.read(); if(r.done) break;
    buf+=r.value;
    let m, last=0; rowRe.lastIndex=0;
    while((m=rowRe.exec(buf))){
      last=rowRe.lastIndex;
      const row=parseRow(m[1],m[2]);
      if(row){ if(!row.n) row.n=(grid.at(-1)?.n||0)+1; grid.push(row); emptyRun=0; if(grid.length>6000){ done=true; break; } }
      else if(grid.length&&++emptyRun>20000){ done=true; break; }
    }
    buf=buf.slice(last);
    if(buf.length>4e6&&!/<(?:\w+:)?row\b/.test(buf)) buf=buf.slice(-2000); // trecho sem linhas (cabeçalho do XML)
  }
  if(done) reader.cancel().catch(()=>{});
  return grid;
}
// Um .xlsx é um ZIP de arquivos XML. Lemos só os valores das células (sem fórmulas, estilos ou gráficos),
// o que funciona mesmo em planilhas com recursos que a biblioteca ExcelJS não suporta.
async function shUnzip(buf){
  const u8=new Uint8Array(buf), dv=new DataView(buf);
  let e=-1; for(let i=u8.length-22;i>=Math.max(0,u8.length-66000);i--){ if(dv.getUint32(i,true)===0x06054b50){e=i;break;} }
  if(e<0) throw new Error('Arquivo .xlsx inválido');
  const n=dv.getUint16(e+10,true); let p=dv.getUint32(e+16,true);
  const files={}, dec=new TextDecoder();
  for(let k=0;k<n;k++){
    if(dv.getUint32(p,true)!==0x02014b50) throw new Error('Arquivo .xlsx inválido');
    const method=dv.getUint16(p+10,true), csize=dv.getUint32(p+20,true), nl=dv.getUint16(p+28,true), xl=dv.getUint16(p+30,true), cl=dv.getUint16(p+32,true), off=dv.getUint32(p+42,true);
    const name=dec.decode(u8.subarray(p+46,p+46+nl));
    files[name]={method,csize,off};
    p+=46+nl+xl+cl;
  }
  const stream=name=>{
    const f=files[name]; if(!f) return null;
    const start=f.off+30+dv.getUint16(f.off+26,true)+dv.getUint16(f.off+28,true);
    const raw=new Blob([u8.subarray(start,start+f.csize)]).stream();
    return f.method===0?raw:raw.pipeThrough(new DecompressionStream('deflate-raw'));
  };
  const get=async name=>{ const st=stream(name); return st?await new Response(st).text():null; };
  get.stream=stream;
  return get;
}
async function shReadXlsx(buf){
  const get=await shUnzip(buf), X=t=>new DOMParser().parseFromString(t,'application/xml');
  const tags=(node,t)=>Array.from(node.getElementsByTagNameNS('*',t));
  const wbx=await get('xl/workbook.xml'); if(!wbx) throw new Error('Arquivo .xlsx inválido');
  const rels={}; const rx=await get('xl/_rels/workbook.xml.rels');
  if(rx) tags(X(rx),'Relationship').forEach(r=>{ let t=r.getAttribute('Target')||''; t=t.startsWith('/')?t.slice(1):'xl/'+t.replace(/^\.\//,''); rels[r.getAttribute('Id')]=t; });
  const ss=[]; const sx=await get('xl/sharedStrings.xml');
  if(sx) tags(X(sx),'si').forEach(si=>ss.push(tags(si,'t').filter(t=>t.parentNode.localName!=='rPh').map(t=>t.textContent).join('')));
  // estilos de data: formatos padrão do Excel ou formatos próprios com d/m/a
  const dateXf=[]; const stx=await get('xl/styles.xml');
  if(stx){
    const st=X(stx), custom={};
    tags(st,'numFmt').forEach(f=>custom[f.getAttribute('numFmtId')]=f.getAttribute('formatCode')||'');
    const xfs=tags(st,'cellXfs')[0];
    if(xfs) Array.from(xfs.children).forEach(xf=>{ const id=+xf.getAttribute('numFmtId'); const code=(custom[id]||'').replace(/"[^"]*"|\[[^\]]*\]|\\./g,''); dateXf.push((id>=14&&id<=22)||(id>=45&&id<=47)||(!!custom[id]&&/[dy]/i.test(code)&&!/^[#0.,%\s]+$/.test(code))); });
  }
  const colIdx=ref=>{ const m=/^([A-Z]+)/.exec(ref||''); if(!m) return -1; let n=0; for(const ch of m[1]) n=n*26+ch.charCodeAt(0)-64; return n-1; };
  const out=[];
  for(const sh of tags(X(wbx),'sheet')){
    if((sh.getAttribute('state')||'visible')!=='visible') continue;
    const rid=sh.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id')||sh.getAttribute('r:id');
    const st=rels[rid]&&get.stream(rels[rid]); if(!st) continue;
    const grid=await shStreamSheet(st,ss,dateXf,colIdx);
    out.push({name:sh.getAttribute('name')||'Planilha',grid});
  }
  if(!out.length) throw new Error('Nenhuma aba encontrada');
  return out;
}
/** Lê .xlsx (todas as abas) ou .csv. Devolve as abas que parecem tabelas, a mais provável primeiro. */
async function shReadFile(file){
  const tabs=[];
  if(/\.csv$/i.test(file.name)){ const t=shTableFrom(shParseCSV(await file.text()).map((v,i)=>({n:i+1,v})),'CSV'); if(t) tabs.push(t); }
  else{
    let sheets;
    try{ sheets=await shReadXlsx(await file.arrayBuffer()); }
    catch(own){ try{
      // leitor próprio falhou: tenta a biblioteca ExcelJS
      const ExcelJS=await loadExcelJS();
      const wb=new ExcelJS.Workbook(); await wb.xlsx.load(await file.arrayBuffer());
      sheets=wb.worksheets.filter(ws=>!ws.state||ws.state==='visible').map(ws=>{ const grid=[]; ws.eachRow({includeEmpty:false},r=>{ if(grid.length>6000) return; const v=[]; for(let c=1;c<=Math.min(r.cellCount,80);c++) v.push(shCellText(r.getCell(c).value)); grid.push({n:r.number,v}); }); return {name:ws.name,grid}; });
    }catch(e){ throw new Error('Não foi possível ler esta planilha ('+(own.message||own)+'). Tente salvar de novo no Excel como .xlsx.'); } }
    sheets.forEach(({name,grid})=>{ const t=shTableFrom(grid,name); if(t&&t.rows.length) tabs.push(t); });
  }
  if(!tabs.length) throw new Error('Não encontramos uma tabela com títulos nas colunas');
  return tabs.map((t,i)=>({...t,i})).sort((a,b)=>b.score-a.score||a.i-b.i);
}
function shGuessMap(cols,prev){
  const map={}, used=new Set(), ncols=cols.map(shNorm);
  if(prev) Object.entries(prev.map||{}).forEach(([k,i])=>{ const j=ncols.indexOf(shNorm(prev.cols?.[i])); if(i>=0&&j>-1&&!used.has(j)){map[k]=j; used.add(j);} });
  SH_FIELDS.forEach(f=>{
    if(map[f.k]!==undefined) return;
    let j=-1;
    for(const re of f.res){ j=ncols.findIndex((c,i)=>!used.has(i)&&re.test(c)); if(j>-1) break; }
    map[f.k]=j; if(j>-1) used.add(j);
  });
  return map;
}
/** Índices das linhas com conteúdo de verdade (descarta linhas só com fórmulas/status). */
function shUsable(rows,map){
  const ks=SH_KEYS.map(k=>map[k]).filter(i=>i>=0);
  return rows.map((r,i)=>i).filter(i=>ks.length?ks.some(c=>String(rows[i][c]??'').trim()!==''):rows[i].some(c=>c!==''));
}
/** Nº da linha no arquivo original, para a pessoa achar no Excel. */
const shLine=(sh,i)=>sh.lines?.[i]??i+2;

// ── espaços e permissões ──
function shFolderOptions(){
  const out=[]; const walk=(nodes,d)=>nodes.forEach(n=>{ if(canEditFolder(n.id)) out.push({id:n.id,label:' '.repeat(d)+n.name}); walk(n.children||[],d+1); });
  walk(DATA.folders,0); return out;
}
function shFolderName(fid){ const p=getFolderPath(fid); return p?p.map(n=>n.name).join(' / '):'Espaço removido'; }
function shAll(){ return Object.entries(DATA.sheets||{}).flatMap(([fid,list])=>(list||[]).map(sh=>({fid,sh}))); }
function shFind(id){ return shAll().find(x=>x.sh.id===id)||null; }

// ── situação e conferência com os contratos ──
function shRowStatus(sh,row,fid){
  if(/encerr|distrat|rescin|cancelad|finalizad|inativ/i.test(shGet(sh,row,'status'))) return 'encerrado';
  const d=daysUntil(shDate(shGet(sh,row,'fim')));
  if(d===null) return 'semprazo';
  if(d<0) return 'vencido';
  return d<=alertDaysFor(fid)?'vencendo':'ativo';
}
function shOverlap(a,b){ const A=new Set(a.split(' ').filter(w=>w.length>2)), B=new Set(b.split(' ').filter(w=>w.length>2)); if(!A.size) return 0; let n=0; A.forEach(w=>{if(B.has(w)) n++;}); return n/A.size; }
// ── ligação automática planilha ↔ contrato ──
/** Nome sem sufixos jurídicos (LTDA, ME, EIRELI…) nem CPF/CNPJ embutido, para comparar fornecedores. */
const shCleanName=t=>shNorm(t).replace(/\d[\d.\/-]{9,}\d/g,' ').replace(/[^a-z0-9 ]+/g,' ').replace(/\b(ltda|me|epp|eireli|mei|s ?a|cia|limitada|ss|filial|matriz)\b/g,' ').replace(/\s+/g,' ').trim();
/** Palavras com números sem zeros à esquerda: "AL-01" e "al1" viram a mesma chave. */
const shTok=t=>shNorm(t).replace(/[^a-z0-9]+/g,' ').trim().split(' ').filter(Boolean).map(w=>w.replace(/\d+/g,d=>String(+d)));
function shSameName(a,b){
  if(a.length<3||b.length<3) return false;
  if(a.includes(b)||b.includes(a)) return true;
  return Math.max(shOverlap(a,b),shOverlap(b,a))>=.6;
}
function shContractKey(f){
  const text=`${f.name||''} ${f.object||''} ${f.objectFull||''}`, t=shTok(text);
  return {f, grams:new Set([...t,...t.slice(1).map((w,i)=>t[i]+w)]), text:shNorm(text),
    cnpj:(f.cnpj||[]).map(shDigits).filter(x=>x.length>=11), parties:(f.parties||[]).filter(p=>p&&p!=='—').map(shCleanName).filter(p=>p.length>2)};
}
function shScore(sh,row,k){
  const num=shTok(shGet(sh,row,'numero')).join(''), cnpj=shDigits(shGet(sh,row,'cnpj')), forn=shCleanName(shGet(sh,row,'fornecedor')), obj=shNorm(shGet(sh,row,'objeto'));
  let s=0;
  if(num.length>=3&&/[a-z]/.test(num)||num.length>=4) if(k.grams.has(num)) s+=5;
  if(cnpj.length>=11&&(k.cnpj.includes(cnpj)||k.text.replace(/\D/g,'').includes(cnpj))) s+=4;
  if(forn&&k.parties.some(p=>shSameName(forn,p))) s+=3;
  if(obj&&shOverlap(obj,k.text)>=.5) s+=2;
  return s;
}
/** Liga cada linha ao contrato mais parecido, um para um: o par com mais pontos ganha primeiro. */
function shLinks(sh,contracts){
  const sig=sh.updatedAt+'|'+contracts.map(f=>f.id+(f.updatedAt||'')+(f.aiAt||'')+(f.manualAt||'')).join(',');
  if(sh._links&&sh._linksSig===sig) return sh._links;
  const keys=contracts.map(shContractKey), pairs=[];
  sh.rows.forEach((row,i)=>keys.forEach((k,j)=>{ const sc=shScore(sh,row,k); if(sc>=3) pairs.push([sc,i,j]); }));
  pairs.sort((x,y)=>y[0]-x[0]||x[1]-y[1]);
  const links=new Array(sh.rows.length).fill(null), takenR=new Set(), takenC=new Set();
  pairs.forEach(([sc,i,j])=>{ if(takenR.has(i)||takenC.has(j)) return; links[i]=contracts[j]; takenR.add(i); takenC.add(j); });
  Object.defineProperty(sh,'_links',{value:links,writable:true,configurable:true,enumerable:false});
  Object.defineProperty(sh,'_linksSig',{value:sig,writable:true,configurable:true,enumerable:false});
  return links;
}
/** Confere cada linha com os contratos do espaço. Devolve vínculos e divergências. */
function shCheck(sh,fid){
  const contracts=getAllDescendantFiles(fid).filter(f=>!f.contractType||f.contractType==='Principal');
  const matched=shLinks(sh,contracts);
  const links=[], issues=[], used=new Set();
  sh.rows.forEach((row,i)=>{
    const f=matched[i]; links[i]=f?f.id:null;
    if(!f&&shRowStatus(sh,row,fid)==='encerrado') return;
    if(!f){ issues.push({row:i,field:'Contrato',sheet:shGet(sh,row,'objeto')||shGet(sh,row,'numero')||shGet(sh,row,'fornecedor')||`Linha ${shLine(sh,i)}`,contract:'Nenhum contrato correspondente no espaço',kind:'missing'}); return; }
    used.add(f.id);
    const T={'Valor mensal':'valor','Início da vigência':'inicio','Término da vigência':'fim','CNPJ':'cnpj','Fornecedor':'fornecedor'};
    const add=(field,a,b)=>issues.push({row:i,field:sh.cols[sh.map[T[field]]]||field,sheet:a,contract:b,fileId:f.id,kind:'diff'});
    const sv=shValue(sh,row), cv=parseVal(f.value), near=(x,y)=>Math.abs(x-y)<=Math.max(1,y*.005);
    if(sv.v>0&&cv>0&&!near(sv.v,cv)&&!(sv.aditivo&&near(sv.original,cv))) add('Valor mensal',brl(sv.v),brl(cv));
    const ini=shDate(shGet(sh,row,'inicio'));
    if(ini&&f.startDate&&f.startDate!=='—'&&ini!==f.startDate) add('Início da vigência',fmtDate(ini),fmtDate(f.startDate));
    const fim=shDate(shGet(sh,row,'fim')), cf=effEnd(f);
    if(fim&&cf&&cf!=='—'&&fim!==cf) add('Término da vigência',fmtDate(fim),fmtDate(cf));
    const cnpj=shDigits(shGet(sh,row,'cnpj')), cc=(f.cnpj||[]).map(shDigits).filter(x=>x.length>=11);
    if(cnpj.length>=11&&cc.length&&!cc.includes(cnpj)) add('CNPJ',shGet(sh,row,'cnpj'),(f.cnpj||[]).filter(x=>shDigits(x).length>=11).join(' · '));
    const forn=shCleanName(shGet(sh,row,'fornecedor')), parties=(f.parties||[]).filter(p=>p&&p!=='—');
    if(forn.length>2&&parties.length&&!parties.map(shCleanName).some(p=>shSameName(forn,p))) add('Fornecedor',shGet(sh,row,'fornecedor'),parties.join(' · '));
  });
  contracts.filter(f=>!used.has(f.id)).forEach(f=>issues.push({row:null,field:'Planilha',sheet:'Não consta na planilha',contract:f.name,fileId:f.id,kind:'extra'}));
  return {links,issues};
}
/** No detalhe do contrato: o que a planilha de controle diz sobre ele. */
function shDrawerBlock(f){
  const out=[];
  shAll().forEach(({sh,fid})=>{
    if(!getAllDescendantFiles(fid).some(x=>x.id===f.id)) return;
    const {links,issues}=shCheck(sh,fid), i=links.indexOf(f.id); if(i<0) return;
    const d=issues.filter(x=>x.row===i&&x.kind==='diff');
    out.push(`<div class="shdr ${d.length?'diff':'ok'}">
      <div class="shdr-h"><span>${d.length?`${d.length} diferença${d.length===1?'':'s'} com a planilha`:'Confere com a planilha'}</span><button onclick="shOpenRow('${sh.id}',${i})">Ver na planilha ${esc(sh.name)}</button></div>
      ${d.length?`<div class="shd-cmp shd-cmp-h"><span></span><span>Planilha</span><span>Contrato</span></div>${d.map(x=>`<div class="shd-cmp"><span>${esc(x.field)}</span><span>${esc(x.sheet)}</span><span>${esc(x.contract)}</span></div>`).join('')}`:''}
    </div>`);
  });
  return out.join('');
}
function shOpenRow(id,i){ closeDrawer(); openSheet(id); setTimeout(()=>openSheetRow(i),0); }
/** Linha ligada a um contrato abre o contrato; sem contrato, abre a ficha da planilha. */
function shGo(i){ const cur=shFind(S.sheet); const l=cur&&shCheck(cur.sh,cur.fid).links[i]; if(l) selectFile(l); else openSheetRow(i); }

// ── telas ──
function goPlanilhas(){ S.sheet=null; goView('planilhas'); }
function openSheet(id){ if(S.view!=='planilhas') goView('planilhas'); S.sheet=id; S.shQuery=''; S.shFilter='all'; S.shTab=null; S.shPage=1; S.shGroupMore=0; S.shMainOnly=false; S.shF={}; S.shConf=null; S.shExtra=false; closeSheetRow(); renderBreadcrumb(); renderWorkspace(); document.querySelector('.workspace')?.scrollTo(0,0); }
function renderPlanilhas(el){
  const cur=S.sheet&&shFind(S.sheet);
  if(cur) return renderSheetPanel(el,cur.sh,cur.fid);
  S.sheet=null;
  const list=shAll().sort((a,b)=>(b.sh.updatedAt||'').localeCompare(a.sh.updatedAt||''));
  const can=shFolderOptions().length>0;
  const P=dashParts();
  const sheetsPanel=`<section class="db-panel sh-home">
      <header class="db-panel-head"><div><h2>Planilhas de controle</h2><p class="sh-muted">Cada planilha fica ligada a um espaço e é conferida com os contratos dele.</p></div>
        ${can?`<button class="db-link" onclick="openSheetImport()">Importar planilha</button>`:''}</header>
      ${list.length?`<div class="sh-list sh-list-in">
        <div class="sh-lrow sh-lhead"><span>Planilha</span><span>Espaço</span><span class="num">Contratos</span><span class="num">Pendências</span><span class="num">Atualizada em</span></div>
        ${list.map(({fid,sh})=>{ const n=shCheck(sh,fid).issues.filter(x=>x.kind!=='extra').length; return `<button class="sh-lrow" onclick="openSheet('${sh.id}')">
          <span class="sh-lname">${SH_ICON}<span>${esc(sh.name)}</span></span>
          <span class="sh-lspace">${esc(shFolderName(fid))}</span>
          <span class="num">${sh.rows.length}</span>
          <span class="num">${n?`<span class="badge badge-expiring">${n}</span>`:'<span class="sh-ok">Nenhuma</span>'}</span>
          <span class="num sh-muted">${shWhen(sh.updatedAt)}</span></button>`; }).join('')}
      </div>`:`<div class="db-empty sh-home-empty">${can?'Importe a planilha de controle da empresa (Excel ou CSV). O Autec monta o painel e confere cada linha com os contratos do espaço.':'Crie um espaço primeiro. A planilha fica ligada a ele.'}
        ${can?`<button class="btn-save" onclick="openSheetImport()">Importar planilha</button>`:`<button class="btn-save" onclick="openNewFolderModal()">Criar espaço</button>`}</div>`}
    </section>`;
  // tela inicial enxuta: resumo e o que pede ação no topo; o resto em abas, uma de cada vez
  const acts=typeof gestaoPanel==='function'?gestaoPanel():'';
  const tab=S.homeTab||'contratos';
  const tabs=[['contratos','Contratos'],['planilhas',`Planilhas${list.length?` <span>${list.length}</span>`:''}`],['espacos','Espaços'],['recentes','Recentes']];
  const body={contratos:geralPanel()||`<section class="db-panel"><div class="db-empty">Nenhum contrato ainda.</div></section>`,planilhas:sheetsPanel,espacos:P.unitsPanel,recentes:P.recentPanel}[tab]||'';
  el.innerHTML=`${P.hero}${P.drill}${P.onboarding}
    <div class="home-two ${acts?'':'one'}">${P.attnPanel}${acts}</div>
    <nav class="home-tabs" role="tablist">${tabs.map(([k,l])=>`<button role="tab" aria-selected="${k===tab}" class="${k===tab?'on':''}" onclick="homeTab('${k}')">${l}</button>`).join('')}</nav>
    <div class="home-tab-body">${body}</div>`;
}
function homeTab(k){ S.homeTab=k; renderWorkspace(); }
// ── visão geral de tudo (tela inicial): contratos do Autec + linhas das planilhas ──
const G_STATUS={vigor:'Em vigor',vencendo:'Vencendo',vencido:'Vencido',encerrado:'Encerrado',naolido:'Não lido'};
const G_BADGE={vigor:'badge-active',vencendo:'badge-expiring',vencido:'badge-overdue',encerrado:'badge-expired',naolido:'badge-outro'};
function geralItems(){
  const out=[], map={active:'vigor',expiring:'vencendo',overdue:'vencido',expired:'encerrado'};
  portfolio().forEach(r=>out.push({o:'autec',name:r.f.name,party:(r.f.parties||[]).filter(p=>p&&p!=='—').slice(-1)[0]||'',space:r.unit.name,spaceId:r.unit.id,
    st:map[r.s]||'naolido',end:r.end&&r.end!=='—'?r.end:null,v:r.g==='ativo'?r.v:0,go:`selectFile('${r.f.id}')`,rn:r.f.renewal||null}));
  shAll().forEach(({sh,fid})=>{
    const {links}=shCheck(sh,fid), top=(getFolderPath(fid)||[])[0]||{id:fid,name:shFolderName(fid)};
    sh.rows.forEach((row,i)=>{
      if(links[i]) return; // já entra como contrato do Autec
      const st0=shRowStatus(sh,row,fid), st=st0==='ativo'||st0==='semprazo'?'vigor':st0;
      const n=shGet(sh,row,'numero'), nm=shGet(sh,row,'fornecedor')||shGet(sh,row,'objeto')||n||'Contrato da planilha';
      out.push({o:'planilha',name:n&&nm!==n?`${n} · ${nm}`:nm,party:shGet(sh,row,'fornecedor'),space:top.name,spaceId:top.id,sheet:sh.name,
        st,end:shDate(shGet(sh,row,'fim')),v:st==='vigor'||st==='vencendo'?shValue(sh,row).v:0,go:`shOpenRow('${sh.id}',${i})`,rn:(sh.renew||{})[shRowKey(sh,row,i)]||null});
    });
  });
  return out;
}
function gSet(k,v){ S.gF={...(S.gF||{}),[k]:v}; if(!v) delete S.gF[k]; S.gMore=0; renderWorkspace(); }
function geralPanel(){
  const all=geralItems(); if(!all.length) return '';
  const F=S.gF||{}, q=shNorm(F.q||'');
  const spaces=[...new Map(all.map(x=>[x.spaceId,x.space])).entries()].sort((a,b)=>a[1].localeCompare(b[1],'pt-BR'));
  const venc=x=>{ const d=x.end?daysUntil(x.end):null;
    switch(F.venc){ case 'vencidos': return d!==null&&d<0; case '30': case '90': case '365': return d!==null&&d>=0&&d<=+F.venc; case 'sem': return d===null; default: return true; } };
  const base=all.filter(x=>(!F.space||x.spaceId===F.space)&&(!F.o||x.o===F.o)&&venc(x)&&(!q||shNorm(x.name+' '+x.party).includes(q))&&(!F.rn||(F.rn==='sem'?(x.st==='vencendo'||x.st==='vencido')&&!x.rn?.status:x.rn?.status===F.rn)));
  const list=base.filter(x=>!F.st||x.st===F.st);
  const c=k=>base.filter(x=>x.st===k).length;
  const valor=base.reduce((a,x)=>a+(x.v||0),0);
  const semPdf=base.filter(x=>x.o==='planilha'&&x.st!=='encerrado').length;
  const rank={vencido:0,vencendo:1,vigor:2,naolido:3,encerrado:4};
  list.sort((a,b)=>rank[a.st]-rank[b.st]||((a.end?daysUntil(a.end):1e9)-(b.end?daysUntil(b.end):1e9)));
  const more=(S.gMore||0)+8, nF=Object.keys(F).length;
  const sel=(k,lbl,opts)=>`<label class="sh-filter ${F[k]?'on':''}"><span>${lbl}</span><select onchange="gSet('${k}',this.value)"><option value="">Todos</option>${opts.map(([v,t])=>`<option value="${esc(v)}" ${F[k]===v?'selected':''}>${esc(t)}</option>`).join('')}</select></label>`;
  const kpi=(k,n,lbl,col)=>`<button class="kpi-card ${F.st===k?'on':''}" onclick="gSet('st','${F.st===k?'':k}')"><div class="kpi-value" ${col&&n?`style="color:${col}"`:''}>${n}</div><div class="kpi-label">${lbl}</div></button>`;
  const when=x=>{ if(x.st==='encerrado') return 'Encerrado'; if(!x.end) return 'Sem término'; const d=daysUntil(x.end); return d<0?`Venceu há ${-d} dia${-d===1?'':'s'}`:d===0?'Vence hoje':`Vence em ${d} dia${d===1?'':'s'}`; };
  return `<section class="db-panel g-panel">
    <div class="db-panel-head"><div><h2>Visão geral</h2><div class="sh-muted">Todos os contratos do Autec e das planilhas de controle, juntos.</div></div>
      ${nF?`<button class="sh-clear" onclick="S.gF={};S.gMore=0;renderWorkspace()">Limpar filtros</button>`:''}</div>
    <div class="sh-filters g-filters">
      <label class="sh-filter g-search ${F.q?'on':''}"><span>Fornecedor ou contrato</span><input placeholder="Buscar…" value="${esc(F.q||'')}" oninput="clearTimeout(window._gq);const v=this.value;window._gq=setTimeout(()=>{gSet('q',v.trim());const i=document.querySelector('.g-search input');if(i){i.focus();i.setSelectionRange(i.value.length,i.value.length);}},250)"></label>
      ${sel('space','Espaço',spaces)}
      ${sel('st','Situação',Object.entries(G_STATUS))}
      ${sel('venc','Vencimento',[['vencidos','Já vencidos'],['30','Próximos 30 dias'],['90','Próximos 90 dias'],['365','Próximos 12 meses'],['sem','Sem data de término']])}
      ${sel('o','Origem',[['autec','Contrato no Autec'],['planilha','Só na planilha']])}
      ${sel('rn','Renovação',[['sem','Vencendo sem ninguém cuidando'],...Object.entries(RENEW)])}
    </div>
    <div class="g-kpis kpi-strip sh-kpis">
      ${kpi('vigor',c('vigor'),'Em vigor')}
      ${kpi('vencendo',c('vencendo'),'Vencendo','var(--amber)')}
      ${kpi('vencido',c('vencido'),'Vencidos','var(--red)')}
      ${kpi('encerrado',c('encerrado'),'Encerrados')}
      <div class="kpi-card"><div class="kpi-value">${valor?brlShort(valor):'—'}</div><div class="kpi-label">Valor mensal em vigor</div></div>
      <button class="kpi-card ${F.o==='planilha'?'on':''}" onclick="gSet('o','${F.o==='planilha'?'':'planilha'}')"><div class="kpi-value">${semPdf}</div><div class="kpi-label">Sem PDF no Autec</div></button>
    </div>
    <div class="g-count">${list.length} contrato${list.length===1?'':'s'}${list.length!==all.length?` de ${all.length}`:''}</div>
    <div class="db-list g-list">${list.length?list.slice(0,more).map(x=>`<button class="db-row" onclick="${x.go}">
        <span class="db-row-main"><span class="db-row-name">${esc(x.name)}</span><span class="db-row-sub">${esc(x.space)}${x.o==='planilha'?` · planilha ${esc(x.sheet)}`:''}</span></span>
        <span class="g-tags"><span class="badge ${G_BADGE[x.st]}"><span class="badge-dot"></span>${G_STATUS[x.st]}</span>${x.o==='planilha'?'<span class="ctc-flag miss">Sem PDF</span>':''}${x.rn?.status?`<span class="ctc-flag ok" title="${esc(x.rn.owner||'')}">${RENEW[x.rn.status]}</span>`:''}</span>
        <span class="db-row-side"><span class="db-when ${x.st==='vencido'?'late':x.st==='vencendo'?'soon':''}">${when(x)}</span><span class="db-row-sub">${x.v?brl(x.v)+'/mês':''}</span></span>
      </button>`).join(''):'<div class="db-empty">Nenhum contrato com esses filtros.</div>'}</div>
    ${list.length>more?`<button class="sh-more" onclick="S.gMore=${more};renderWorkspace()">Mostrar mais ${Math.min(8,list.length-more)} de ${list.length-more}</button>`:''}
  </section>`;
}

const SH_ICON='<svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="2.5" y="3" width="15" height="14" rx="1.5" fill="#fff" stroke="#9AADC6"/><path d="M2.5 7.5h15M2.5 12h15M8 3v14" stroke="#9AADC6"/></svg>';

const SH_FILTERS=[['all','Todos'],['vigor','Em vigor'],['vencendo','Vencendo'],['vencido','Vencidos'],['encerrado','Encerrados']];
const SH_BLANK='Em branco';
let shFacetVals={}; // índice da coluna → valores (para os cliques)
/** Colunas da planilha com poucas opções repetidas (Responsável, Polo, Natureza…): viram filtros e gráficos. */
function shFacets(sh){
  if(sh._facets&&sh._facetsAt===sh.updatedAt) return sh._facets;
  const skip=new Set(['numero','cnpj','inicio','fim','valor','objeto','fornecedor'].map(k=>sh.map?.[k]).filter(i=>i>=0));
  const out=[];
  sh.cols.forEach((c,i)=>{
    if(skip.has(i)||/e-?mail|telefone|\bfone\b|contato|\bdata\b|vale a partir|valor|^dia\b|cnpj|cpf|observa|^coluna \d+$/.test(shNorm(c))) return;
    const cnt=new Map(); let filled=0;
    sh.rows.forEach(r=>{ const v=String(r[i]??'').trim(); if(v) filled++; const k=v||SH_BLANK; cnt.set(k,(cnt.get(k)||0)+1); });
    const real=[...cnt.keys()].filter(k=>k!==SH_BLANK).length;
    const cc=/centro de custo|centro custo|\bc\.? ?custo\b/.test(shNorm(c));
    if(real<2||real>(cc?400:40)||filled<sh.rows.length*.2) return;
    out.push({i,title:c,vals:cc?[...cnt.keys()].sort((a,b)=>a===SH_BLANK?1:b===SH_BLANK?-1:a.localeCompare(b,'pt-BR',{numeric:true})):[...cnt.entries()].sort((a,b)=>b[1]-a[1]).map(e=>e[0]),real});
  });
  Object.defineProperty(sh,'_facets',{value:out,writable:true,configurable:true,enumerable:false});
  Object.defineProperty(sh,'_facetsAt',{value:sh.updatedAt,writable:true,configurable:true,enumerable:false});
  return out;
}
function shFacetPick(c,idx){
  const F=S.shF=S.shF||{}, v=(shFacetVals[c]||[])[idx];
  if(idx===''||idx===-1||v===undefined||F[c]===v) delete F[c]; else F[c]=v;
  S.shPage=1; S.shGroupMore=0; renderWorkspace();
}
function shClearFacets(){ S.shF={}; S.shFilter='all'; S.shQuery=''; S.shPage=1; renderWorkspace(); }
function shSet(k,v){ S[k]=v; if(k!=='shPage') S.shPage=1; if(k==='shTab') S.shGroupMore=0; renderWorkspace(); }

// ── ficha e cartões: helpers ──
const SH_SECTIONS=[
  {k:'contrato',lbl:'Contrato',keys:['numero','objeto','status'],re:/tipo|natureza|modalidade|categoria|classifica/},
  {k:'fornecedor',lbl:'Fornecedor',keys:['fornecedor','cnpj'],re:/contato|telefone|\bfone\b|e-?mail|celular|whats|endereco/},
  {k:'vigencia',lbl:'Vigência',keys:['inicio','fim'],re:/encerramento|vigencia|vale a partir|a partir de|prazo|renova|assinatura/},
  {k:'financeiro',lbl:'Financeiro',keys:['valor'],re:/valor|pagamento|vencimento|rateio|centro de custo|banco|pix/},
  {k:'gestao',lbl:'Gestão',keys:['responsavel'],re:/polo|projeto|unidade|gestor|fiscal|setor|area|regional|filial|departamento/},
];
function shSectionsOf(sh){
  const used=new Set(), out=SH_SECTIONS.map(s=>({...s,cols:[]}));
  out.forEach(sec=>sec.keys.forEach(k=>{ const i=sh.map?.[k]; if(i>=0&&!used.has(i)){ sec.cols.push(i); used.add(i); } }));
  sh.cols.forEach((c,i)=>{ if(used.has(i)) return; const sec=out.find(x=>x.re.test(shNorm(c))); if(sec){ sec.cols.push(i); used.add(i); } });
  const rest=sh.cols.map((c,i)=>i).filter(i=>!used.has(i));
  if(rest.length) out.push({k:'outras',lbl:'Outras informações',cols:rest});
  return out.filter(x=>x.cols.length);
}
/** Valor em vigor: se a planilha tem "Valor novo (aditivo)" já valendo, ele substitui o original. */
function shValue(sh,row){
  const base=shMoney(shGet(sh,row,'valor'));
  const ia=sh.cols.findIndex((c,i)=>i!==sh.map.valor&&/(valor novo|novo valor|aditivo|reajust)/.test(shNorm(c)));
  const id=sh.cols.findIndex(c=>/vale a partir|a partir de|vigora/.test(shNorm(c)));
  const nv=ia>=0?shMoney(row[ia]):0;
  if(nv>0){ const d=id>=0?shDate(row[id]):null; if(!d||daysUntil(d)<=0) return {v:nv,aditivo:true,desde:d,original:base}; }
  return {v:base,aditivo:false};
}
function shTerm(sh,row,st){
  const ini=shDate(shGet(sh,row,'inicio')), fim=shDate(shGet(sh,row,'fim')), d=daysUntil(fim);
  let pct=null;
  if(ini&&fim){ const a=new Date(ini).getTime(), b=new Date(fim).getTime(), now=Date.now(); pct=b>a?Math.max(0,Math.min(100,(now-a)/(b-a)*100)):100; }
  let txt;
  if(st==='encerrado') txt='Encerrado';
  else if(!fim) txt='Prazo indeterminado';
  else if(d<0) txt=`Venceu há ${-d} dia${-d===1?'':'s'}`;
  else if(d===0) txt='Vence hoje';
  else if(d<=60) txt=`Vence em ${d} dia${d===1?'':'s'}`;
  else { const m=Math.round(d/30.4); txt=m<24?`Vence em ${m} meses`:`Vence em ${Math.round(d/365)} anos`; }
  return {ini,fim,d,pct,txt};
}
const shInitials=n=>String(n||'').trim().split(/\s+/).filter(Boolean).slice(0,2).map(w=>w[0]).join('').toUpperCase();
const SH_RANK={vencido:0,vencendo:1,ativo:2,semprazo:3,encerrado:4};

/** Faixa "O que mudou na última atualização", com detalhes ao abrir. */
function shChangeHtml(sh){
  const c=sh.lastChange; if(!c) return '';
  const n=c.added.length+c.removed.length+c.changed.length;
  const rows=new Set(c.changed.map(x=>x.key)).size;
  const open=S.shChOpen===sh.id;
  if(!n) return `<div class="shc shc-none">Última atualização em ${shWhen(c.at)}: nenhum contrato mudou em relação à versão anterior.</div>`;
  const list=(t,arr,cls)=>arr.length?`<div class="shc-g"><h4 class="${cls}">${t} (${arr.length})</h4><ul>${arr.slice(0,60).map(x=>`<li>${esc(x)}</li>`).join('')}${arr.length>60?`<li class="shc-more">e mais ${arr.length-60}</li>`:''}</ul></div>`:'';
  const byKey={}; c.changed.forEach(x=>(byKey[x.key]=byKey[x.key]||[]).push(x));
  return `<div class="shc ${open?'open':''}">
    <button class="shc-h" onclick="S.shChOpen=${open?'null':`'${sh.id}'`};renderWorkspace()">
      <span><strong>O que mudou</strong> na atualização de ${shWhen(c.at)}:</span>
      ${c.added.length?`<span class="shc-n add">+${c.added.length} novo${c.added.length===1?'':'s'}</span>`:''}
      ${c.removed.length?`<span class="shc-n rem">−${c.removed.length} saíram</span>`:''}
      ${rows?`<span class="shc-n chg">${rows} alterado${rows===1?'':'s'}</span>`:''}
      <span class="shc-tg">${open?'Fechar':'Ver detalhes'}</span></button>
    ${open?`<div class="shc-b">${list('Novos na planilha',c.added,'add')}${list('Saíram da planilha',c.removed,'rem')}
      ${rows?`<div class="shc-g"><h4 class="chg">Alterados (${rows})</h4>${Object.entries(byKey).slice(0,60).map(([k,arr])=>`<div class="shc-c"><strong>${esc(k)}</strong>${arr.map(x=>`<div class="shc-f"><span>${esc(x.field)}</span><s>${esc(x.from)||'(vazio)'}</s><span>→</span><b>${esc(x.to)||'(vazio)'}</b></div>`).join('')}</div>`).join('')}</div>`:''}</div>`:''}
  </div>`;
}
/** Filtros pelas colunas da planilha e números. */
function shTopHtml(sh,fid){
  const {links}=shCheck(sh,fid);
  const sts=sh.rows.map(r=>shRowStatus(sh,r,fid));
  const facets=shFacets(sh); shFacetVals={}; facets.forEach(f=>shFacetVals[f.i]=f.vals);
  const F=S.shF=S.shF||{}; Object.keys(F).forEach(c=>{ if(!facets.some(f=>String(f.i)===String(c))) delete F[c]; });
  const cell=(i,c)=>String(sh.rows[i][c]??'').trim()||SH_BLANK;
  const base=sh.rows.map((r,i)=>i).filter(i=>Object.entries(F).every(([c,v])=>cell(i,c)===v));
  const nF=Object.keys(F).length, cnt=k=>base.filter(i=>sts[i]===k).length;
  const vigor=cnt('ativo')+cnt('semprazo')+cnt('vencendo');
  const valor=base.reduce((a,i)=>a+(['ativo','vencendo','semprazo'].includes(sts[i])?shValue(sh,sh.rows[i]).v:0),0);
  const linked=base.filter(i=>links[i]).length;
  const go=k=>`shSet('shFilter','${k}')`;
  const head=`<div><h2>Painel</h2><div class="sh-muted">Filtre pelas colunas da sua planilha. Os números e os contratos abaixo seguem o filtro.</div></div>
      ${nF||S.shFilter&&S.shFilter!=='all'||S.shQuery?`<button class="sh-clear" onclick="shClearFacets()">Limpar filtros</button>`:''}`;
  const panel=facets.length?`<div class="sh-filters">${facets.map(f=>`<label class="sh-filter ${F[f.i]!==undefined?'on':''}"><span>${esc(f.title)}</span>
        <select onchange="shFacetPick(${f.i},this.value===''?-1:+this.value)"><option value="">Todos</option>${f.vals.map((v,idx)=>`<option value="${idx}" ${F[f.i]===v?'selected':''}>${esc(v)}</option>`).join('')}</select></label>`).join('')}</div>`:'';
  const pills=nF?`<div class="sh-active">Mostrando <strong>${base.length}</strong> de ${sh.rows.length} contratos · ${Object.entries(F).map(([c,v])=>`<button class="sh-pill" onclick="shFacetPick(${c},-1)">${esc(sh.cols[c])}: <strong>${esc(v)}</strong> <span aria-hidden="true">×</span></button>`).join('')}</div>`:'';
  const kpis=`<div class="kpi-strip sh-kpis">
      <button class="kpi-card" onclick="${go('vigor')}"><div class="kpi-value">${vigor}</div><div class="kpi-label">Em vigor</div></button>
      <button class="kpi-card" onclick="${go('vencendo')}"><div class="kpi-value" style="color:${cnt('vencendo')?'var(--amber)':''}">${cnt('vencendo')}</div><div class="kpi-label">Vencendo em ${alertDaysFor(fid)} dias</div></button>
      <button class="kpi-card" onclick="${go('vencido')}"><div class="kpi-value" style="color:${cnt('vencido')?'var(--red)':''}">${cnt('vencido')}</div><div class="kpi-label">Vencidos</div></button>
      <button class="kpi-card" onclick="${go('encerrado')}"><div class="kpi-value">${cnt('encerrado')}</div><div class="kpi-label">Encerrados</div></button>
      <div class="kpi-card"><div class="kpi-value">${sh.map.valor>=0?brlShort(valor):'—'}</div><div class="kpi-label">Valor mensal em vigor</div></div>
      <div class="kpi-card"><div class="kpi-value">${linked}<span class="sh-of"> de ${base.length}</span></div><div class="kpi-label">Com contrato no Autec</div></div>
    </div>`;
  return `${facets.length?`<section class="db-panel sh-panel"><div class="db-panel-head">${head}</div>${panel}</section>`:''}${pills}${kpis}`;
}

function renderSheetPanel(el,sh,fid){
  const {links,issues}=shCheck(sh,fid);
  const can=canEditFolder(fid);
  if(typeof shAutoSync==='function') shAutoSync(sh);
  const sts=sh.rows.map(r=>shRowStatus(sh,r,fid));
  // filtros do painel (colunas da planilha)
  const facets=shFacets(sh); shFacetVals={}; facets.forEach(f=>shFacetVals[f.i]=f.vals);
  const F=S.shF=S.shF||{}; Object.keys(F).forEach(c=>{ if(!facets.some(f=>String(f.i)===String(c))) delete F[c]; });
  const cell=(i,c)=>String(sh.rows[i][c]??'').trim()||SH_BLANK;
  const passF=(i,except)=>Object.entries(F).every(([c,v])=>String(c)===String(except)||cell(i,c)===v);
  const base=sh.rows.map((r,i)=>i).filter(i=>passF(i));
  const inBase=new Set(base);
  const nF=Object.keys(F).length;
  const cnt=k=>base.filter(i=>sts[i]===k).length;
  const vigor=cnt('ativo')+cnt('semprazo')+cnt('vencendo');
  const totalV=base.reduce((a,i)=>a+(['ativo','vencendo','semprazo'].includes(sts[i])?shMoney(shGet(sh,sh.rows[i],'valor')):0),0);
  const rowIssues={}; issues.forEach(x=>{ if(x.row!==null&&inBase.has(x.row))(rowIssues[x.row]=rowIssues[x.row]||[]).push(x); });
  const diff=issues.filter(x=>x.kind==='diff'&&inBase.has(x.row)), missing=issues.filter(x=>x.kind==='missing'&&inBase.has(x.row)), extra=issues.filter(x=>x.kind==='extra');
  const linked=base.filter(i=>links[i]).length;

  // ── conferência por linha ──
  const confOf=i=>rowIssues[i]?.some(x=>x.kind==='diff')?'diff':links[i]?'linked':(sts[i]==='encerrado'?null:'missing');
  const nDiff=base.filter(i=>confOf(i)==='diff').length, nMiss=base.filter(i=>confOf(i)==='missing').length, nLink=base.filter(i=>confOf(i)==='linked').length;

  // ── lista: filtros, busca e ordem ──
  const filt=S.shFilter||'all', conf=S.shConf||null, q=shNorm(S.shQuery||''), sort=S.shSort||'prazo', view=S.shView||'cards';
  const okS=i=>filt==='all'||(filt==='vigor'?['ativo','semprazo','vencendo'].includes(sts[i]):sts[i]===filt);
  const fcount=k=>base.filter(i=>k==='all'||(k==='vigor'?['ativo','semprazo','vencendo'].includes(sts[i]):sts[i]===k)).length;
  const vals=sh.rows.map(r=>shValue(sh,r));
  const terms=sh.rows.map((r,i)=>shTerm(sh,r,sts[i]));
  let show=base.filter(okS).filter(i=>!conf||confOf(i)===conf).filter(i=>!q||shNorm(sh.rows[i].join(' ')).includes(q));
  const name=i=>shGet(sh,sh.rows[i],'fornecedor')||shGet(sh,sh.rows[i],'objeto')||shGet(sh,sh.rows[i],'numero')||'Sem nome';
  if(sort==='valor') show.sort((x,y)=>vals[y].v-vals[x].v);
  else if(sort==='nome') show.sort((x,y)=>name(x).localeCompare(name(y),'pt-BR'));
  else show.sort((x,y)=>SH_RANK[sts[x]]-SH_RANK[sts[y]]||(terms[x].d??1e9)-(terms[y].d??1e9));
  S.shOrder=show;
  const per=view==='cards'?24:100, limit=(S.shPage||1)*per;

  const card=i=>{
    const r=sh.rows[i], st=sts[i], t=terms[i], v=vals[i], c=confOf(i), who=shGet(sh,r,'responsavel'), id=shGet(sh,r,'numero');
    const flag=c==='diff'?`<span class="ctc-flag diff" title="A planilha e o contrato no Autec não batem">${rowIssues[i].filter(x=>x.kind==='diff').length} diferença${rowIssues[i].filter(x=>x.kind==='diff').length===1?'':'s'}</span>`
      :c==='linked'?`<span class="ctc-flag ok" title="Contrato encontrado no Autec e os dados batem">No Autec</span>`
      :c==='missing'?`<span class="ctc-flag miss" title="O contrato ainda não foi enviado a este espaço">Sem contrato no Autec</span>`:'';
    return `<button class="ctc st-${st}" onclick="shGo(${i})" title="${c==='linked'||c==='diff'?'Abrir o contrato':'Ver a ficha da planilha'}">
      <span class="ctc-top">${id?`<span class="ctc-id">${esc(id)}</span>`:''}<span class="badge ${SH_STATUS_BADGE[st]}"><span class="badge-dot"></span>${SH_STATUS_LBL[st]}</span></span>
      <span class="ctc-name">${esc(name(i))}</span>
      <span class="ctc-obj">${esc(shGet(sh,r,'objeto')&&shGet(sh,r,'objeto')!==name(i)?shGet(sh,r,'objeto'):'')}</span>
      <span class="ctc-term"><span class="ctc-term-l"><strong>${t.txt}</strong>${t.fim?`<span>${fmtDate(t.fim)}</span>`:''}</span>
        <span class="ctc-meter">${t.pct!==null&&st!=='encerrado'?`<i style="width:${t.pct}%"></i>`:''}</span></span>
      <span class="ctc-foot"><span class="ctc-val">${v.v?brl(v.v):'—'}${v.v?'<small>/mês</small>':''}${v.aditivo?'<em title="Valor do aditivo">aditivo</em>':''}</span>
        ${flag}${who?`<span class="ctc-who" title="${esc(sh.cols[sh.map.responsavel])}: ${esc(who)}">${esc(shInitials(who))}</span>`:''}</span>
    </button>`;
  };
  const main=SH_SHOW.filter(f=>f.k!=='status'&&sh.map[f.k]>=0).map(f=>({i:sh.map[f.k],lbl:sh.cols[sh.map[f.k]]}));
  const table=()=>`<div class="sh-table-wrap"><table class="sh-table">
      <thead><tr><th title="Calculada pelo Autec a partir das datas">Situação (Autec)</th>${sh.cols.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${show.slice(0,limit).map(i=>`<tr onclick="shGo(${i})"><td><span class="badge ${SH_STATUS_BADGE[sts[i]]}"><span class="badge-dot"></span>${SH_STATUS_LBL[sts[i]]}</span></td>${sh.rows[i].map(c=>`<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  const confChip=(k,l,n)=>`<button class="sh-chip conf-${k} ${conf===k?'on':''}" onclick="shSet('shConf',${conf===k?'null':`'${k}'`})">${l} <span>${n}</span></button>`;

  el.innerHTML=`<div class="page-head sh-head">
      <div><h1 class="page-title">${esc(sh.name)}</h1>
        <div class="page-sub">Ligada a <button class="sh-link" onclick="selectFolder('${fid}')">${esc(shFolderName(fid))}</button> · ${sh.sheetName&&sh.sheetName!=='CSV'?`aba ${esc(sh.sheetName)} · `:''}${sh.rows.length} contrato${sh.rows.length===1?'':'s'} · atualizada em ${shWhen(sh.updatedAt)}${typeof shSourceHtml==='function'?shSourceHtml(sh,can):''}</div></div>
      <div class="sh-actions">
        ${can?`<button class="tb-btn" onclick="openSheetImport('${sh.id}')">${IC.upload}<span>Atualizar planilha</span></button>`:''}
        <button class="tb-btn tb-btn-primary" onclick="exportSheet('${sh.id}')"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M8 2.5V11M4.5 7.5L8 11l3.5-3.5M2.5 13.5h11" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg><span>Exportar Excel</span></button>
      </div>
    </div>
    ${shChangeHtml(sh)}
    ${shTopHtml(sh,fid)}

    <section class="db-panel sh-list-panel">
      <div class="sh-tools2">
        <div class="sh-search-w"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><circle cx="7" cy="7" r="5.5" stroke="currentColor" stroke-width="1.4"/><path d="M11.5 11.5L14 14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>
          <input class="sh-search" placeholder="Buscar fornecedor, nº, objeto, CNPJ…" value="${esc(S.shQuery||'')}" oninput="S.shQuery=this.value;S.shPage=1;clearTimeout(window._shq);window._shq=setTimeout(()=>{renderWorkspace();const i=document.querySelector('.sh-search');if(i){i.focus();i.setSelectionRange(i.value.length,i.value.length);}},250)"></div>
        <label class="sh-sort">Ordenar <select onchange="shSet('shSort',this.value)"><option value="prazo" ${sort==='prazo'?'selected':''}>Prazo mais urgente</option><option value="valor" ${sort==='valor'?'selected':''}>Maior valor</option><option value="nome" ${sort==='nome'?'selected':''}>Nome (A–Z)</option></select></label>
        <div class="sh-view" role="group" aria-label="Modo de exibição">
          <button class="${view==='cards'?'on':''}" onclick="shSet('shView','cards')" title="Cartões"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="2" y="2" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="9" y="2" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="2" y="9" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.3"/><rect x="9" y="9" width="5" height="5" rx="1" stroke="currentColor" stroke-width="1.3"/></svg></button>
          <button class="${view==='table'?'on':''}" onclick="shSet('shView','table')" title="Planilha"><svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg></button>
        </div>
      </div>
      <div class="sh-chiprow">
        <div class="sh-chips">${SH_FILTERS.map(([k,l])=>`<button class="sh-chip ${filt===k?'on':''}" onclick="shSet('shFilter','${k}')">${l} <span>${fcount(k)}</span></button>`).join('')}</div>
        <div class="sh-chips sh-chips-conf"><span class="sh-chips-l">Conferência</span>${confChip('diff','Dados diferentes',nDiff)}${confChip('missing','Sem contrato no Autec',nMiss)}${confChip('linked','No Autec',nLink)}</div>
      </div>
      ${extra.length?`<div class="sh-extra"><button onclick="shSet('shExtra',${!S.shExtra})"><strong>${extra.length}</strong> contrato${extra.length===1?'':'s'} de ${esc(shFolderName(fid))} não ${extra.length===1?'está':'estão'} na planilha ${S.shExtra?'▴':'▾'}</button>
        ${S.shExtra?`<div class="sh-extra-l">${extra.map(x=>`<button onclick="selectFile('${x.fileId}')">${esc(x.contract)}</button>`).join('')}</div>`:''}</div>`:''}
      <div class="sh-count">${show.length} contrato${show.length===1?'':'s'}${show.length!==base.length?` de ${base.length}`:''}</div>
      ${show.length?(view==='cards'?`<div class="ctc-grid">${show.slice(0,limit).map(card).join('')}</div>`:table()):'<div class="db-empty">Nenhum contrato com esses filtros.</div>'}
      ${show.length>limit?`<button class="sh-more" onclick="shSet('shPage',${(S.shPage||1)+1})">Mostrar mais ${Math.min(per,show.length-limit)} de ${show.length-limit}</button>`:''}
    </section>
    ${can?`<div class="sh-foot"><button class="btn-ghost danger" onclick="confirmDeleteSheet('${sh.id}')">Excluir planilha</button></div>`:''}`;
}

// ── ficha do contrato (abre ao clicar no cartão) ──
let shRowOpen=null;
function closeSheetRow(){ document.getElementById('shDetail')?.remove(); shRowOpen=null; if(S.file) GREF={file:S.file}; }
function shStepRow(dir){ const o=S.shOrder||[], k=o.indexOf(shRowOpen); if(k>-1&&o[k+dir]!==undefined) openSheetRow(o[k+dir]); }
function shUploadFor(fid){ closeSheetRow(); selectFolder(fid); triggerUpload(); }
function openSheetRow(i){
  const cur=shFind(S.sheet); if(!cur) return;
  const {sh,fid}=cur, r=sh.rows[i]; if(!r) return;
  const {links,issues}=shCheck(sh,fid);
  const st=shRowStatus(sh,r,fid), t=shTerm(sh,r,st), v=shValue(sh,r);
  const diffs=issues.filter(x=>x.row===i&&x.kind==='diff'), link=links[i], can=canEditFolder(fid);
  const id=shGet(sh,r,'numero'), name=shGet(sh,r,'fornecedor')||shGet(sh,r,'objeto')||id||'Contrato';
  const o=S.shOrder||[], k=o.indexOf(i);
  const conf=diffs.length?`<div class="shd-conf diff"><div class="shd-conf-h">A planilha e o contrato no Autec não batem</div>
      <div class="shd-cmp shd-cmp-h"><span></span><span>Planilha</span><span>Autec</span></div>
      ${diffs.map(x=>`<div class="shd-cmp"><span>${esc(x.field)}</span><span>${esc(x.sheet)}</span><span>${esc(x.contract)}</span></div>`).join('')}
      <button class="shd-btn" onclick="closeSheetRow();selectFile('${link}')">Abrir contrato no Autec</button></div>`
    :link?`<div class="shd-conf ok"><div class="shd-conf-h">Confere com o contrato no Autec</div><button class="shd-btn" onclick="closeSheetRow();selectFile('${link}')">Abrir contrato no Autec</button></div>`
    :st==='encerrado'?''
    :`<div class="shd-conf miss"><div class="shd-conf-h">O contrato ainda não foi enviado ao Autec</div><p>Envie o PDF ao espaço ${esc(shFolderName(fid))} para o Autec conferir valores e prazos com esta linha.</p>${can?`<button class="shd-btn" onclick="shUploadFor('${fid}')">Enviar contrato</button>`:''}</div>`;
  const hidden=[];
  const secs=shSectionsOf(sh).map(sec=>{
    const items=sec.cols.filter(j=>String(r[j]??'').trim()!=='');
    sec.cols.filter(j=>String(r[j]??'').trim()==='').forEach(j=>hidden.push(sh.cols[j]));
    if(!items.length) return '';
    return `<section class="shd-sec"><h3>${sec.lbl}</h3><dl>${items.map(j=>`<div><dt>${esc(sh.cols[j])}</dt><dd>${esc(r[j])}</dd></div>`).join('')}</dl></section>`;
  }).join('');
  closeSheetRow(); shRowOpen=i;
  const ov=document.createElement('div'); ov.id='shDetail'; ov.className='shd-ov';
  ov.innerHTML=`<aside class="shd" role="dialog" aria-modal="true" aria-label="${esc(name)}">
    <header class="shd-top">
      <div class="shd-nav"><button onclick="shStepRow(-1)" ${k<=0?'disabled':''} title="Anterior (←)">‹</button><span>${k+1} de ${o.length}</span><button onclick="shStepRow(1)" ${k<0||k>=o.length-1?'disabled':''} title="Próximo (→)">›</button></div>
      <button class="shd-x" onclick="closeSheetRow()" aria-label="Fechar">×</button>
    </header>
    <div class="shd-body">
      <div class="shd-tags">${id?`<span class="ctc-id">${esc(id)}</span>`:''}<span class="badge ${SH_STATUS_BADGE[st]}"><span class="badge-dot"></span>${SH_STATUS_LBL[st]}</span></div>
      <h2 class="shd-name">${esc(name)}</h2>
      ${shGet(sh,r,'objeto')&&shGet(sh,r,'objeto')!==name?`<p class="shd-obj">${esc(shGet(sh,r,'objeto'))}</p>`:''}
      <div class="shd-hero">
        <div class="shd-h st-${st}"><span>Prazo</span><strong>${t.txt}</strong>${t.pct!==null&&st!=='encerrado'?`<span class="ctc-meter"><i style="width:${t.pct}%"></i></span>`:''}<small>${t.ini?fmtDate(t.ini):'—'} → ${t.fim?fmtDate(t.fim):'sem término'}</small></div>
        <div class="shd-h"><span>Valor mensal</span><strong>${v.v?brl(v.v):'—'}</strong><small>${v.aditivo?`Aditivo${v.desde?' desde '+fmtDate(v.desde):''} · antes ${brl(v.original)}`:'&nbsp;'}</small></div>
      </div>
      ${conf}
      ${typeof agendaLinks==='function'&&t.fim&&st!=='encerrado'?agendaLinks({uid:`row-${sh.id}-${i}`,name:id?`${id} · ${shGet(sh,r,'objeto')||name}`:name,party:shGet(sh,r,'fornecedor'),space:`${shFolderName(fid)} · planilha ${sh.name}`,end:t.fim,value:v.v?brl(v.v):'',src:'Planilha de controle'}):''}
      ${typeof gestaoHtml==='function'?gestaoHtml({sheet:sh.id,row:i}):''}
      ${secs}
      ${hidden.length?`<p class="shd-empty">Sem preenchimento na planilha: ${hidden.map(esc).join(', ')}.</p>`:''}
    </div>
  </aside>`;
  ov.addEventListener('click',e=>{ if(e.target===ov) closeSheetRow(); });
  document.body.appendChild(ov);
  ov.querySelector('.shd-x').focus();
}
document.addEventListener('keydown',e=>{
  if(!document.getElementById('shDetail')||document.getElementById('lxModal')) return;
  if(e.key==='Escape'){ e.stopImmediatePropagation(); closeSheetRow(); }
  else if(e.key==='ArrowRight'&&!/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) shStepRow(1);
  else if(e.key==='ArrowLeft'&&!/INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) shStepRow(-1);
},true);

// ── importação ──
function openSheetImport(targetId){
  const opts=shFolderOptions();
  if(!opts.length){ showToast('Crie um espaço antes de importar','var(--amber)'); return; }
  const target=targetId?shFind(targetId):null;
  shDraft={target:target?target.sh.id:null,fid:target?target.fid:(S.folder&&canEditFolder(S.folder)?S.folder:opts[0].id)};
  makeModal(`<div class="modal sh-modal">
    <div class="modal-title">${target?'Atualizar planilha':'Importar planilha'}</div>
    <div class="modal-sub">${target?`Envie a versão nova de <strong style="color:var(--t2)">${esc(target.sh.name)}</strong>. As colunas já escolhidas são mantidas.`:'Excel (.xlsx) ou CSV. A primeira linha com títulos vira o cabeçalho.'}</div>
    ${target?'':`<div class="modal-label">Espaço</div>
    <select class="modal-input" id="shFolder" onchange="shDraft.fid=this.value">${opts.map(o=>`<option value="${o.id}" ${o.id===shDraft.fid?'selected':''}>${esc(o.label)}</option>`).join('')}</select>`}
    <label class="sh-drop" id="shDrop">
      <input type="file" accept=".xlsx,.csv" onchange="shPickFile(this.files[0])" hidden>
      <span class="sh-drop-t">Escolher arquivo</span><span class="sh-drop-s" id="shDropS">ou arraste até aqui</span>
    </label>
    ${typeof shLinkBlock==='function'&&!target?.sh.source?shLinkBlock():''}
    <div class="modal-err" id="shErr"></div>
    <div class="modal-actions"><button class="btn-ghost" style="flex:1" onclick="closeModal()">Cancelar</button></div>
  </div>`);
  const drop=document.getElementById('shDrop');
  drop.addEventListener('dragover',e=>{e.preventDefault(); drop.classList.add('over');});
  drop.addEventListener('dragleave',()=>drop.classList.remove('over'));
  drop.addEventListener('drop',e=>{e.preventDefault(); e.stopPropagation(); hideDragOverlay(); drop.classList.remove('over'); shPickFile(e.dataTransfer.files[0]);});
}
/** Planilha arrastada para o Autec (fora ou dentro da janela de importação). */
function importDroppedSheet(file){
  if(/\.xls$/i.test(file.name)){ showToast('Formato .xls antigo: abra no Excel e salve como .xlsx','var(--amber)'); return; }
  if(!document.getElementById('shDrop')) openSheetImport(shDraft?.target||undefined);
  if(document.getElementById('shDrop')) shPickFile(file);
}
async function shPickFile(file,src){
  if(!file) return;
  if(shDraft) shDraft.source=src||null;
  const err=document.getElementById('shErr'), s=document.getElementById('shDropS');
  if(/\.xls$/i.test(file.name)){ err.textContent='Formato .xls antigo: abra no Excel e salve como .xlsx'; err.style.display='block'; return; }
  if(!/\.(xlsx|csv)$/i.test(file.name)){ err.textContent='Use um arquivo .xlsx ou .csv'; err.style.display='block'; return; }
  err.style.display='none'; if(s) s.textContent='Lendo '+file.name+'…';
  try{
    const tabs=await shReadFile(file);
    const prev=shDraft.target?shFind(shDraft.target)?.sh:null;
    shDraft.tabs=tabs; shDraft.name=prev?prev.name:file.name.replace(/\.(xlsx|csv)$/i,'');
    shUseTab(prev?.sheetName&&tabs.find(t=>t.name===prev.sheetName)?prev.sheetName:tabs[0].name,prev);
  }catch(e){ if(s) s.textContent='ou arraste até aqui'; err.textContent=e.message||'Não foi possível ler o arquivo'; err.style.display='block'; }
}
/** Troca a aba usada (planilhas com várias abas). */
function shUseTab(name,prev){
  const d=shDraft, t=d.tabs.find(x=>x.name===name)||d.tabs[0];
  Object.assign(d,{sheetName:t.name,cols:t.cols,rows:t.rows,lines:t.lines,map:shGuessMap(t.cols,prev)});
  shMapStep();
}
function shMapStep(){
  const d=shDraft;
  const use=shUsable(d.rows,d.map);
  makeModal(`<div class="modal sh-modal wide">
    <div class="modal-title">${d.target?'Confira a nova versão':'Confira antes de importar'}</div>
    <div class="sh-sum">
      <span class="sh-sum-ic"><svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5l3 3 6-7" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></span>
      <div><strong>${use.length} linha${use.length===1?'':'s'}</strong> e <strong>${d.cols.length} colunas</strong>${d.sheetName&&d.sheetName!=='CSV'?` na aba <strong>${esc(d.sheetName)}</strong>`:''}. Os títulos das colunas serão os mesmos da sua planilha.
        ${d.tabs?.length>1?`<div class="sh-sum-tab">Não é essa aba? <select onchange="shUseTab(this.value)">${d.tabs.map(t=>`<option value="${esc(t.name)}" ${t.name===d.sheetName?'selected':''}>${esc(t.name)} (${t.usable})</option>`).join('')}</select></div>`:''}
      </div>
    </div>
    <div class="sh-two">
      <label><span class="modal-label">Nome da planilha</span><input class="modal-input" id="shName" value="${esc(d.name)}" maxlength="120" oninput="shDraft.name=this.value"></label>
      ${d.target?'':`<label><span class="modal-label">Espaço</span><select class="modal-input" onchange="shDraft.fid=this.value">${shFolderOptions().map(o=>`<option value="${o.id}" ${o.id===d.fid?'selected':''}>${esc(o.label)}</option>`).join('')}</select></label>`}
    </div>
    <div class="sh-sec">Prévia</div>
    <div class="sh-prev"><table class="sh-table"><thead><tr>${d.cols.map(c=>`<th>${esc(c)}</th>`).join('')}</tr></thead>
      <tbody>${use.slice(0,4).map(i=>`<tr>${d.rows[i].map(c=>`<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <div class="modal-actions">
      <button class="btn-save" onclick="shCommit()">${d.target?'Atualizar planilha':'Importar planilha'}</button>
      <button class="btn-ghost" onclick="closeModal()">Cancelar</button>
    </div>
  </div>`);
}
/** Linhas aproveitáveis do rascunho, com datas do Excel formatadas. Devolve null se não houver contrato. */
function shBuildRec(d,name,now){
  const use=shUsable(d.rows,d.map);
  if(!use.length) return null;
  const dateCols=new Set([d.map.inicio,d.map.fim,...d.cols.map((c,i)=>/\bdata\b|vigencia|encerramento/.test(shNorm(c))?i:-1)].filter(i=>i>=0));
  const rows=use.map(i=>d.rows[i].map((c,j)=>{
    if(dateCols.has(j)&&/^\d{5}(\.\d+)?$/.test(c)){ const iso=shDate(c); if(iso) return fmtDate(iso); }
    if(j===d.map.valor&&/^-?\d+(\.\d+)?$/.test(c)&&+c>0) return brl(+c);
    return c;
  }));
  const lines=use.map(i=>d.lines?.[i]??i+2);
  return {name,cols:d.cols,rows,lines,map:d.map,sheetName:d.sheetName||'',updatedAt:now};
}
/** O que mudou entre a versão atual da planilha e a nova: contratos que entraram, saíram e campos alterados. */
function shDiff(old,rec){
  const label=(sh,row,i)=>[shGet(sh,row,'numero'),shGet(sh,row,'fornecedor')||shGet(sh,row,'objeto')].filter(Boolean).join(' · ')||`Linha ${(sh.lines||[])[i]??i+1}`;
  const index=sh=>{ const m=new Map(); sh.rows.forEach((row,i)=>{ const k=shRowKey(sh,row,i); if(!m.has(k)) m.set(k,i); }); return m; };
  const A=index(old), B=index(rec), added=[], removed=[], changed=[];
  B.forEach((i,k)=>{ if(!A.has(k)) added.push(label(rec,rec.rows[i],i)); });
  A.forEach((i,k)=>{ if(!B.has(k)) removed.push(label(old,old.rows[i],i)); });
  const shared=rec.cols.map((c,j)=>[c,j,old.cols.indexOf(c)]).filter(x=>x[2]>=0&&!/\(autec\)$/i.test(x[0]));
  A.forEach((i,k)=>{ if(!B.has(k)) return; const a=old.rows[i], b=rec.rows[B.get(k)];
    shared.forEach(([c,j,oj])=>{ const x=String(a[oj]??'').trim(), y=String(b[j]??'').trim(); if(x!==y&&changed.length<2000) changed.push({key:label(rec,b,B.get(k)),field:c,from:x.slice(0,1000),to:y.slice(0,1000)}); }); });
  return {at:rec.updatedAt,added:added.slice(0,1000),removed:removed.slice(0,1000),changed};
}
/** Substitui o conteúdo da planilha guardando o que mudou. */
function shReplace(sh,rec){ rec.lastChange=shDiff(sh,rec); Object.assign(sh,rec); }
function shCommit(){
  const d=shDraft; if(!d) return;
  const name=(document.getElementById('shName')?.value||d.name||'Planilha').trim().slice(0,120)||'Planilha';
  const now=new Date().toISOString();
  const rec=shBuildRec(d,name,now);
  if(!rec){ showToast('Nenhuma linha com contrato. Confira as colunas escolhidas.','var(--amber)'); return; }
  DATA.sheets=DATA.sheets||{};
  let sh;
  if(d.source) rec.source={...d.source,syncedAt:now};
  if(d.target){ const cur=shFind(d.target); if(!cur){closeModal(); return;} sh=cur.sh; shReplace(sh,rec); }
  else{ sh={id:'sh_'+Date.now().toString(36)+Math.random().toString(36).slice(2,6),...rec,importedAt:now}; (DATA.sheets[d.fid]=DATA.sheets[d.fid]||[]).push(sh); }
  shDraft=null; saveData(); closeModal();
  S.view='planilhas'; S.folder=null; S.sheet=sh.id; renderNav(); renderBreadcrumb(); renderWorkspace();
  showToast(d.target?'Planilha atualizada':'Planilha importada','var(--green)');
}
function confirmDeleteSheet(id){
  const cur=shFind(id); if(!cur) return;
  makeModal(`<div class="modal"><div class="modal-title">Excluir ${esc(cur.sh.name)}?</div>
    <div class="modal-sub">Os dados importados saem do Autec. Os contratos do espaço não mudam. Esta ação não pode ser desfeita.</div>
    <div class="modal-actions"><button class="btn-danger" onclick="doDeleteSheet('${id}')">Excluir planilha</button><button class="btn-ghost" onclick="closeModal()">Cancelar</button></div></div>`);
}
function doDeleteSheet(id){
  const cur=shFind(id); if(!cur) return;
  DATA.sheets[cur.fid]=DATA.sheets[cur.fid].filter(x=>x.id!==id); if(!DATA.sheets[cur.fid].length) delete DATA.sheets[cur.fid];
  S.sheet=null; saveData(); closeModal(); renderWorkspace(); showToast('Planilha excluída','var(--green)');
}

// ── exportação ──
async function exportSheet(id){
  const cur=shFind(id); if(!cur) return;
  const {sh,fid}=cur; const {links,issues}=shCheck(sh,fid);
  showToast('Gerando planilha…','var(--blue)');
  try{
    const ExcelJS=await loadExcelJS();
    const wb=new ExcelJS.Workbook(); wb.creator='Autec'; wb.created=new Date();
    const head=(ws)=>{ const r=ws.getRow(1); r.font={name:'Calibri',bold:true,color:{argb:'FFFFFFFF'}}; r.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF13325C'}}; r.alignment={vertical:'middle'}; r.height=22; ws.views=[{state:'frozen',ySplit:1}]; };
    const ws=wb.addWorksheet('Planilha');
    const byRow={}; issues.forEach(x=>{ if(x.row!==null)(byRow[x.row]=byRow[x.row]||[]).push(x); });
    ws.addRow([...sh.cols,'Situação (Autec)','Contrato ligado (Autec)','Divergências (Autec)']);
    sh.rows.forEach((r,i)=>{
      const f=links[i]&&findFile(links[i]);
      const row=ws.addRow([...r,SH_STATUS_LBL[shRowStatus(sh,r,fid)],f?f.name:'—',(byRow[i]||[]).map(x=>x.kind==='missing'?x.contract:`${x.field}: planilha ${x.sheet} · contrato ${x.contract}`).join('\n')]);
      if(byRow[i]){ row.getCell(sh.cols.length+3).fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFFDF4E4'}}; row.getCell(sh.cols.length+3).alignment={wrapText:true,vertical:'top'}; }
    });
    head(ws); ws.autoFilter={from:{row:1,column:1},to:{row:1,column:sh.cols.length+3}};
    ws.columns.forEach((c,i)=>{ let w=10; c.eachCell({includeEmpty:false},cell=>{ w=Math.max(w,Math.min(48,String(cell.value??'').split('\n')[0].length+2)); }); c.width=i>=sh.cols.length+2?56:w; });
    const wd=wb.addWorksheet('Divergências');
    wd.addRow(['Linha da planilha','Campo','Na planilha','No contrato']);
    issues.forEach(x=>wd.addRow([x.row===null?'—':shLine(sh,x.row),x.field,x.sheet,x.contract]));
    head(wd); wd.columns=[{width:16},{width:22},{width:44},{width:52}];
    const buf=await wb.xlsx.writeBuffer();
    const url=URL.createObjectURL(new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
    const a=document.createElement('a'); a.href=url; a.download=`${sh.name.replace(/[\\/:*?"<>|]+/g,'-')}-autec-${todayISO()}.xlsx`; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),2000);
    showToast('Planilha exportada','var(--green)');
  }catch(e){ showToast('Não foi possível gerar a planilha: '+(e.message||e),'var(--red)'); }
}
