/* Autec — Exportação de relatórios em Excel (.xlsx) com identidade visual institucional */

const EXCELJS_SRC='https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js';

// Paleta do site (css/app.css :root)
const XC={
  navy:'0F2442', band:'132B4D', navy2:'16325A', primary:'1F4F8A', primary2:'13325C',
  tint:'E9EFF7', tint2:'D6E2F1', accent:'F6A800',
  t1:'0F1B2D', t2:'3B4859', t3:'667285', t4:'97A1AF',
  zebra:'F7F9FB', line:'E3E7EC', line2:'D3D9E0', white:'FFFFFF',
};
const XSTATUS={
  active:  {fg:'1D7A4D',bg:'E8F4EE'},
  expiring:{fg:'A3620A',bg:'FDF4E4'},
  overdue: {fg:'B42318',bg:'FDEDEC'},
  expired: {fg:'667285',bg:'EEF1F5'},
  pending: {fg:'2459A8',bg:'EAF0FA'},
};
const XFONT='Calibri';
const XMONEY='"R$" #,##0.00;[Red]-"R$" #,##0.00;"—"';

const argb=h=>'FF'+h;
const xfill=h=>({type:'pattern',pattern:'solid',fgColor:{argb:argb(h)}});
const xfont=(o={})=>({name:XFONT,size:o.size||10,bold:!!o.bold,italic:!!o.italic,color:{argb:argb(o.color||XC.t1)}});
const xline=(h=XC.line,style='thin')=>({style,color:{argb:argb(h)}});

let _excelJsPromise=null;
function loadExcelJS(){
  if(typeof window!=='undefined'&&window.ExcelJS) return Promise.resolve(window.ExcelJS);
  if(_excelJsPromise) return _excelJsPromise;
  _excelJsPromise=new Promise((res,rej)=>{
    const s=document.createElement('script'); s.src=EXCELJS_SRC; s.async=true;
    s.onload=()=>window.ExcelJS?res(window.ExcelJS):rej(new Error('ExcelJS indisponível'));
    s.onerror=()=>{_excelJsPromise=null; rej(new Error('Falha ao carregar ExcelJS'));};
    document.head.appendChild(s);
  });
  return _excelJsPromise;
}

// Logo do site convertido em PNG (falha silenciosa: o relatório sai sem logo)
async function loadLogoPNG(){
  try{
    const svg=await (await fetch('assets/favicon.svg')).text();
    const img=new Image(); const url=URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
    await new Promise((r,j)=>{img.onload=r; img.onerror=j; img.src=url;});
    const c=document.createElement('canvas'); c.width=c.height=128;
    c.getContext('2d').drawImage(img,0,0,128,128); URL.revokeObjectURL(url);
    return c.toDataURL('image/png');
  }catch(e){ return null; }
}

const xdate=iso=>{
  if(!iso||iso==='—') return null;
  const [y,m,d]=String(iso).split('-').map(Number);
  return (y&&m&&d)?new Date(Date.UTC(y,m-1,d)):null;
};
const nowLabel=()=>{
  const t=new Date(), p=n=>String(n).padStart(2,'0');
  return `${p(t.getDate())}/${p(t.getMonth()+1)}/${t.getFullYear()} às ${p(t.getHours())}:${p(t.getMinutes())}`;
};
const colL=n=>{let s='';while(n>0){const m=(n-1)%26;s=String.fromCharCode(65+m)+s;n=Math.floor((n-1)/26);}return s;};

// Normaliza os documentos em linhas do relatório
function reportRows(files){
  return files.map(f=>{
    const fid=fileFolderId(f.id);
    const path=(!fid||fid==='root')?[]:(getFolderPath(fid)||[]).map(n=>n.name);
    const s=st(f);
    const raw=String(f.value??'').trim();
    const num=parseVal(raw);
    return {
      name:f.name||'—', space:path.length?path.join(' / '):'Sem pasta', top:path[0]||'Sem pasta',
      type:f.contractType||'—', status:s, statusLbl:STATUS_LBL[s]||s,
      value:num||null, valueTxt:(!num&&raw&&raw!=='—')?raw:null,
      start:xdate(f.startDate), end:xdate(f.endDate), days:daysUntil(f.endDate),
      payDay:(f.payDay&&f.payDay!=='—')?String(f.payDay):'—', payment:f.payment||'—',
      parties:(f.parties||[]).filter(x=>x&&x!=='—'), cnpj:(f.cnpj||[]).filter(x=>x&&x!=='—'),
      responsible:f.responsible||'—', updated:xdate(f.updatedAt),
    };
  });
}

// Parcelas dos contratos principais do recorte (mesma regra da tela: pagamentos.js)
const PAY_XST={pago:{fg:'1D7A4D',bg:'E8F4EE'},atrasado:{fg:'B42318',bg:'FDEDEC'},proximo:{fg:'A3620A',bg:'FDF4E4'},aberto:{fg:'2459A8',bg:'EAF0FA'},antes:{fg:'667285',bg:'EEF1F5'}};
function payReport(files){
  if(typeof pagSchedule!=='function') return null;
  const today=todayISO(), list=[];
  files.filter(f=>f.contractType==='Principal').forEach(f=>{
    const s=pagSchedule(f); if(s.err) return;
    const fid=fileFolderId(f.id), path=(!fid||fid==='root')?[]:(getFolderPath(fid)||[]).map(n=>n.name), from=pagFrom(f);
    s.list.forEach(p=>{ const r=(f.payments||{})[p.key], stt=pagStatus(p,r,from);
      list.push({name:f.name||'—',space:path.length?path.join(' / '):'Sem pasta',top:path[0]||'Sem pasta',key:p.key,due:xdate(p.due),dueIso:p.due,
        prev:p.v,st:stt,stLbl:PAG_LBL[stt],paidAt:r?.paid&&r.at?xdate(r.at):null,paid:r?.paid?(r.amount??p.v):null,nf:r?.nf||'',
        party:(f.parties||[]).filter(x=>x&&x!=='—').slice(-1)[0]||''}); });
  });
  if(!list.length) return null;
  // 6 meses para trás e 6 para frente
  const now=new Date(), months=[];
  for(let i=-6;i<=5;i++){ const d=new Date(now.getFullYear(),now.getMonth()+i,1); months.push({key:`${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}`,lbl:MESES[d.getMonth()]+'/'+String(d.getFullYear()).slice(2),prev:0,paid:0,late:0}); }
  list.forEach(x=>{ const m=months.find(m=>m.key===x.key); if(!m) return; m.prev+=x.prev; if(x.paid!=null) m.paid+=x.paid; if(x.st==='atrasado') m.late+=x.prev; });
  const tot={paid:list.reduce((t,x)=>t+(x.paid||0),0),late:list.filter(x=>x.st==='atrasado').reduce((t,x)=>t+x.prev,0),
    lateN:list.filter(x=>x.st==='atrasado').length,next30:list.filter(x=>x.paid==null&&x.dueIso>=today&&daysUntil(x.dueIso)<=30).reduce((t,x)=>t+x.prev,0),
    diffN:list.filter(x=>x.paid!=null&&Math.abs(x.paid-x.prev)>0.009).length};
  return {list,months,tot};
}

// Faixa institucional no topo de cada aba
function xBand(wb,ws,lastCol,title,subtitle,logoId){
  const L=colL(lastCol);
  ws.mergeCells(`A1:${L}1`); ws.mergeCells(`A2:${L}2`); ws.mergeCells(`A3:${L}3`);
  ws.getRow(1).height=38; ws.getRow(2).height=20; ws.getRow(3).height=4; ws.getRow(4).height=14;
  const c1=ws.getCell('A1'), c2=ws.getCell('A2');
  c1.value={richText:[
    {text:'AUTEC',font:{...xfont({size:16,bold:true,color:XC.white})}},
    {text:'   |   ',font:{...xfont({size:14,color:'5E7698'})}},
    {text:title,font:{...xfont({size:14,color:XC.white})}},
  ]};
  c2.value=subtitle; c2.font=xfont({size:9,color:'C9D4E3'});
  [1,2].forEach(r=>{ for(let c=1;c<=lastCol;c++){ ws.getCell(r,c).fill=xfill(r===1?XC.navy:XC.band); } });
  for(let c=1;c<=lastCol;c++) ws.getCell(3,c).fill=xfill(XC.accent);
  c1.alignment={vertical:'middle',horizontal:'left',indent:logoId!=null?4:1};
  c2.alignment={vertical:'middle',horizontal:'left',indent:logoId!=null?4:1};
  if(logoId!=null) ws.addImage(logoId,{tl:{col:0.15,row:0.18},ext:{width:34,height:34},editAs:'absolute'});
}

function xSection(ws,row,c1,c2,text){
  ws.mergeCells(row,c1,row,c2);
  const c=ws.getCell(row,c1);
  c.value=text.toUpperCase(); c.font=xfont({size:10,bold:true,color:XC.primary});
  c.alignment={vertical:'bottom'};
  for(let k=c1;k<=c2;k++) ws.getCell(row,k).border={bottom:xline(XC.primary,'medium')};
  ws.getRow(row).height=22;
}

function xHeaderCell(cell,align='left'){
  cell.fill=xfill(XC.primary); cell.font=xfont({size:9,bold:true,color:XC.white});
  cell.alignment={vertical:'middle',horizontal:align,wrapText:true,indent:align==='left'?1:0};
  cell.border={bottom:xline(XC.primary2,'medium')};
}

function xStatusCell(cell,s){
  const p=XSTATUS[s]||XSTATUS.expired;
  cell.fill=xfill(p.bg); cell.font=xfont({size:9,bold:true,color:p.fg});
  cell.alignment={vertical:'middle',horizontal:'center'};
}

// Escreve uma linha com blocos mesclados: [[colIni,colFim,valor,{numFmt,align,bold,color}],...]
function xRow(ws,r,blocks,o={}){
  blocks.forEach(([a,b,v,st={}])=>{
    if(b>a) ws.mergeCells(r,a,r,b);
    const c=ws.getCell(r,a); c.value=v;
    c.font=xfont({size:st.size||10,bold:st.bold||o.bold,color:st.color||o.color||XC.t1});
    c.alignment={vertical:'middle',horizontal:st.align||'left',indent:(st.align||'left')==='left'?1:0,wrapText:!!st.wrap};
    if(st.numFmt) c.numFmt=st.numFmt;
    for(let k=a;k<=b;k++){
      const cc=ws.getCell(r,k);
      if(o.fill) cc.fill=xfill(o.fill);
      cc.border={bottom:xline(o.borderColor||XC.line,o.borderStyle||'thin'),...(o.top?{top:xline(XC.primary,'thin')}:{})};
    }
  });
  if(o.height) ws.getRow(r).height=o.height;
}

function xPage(ws,printRows){
  ws.pageSetup={paperSize:9,orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0,
    horizontalCentered:true,margins:{left:0.4,right:0.4,top:0.5,bottom:0.6,header:0.2,footer:0.3},
    ...(printRows?{printTitlesRow:printRows}:{})};
  ws.headerFooter={oddFooter:'&L&8&K667285Autec — Gestão de contratos&C&8&K667285Documento de uso interno&R&8&K667285Página &P de &N'};
}


// ── Gráficos (desenhados em canvas e inseridos como imagem) ──
// mk(w,h) deve devolver um canvas — no navegador, document.createElement
const CH_FONT="'IBM Plex Sans','Segoe UI',Calibri,Arial,sans-serif";
const MESES=['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
const moneyShort=v=>{
  if(v>=1e6) return 'R$ '+(v/1e6).toLocaleString('pt-BR',{maximumFractionDigits:1})+' mi';
  if(v>=1e3) return 'R$ '+(v/1e3).toLocaleString('pt-BR',{maximumFractionDigits:1})+' mil';
  return 'R$ '+Math.round(v).toLocaleString('pt-BR');
};
function chCanvas(mk,w,h,title,sub){
  const S=2, c=mk(w*S,h*S), g=c.getContext('2d'); g.scale(S,S);
  g.fillStyle='#FFFFFF'; g.fillRect(0,0,w,h);
  g.strokeStyle='#E3E7EC'; g.lineWidth=1; g.strokeRect(.5,.5,w-1,h-1);
  g.fillStyle='#1F4F8A'; g.fillRect(0,0,4,h);
  g.fillStyle='#0F1B2D'; g.font=`600 14px ${CH_FONT}`; g.textBaseline='alphabetic'; g.fillText(title,20,28);
  if(sub){ g.fillStyle='#667285'; g.font=`400 11px ${CH_FONT}`; g.fillText(sub,20,45); }
  return {c,g};
}
const ellipsis=(g,t,max)=>{ if(g.measureText(t).width<=max) return t; while(t.length>1&&g.measureText(t+'…').width>max) t=t.slice(0,-1); return t+'…'; };

function chartStatus(mk,rows,w,h){
  const {c,g}=chCanvas(mk,w,h,'Contratos por status','Participação na quantidade de documentos');
  const order=['active','expiring','overdue','expired','pending'];
  const data=order.map(s=>({s,n:rows.filter(r=>r.status===s).length})).filter(d=>d.n);
  const N=rows.length||1, cx=w*0.30, cy=h/2+18, R=Math.min(w*0.22,h*0.34), r0=R*0.62;
  let a=-Math.PI/2;
  data.forEach(d=>{
    const a2=a+d.n/N*Math.PI*2;
    g.beginPath(); g.moveTo(cx,cy); g.arc(cx,cy,R,a,a2); g.closePath();
    g.fillStyle='#'+XSTATUS[d.s].fg; g.fill();
    g.strokeStyle='#FFFFFF'; g.lineWidth=2; g.stroke(); a=a2;
  });
  g.beginPath(); g.arc(cx,cy,r0,0,Math.PI*2); g.fillStyle='#FFFFFF'; g.fill();
  g.textAlign='center'; g.fillStyle='#0F2442'; g.font=`700 26px ${CH_FONT}`; g.fillText(String(rows.length),cx,cy+6);
  g.fillStyle='#667285'; g.font=`500 10px ${CH_FONT}`; g.fillText('CONTRATOS',cx,cy+22);
  g.textAlign='left';
  const lx=w*0.58, rowH=26; let ly=cy-(data.length*rowH)/2+8;
  data.forEach(d=>{
    g.fillStyle='#'+XSTATUS[d.s].fg; g.fillRect(lx,ly-9,10,10);
    g.fillStyle='#3B4859'; g.font=`500 12px ${CH_FONT}`; g.fillText(STATUS_LBL[d.s],lx+18,ly);
    g.textAlign='right'; g.fillStyle='#0F1B2D'; g.font=`700 12px ${CH_FONT}`; g.fillText(String(d.n),w-70,ly);
    g.fillStyle='#667285'; g.font=`400 11px ${CH_FONT}`; g.fillText((d.n/N*100).toLocaleString('pt-BR',{maximumFractionDigits:1})+'%',w-20,ly);
    g.textAlign='left'; ly+=rowH;
  });
  return c;
}

function chartSpaces(mk,rows,w,h){
  const {c,g}=chCanvas(mk,w,h,'Valor mensal por espaço','Soma dos valores mensais cadastrados');
  const m={}; rows.forEach(r=>{m[r.top]=(m[r.top]||0)+(r.value||0);});
  let data=Object.entries(m).sort((a,b)=>b[1]-a[1]);
  if(data.length>6){ const rest=data.slice(5).reduce((s,x)=>s+x[1],0); data=data.slice(0,5).concat([['Demais espaços',rest]]); }
  const max=Math.max(1,...data.map(d=>d[1]));
  const top=66, bottom=h-18, labW=w*0.34, x0=20+labW, x1=w-24;
  const slot=(bottom-top)/Math.max(data.length,1), bh=Math.min(22,slot*0.6);
  data.forEach(([name,v],i)=>{
    const y=top+i*slot+(slot-bh)/2;
    g.fillStyle='#3B4859'; g.font=`500 11px ${CH_FONT}`; g.textBaseline='middle';
    g.fillText(ellipsis(g,name,labW-10),20,y+bh/2);
    g.fillStyle='#EEF1F5'; g.fillRect(x0,y,x1-x0,bh);
    const bw=(x1-x0)*(v/max);
    g.fillStyle=i===0?'#0F2442':'#1F4F8A'; g.fillRect(x0,y,bw,bh);
    const t=moneyShort(v); g.font=`600 11px ${CH_FONT}`;
    const tw=g.measureText(t).width;
    if(bw>tw+14){ g.fillStyle='#FFFFFF'; g.fillText(t,x0+bw-tw-8,y+bh/2); }
    else { g.fillStyle='#0F1B2D'; g.fillText(t,x0+bw+6,y+bh/2); }
  });
  g.textBaseline='alphabetic';
  return c;
}

function chartTimeline(mk,rows,w,h){
  const {c,g}=chCanvas(mk,w,h,'Agenda de vencimentos','Contratos vencidos e a vencer nos próximos 12 meses (exclui encerrados)');
  const now=new Date(), y0=now.getFullYear(), m0=now.getMonth();
  const buckets=[{lbl:'Vencidos',n:0,v:0,over:true}];
  for(let i=0;i<12;i++){ const d=new Date(y0,m0+i,1); buckets.push({lbl:MESES[d.getMonth()]+'/'+String(d.getFullYear()).slice(2),n:0,v:0,y:d.getFullYear(),m:d.getMonth()}); }
  rows.forEach(r=>{
    if(r.status==='expired'||!r.end||r.days==null) return;
    if(r.days<0){ buckets[0].n++; buckets[0].v+=r.value||0; return; }
    const ey=r.end.getUTCFullYear(), em=r.end.getUTCMonth();
    const b=buckets.find(b=>b.y===ey&&b.m===em); if(b){b.n++; b.v+=r.value||0;}
  });
  const max=Math.max(1,...buckets.map(b=>b.n));
  const left=44, right=w-20, top=78, base=h-46;
  // grade
  const steps=Math.min(max,4);
  g.font=`400 10px ${CH_FONT}`; g.textAlign='right'; g.textBaseline='middle';
  for(let i=0;i<=steps;i++){
    const val=Math.round(max*i/steps), y=base-(base-top)*(val/max);
    g.strokeStyle=i?'#EEF1F5':'#BCC5D0'; g.lineWidth=1; g.beginPath(); g.moveTo(left,y+.5); g.lineTo(right,y+.5); g.stroke();
    g.fillStyle='#97A1AF'; g.fillText(String(val),left-8,y);
  }
  const slot=(right-left)/buckets.length, bw=Math.min(34,slot*0.58);
  g.textAlign='center';
  buckets.forEach((b,i)=>{
    const x=left+i*slot+(slot-bw)/2, bh=(base-top)*(b.n/max);
    const soon=!b.over&&i<=3;
    g.fillStyle=b.over?'#B42318':soon?'#A3620A':'#1F4F8A';
    if(b.n) g.fillRect(x,base-bh,bw,bh);
    if(b.n){ g.fillStyle='#0F1B2D'; g.font=`700 11px ${CH_FONT}`; g.textBaseline='bottom'; g.fillText(String(b.n),x+bw/2,base-bh-4); }
    g.textBaseline='top'; g.fillStyle=b.over?'#B42318':'#3B4859'; g.font=`${b.over?600:500} 10px ${CH_FONT}`;
    g.fillText(b.lbl,x+bw/2,base+8);
    if(b.v){ g.fillStyle='#97A1AF'; g.font=`400 9px ${CH_FONT}`; g.fillText(moneyShort(b.v),x+bw/2,base+22); }
  });
  // legenda
  g.textAlign='left'; g.textBaseline='middle'; g.font=`500 10px ${CH_FONT}`;
  let lx=w-330; const ly=30;
  [['#B42318','Vencidos'],['#A3620A','Próximos 3 meses'],['#1F4F8A','Demais meses']].forEach(([col,t])=>{
    g.fillStyle=col; g.fillRect(lx,ly-5,10,10); g.fillStyle='#3B4859'; g.fillText(t,lx+15,ly); lx+=g.measureText(t).width+38;
  });
  g.textAlign='left'; g.textBaseline='alphabetic';
  return c;
}

function chartPayments(mk,pay,w,h){
  const {c,g}=chCanvas(mk,w,h,'Pagamentos por mês','Previsto e pago nos últimos 6 meses e previsto para os próximos 6 (contratos do Autec)');
  const M=pay.months, max=Math.max(1,...M.map(m=>Math.max(m.prev,m.paid)));
  const left=64, right=w-20, top=78, base=h-46, steps=4;
  g.font=`400 10px ${CH_FONT}`; g.textAlign='right'; g.textBaseline='middle';
  for(let i=0;i<=steps;i++){ const val=max*i/steps, y=base-(base-top)*(i/steps);
    g.strokeStyle=i?'#EEF1F5':'#BCC5D0'; g.lineWidth=1; g.beginPath(); g.moveTo(left,y+.5); g.lineTo(right,y+.5); g.stroke();
    g.fillStyle='#97A1AF'; g.fillText(moneyShort(val),left-8,y); }
  const slot=(right-left)/M.length, bw=Math.min(16,slot*0.3), cur=todayISO().slice(0,7);
  g.textAlign='center';
  M.forEach((m,i)=>{
    const cx=left+i*slot+slot/2, future=m.key>cur;
    const hp=(base-top)*(m.prev/max), hpd=(base-top)*(m.paid/max);
    g.fillStyle=future?'#D6E2F1':'#BFD0E6'; if(m.prev) g.fillRect(cx-bw-1,base-hp,bw,hp);
    if(!future){ g.fillStyle='#1F4F8A'; if(m.paid) g.fillRect(cx+1,base-hpd,bw,hpd); }
    if(m.late){ g.fillStyle='#B42318'; g.beginPath(); g.arc(cx,base-Math.max(hp,hpd)-9,3.5,0,Math.PI*2); g.fill(); }
    g.textBaseline='top'; g.fillStyle=m.key===cur?'#0F1B2D':'#3B4859'; g.font=`${m.key===cur?700:500} 10px ${CH_FONT}`; g.fillText(m.lbl,cx,base+8);
  });
  g.textAlign='left'; g.textBaseline='middle'; g.font=`500 10px ${CH_FONT}`;
  let lx=w-390; const ly=30;
  [['#BFD0E6','Previsto'],['#1F4F8A','Pago'],['#B42318','Mês com atraso']].forEach(([col,t],k)=>{
    g.fillStyle=col; if(k===2){ g.beginPath(); g.arc(lx+5,ly,4,0,Math.PI*2); g.fill(); } else g.fillRect(lx,ly-5,10,10);
    g.fillStyle='#3B4859'; g.fillText(t,lx+15,ly); lx+=g.measureText(t).width+38; });
  g.textBaseline='alphabetic';
  return c;
}

// Gera as imagens dos gráficos; devolve null se o ambiente não suportar
function renderReportCharts(files,mk){
  try{
    const rows=reportRows(files);
    const png=c=>c.toDataURL('image/png');
    return {
      status:png(chartStatus(mk,rows,450,270)),
      spaces:png(chartSpaces(mk,rows,450,270)),
      timeline:png(chartTimeline(mk,rows,912,290)),
      payments:(()=>{ const pay=payReport(files); return pay?png(chartPayments(mk,pay,912,290)):null; })(),
    };
  }catch(e){ console.warn('[Autec] gráficos não gerados',e); return null; }
}

// ── Monta o workbook (sem dependências de DOM) ──
function buildReportWorkbook(ExcelJS,files,{scope='Todos os espaços',logo=null,charts=null}={}){
  const rows=reportRows(files);
  const wb=new ExcelJS.Workbook();
  wb.creator='Autec — Gestão de contratos'; wb.company='Autec'; wb.title='Relatório de Contratos';
  wb.created=wb.modified=new Date();
  wb.calcProperties.fullCalcOnLoad=true;
  const logoId=logo?wb.addImage({base64:logo,extension:'png'}):null;
  const subtitle=`Escopo: ${scope}     •     ${rows.length} documento${rows.length===1?'':'s'}     •     Emitido em ${nowLabel()}`;

  const N=rows.length, H=6, D1=H+1, DN=H+N;
  const rng=col=>`Contratos!$${col}$${D1}:$${col}$${DN}`;
  const count=s=>rows.filter(r=>r.status===s).length;
  const sumBy=pred=>rows.filter(pred).reduce((a,r)=>a+(r.value||0),0);
  const total=sumBy(()=>true);

  // ── ABA 1 — RESUMO EXECUTIVO ──
  const rs=wb.addWorksheet('Resumo executivo',{views:[{showGridLines:false,zoomScale:100}],properties:{tabColor:{argb:argb(XC.navy)}}});
  rs.columns=[{width:3},...Array(8).fill({width:15.5}),{width:3}];
  const RL=10;
  xBand(wb,rs,RL,'Relatório Executivo de Contratos',subtitle,logoId);

  // Indicadores
  let r=5; xSection(rs,r,2,9,'Indicadores-chave'); r+=2;
  const kpis=[
    ['Contratos no relatório',{formula:`COUNTA(${rng('B')})`,result:N},'#,##0',XC.primary],
    ['Valor mensal total',{formula:`SUM(${rng('F')})`,result:total},'"R$" #,##0.00',XC.primary],
    ['Vencendo',{formula:`COUNTIF(${rng('E')},"${STATUS_LBL.expiring}")`,result:count('expiring')},'#,##0',XSTATUS.expiring.fg],
    ['Vencidos',{formula:`COUNTIF(${rng('E')},"${STATUS_LBL.overdue}")`,result:count('overdue')},'#,##0',XSTATUS.overdue.fg],
  ];
  kpis.forEach(([lbl,val,fmt,col],i)=>{
    const a=2+i*2, b=a+1;
    rs.mergeCells(r,a,r,b); rs.mergeCells(r+1,a,r+1,b);
    const l=rs.getCell(r,a), v=rs.getCell(r+1,a);
    l.value=lbl.toUpperCase(); l.font=xfont({size:8,bold:true,color:XC.t3}); l.alignment={vertical:'bottom',horizontal:'left',indent:1};
    v.value=val; v.numFmt=fmt; v.font=xfont({size:18,bold:true,color:col}); v.alignment={vertical:'middle',horizontal:'left',indent:1};
    for(let k=a;k<=b;k++){
      rs.getCell(r,k).fill=xfill(XC.tint); rs.getCell(r+1,k).fill=xfill(XC.tint);
      rs.getCell(r+1,k).border={bottom:xline(col,'medium')};
    }
    rs.getCell(r,a).border={left:xline(col,'thick')}; rs.getCell(r+1,a).border={left:xline(col,'thick'),bottom:xline(col,'medium')};
  });
  rs.getRow(r).height=20; rs.getRow(r+1).height=34;
  r+=3;

  // Visão gráfica
  if(charts){
    r++; xSection(rs,r,2,9,'Visão gráfica'); r+=2;
    const PX=pt=>pt*4/3;
    // linha 1: dois gráficos lado a lado (270 px de altura)
    const h1=270, rh=18, n1=Math.ceil(h1/PX(rh));
    for(let k=0;k<n1;k++) rs.getRow(r+k).height=rh;
    const colPx=15.5*7+5; // largura aproximada de uma coluna em px
    rs.addImage(wb.addImage({base64:charts.status,extension:'png'}),{tl:{col:1,row:r-1},ext:{width:colPx*4-6,height:h1},editAs:'oneCell'});
    rs.addImage(wb.addImage({base64:charts.spaces,extension:'png'}),{tl:{col:5,row:r-1},ext:{width:colPx*4,height:h1},editAs:'oneCell'});
    r+=n1+1;
    rs.getRow(r-2).addPageBreak(); // agenda começa em página nova na impressão
    const h2=290, n2=Math.ceil(h2/PX(rh));
    for(let k=0;k<n2;k++) rs.getRow(r+k).height=rh;
    rs.addImage(wb.addImage({base64:charts.timeline,extension:'png'}),{tl:{col:1,row:r-1},ext:{width:colPx*8,height:h2},editAs:'oneCell'});
    r+=n2+1;
    if(charts.payments){
      for(let k=0;k<n2;k++) rs.getRow(r+k).height=rh;
      rs.addImage(wb.addImage({base64:charts.payments,extension:'png'}),{tl:{col:1,row:r-1},ext:{width:colPx*8,height:h2},editAs:'oneCell'});
      r+=n2+1;
    }
  }

  // Pagamentos (quadro mensal)
  const pay=payReport(files);
  if(pay){
    r++; xSection(rs,r,2,9,'Pagamentos'); r+=1;
    const xbrl=n=>(n||0).toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ');
    xRow(rs,r,[[2,9,`Pago até hoje: ${xbrl(pay.tot.paid)}   •   Em atraso: ${pay.tot.lateN?`${xbrl(pay.tot.late)} (${pay.tot.lateN} parcela${pay.tot.lateN===1?'':'s'})`:'nada'}   •   Previsto nos próximos 30 dias: ${xbrl(pay.tot.next30)}${pay.tot.diffN?`   •   ${pay.tot.diffN} pagamento(s) com valor diferente do previsto`:''}`,{bold:true,color:pay.tot.lateN?XSTATUS.overdue.fg:XC.navy}]],{fill:XC.tint,height:24}); r++;
    [[2,3,'Mês','left'],[4,5,'Previsto','right'],[6,7,'Pago','right'],[8,9,'Em atraso','right']]
      .forEach(([a,b,t,al])=>{ if(b>a) rs.mergeCells(r,a,r,b); for(let k=a;k<=b;k++) xHeaderCell(rs.getCell(r,k),al); rs.getCell(r,a).value=t; });
    rs.getRow(r).height=22; r++;
    const cur=todayISO().slice(0,7);
    pay.months.forEach((m,i)=>{
      xRow(rs,r,[[2,3,m.lbl+(m.key===cur?' (mês atual)':m.key>cur?' (previsto)':''),{bold:m.key===cur}],[4,5,m.prev,{align:'right',numFmt:XMONEY}],
        [6,7,m.key>cur?'—':m.paid,{align:'right',numFmt:XMONEY}],[8,9,m.late,{align:'right',numFmt:XMONEY,color:m.late?XSTATUS.overdue.fg:XC.t4,bold:!!m.late}]],
        {fill:i%2?XC.zebra:XC.white,height:20}); r++; });
    r++;
  }

  // Distribuição por status
  r++; xSection(rs,r,2,9,'Distribuição por status'); r+=1;
  [[2,3,'Status','left'],[4,4,'Quantidade','center'],[5,5,'% do total','center'],[6,7,'Valor mensal','right'],[8,9,'% do valor','center']]
    .forEach(([a,b,t,al])=>{ if(b>a) rs.mergeCells(r,a,r,b); for(let k=a;k<=b;k++) xHeaderCell(rs.getCell(r,k),al); rs.getCell(r,a).value=t; });
  rs.getRow(r).height=22; r++;
  const stFirst=r;
  ['active','expiring','overdue','expired','pending'].forEach((s,i)=>{
    const q=count(s), v=sumBy(x=>x.status===s), lbl=STATUS_LBL[s];
    xRow(rs,r,[
      [2,3,lbl],
      [4,4,{formula:`COUNTIF(${rng('E')},"${lbl}")`,result:q},{align:'center',numFmt:'#,##0'}],
      [5,5,{formula:`IFERROR(D${r}/$D$${stFirst+5},0)`,result:N?q/N:0},{align:'center',numFmt:'0.0%'}],
      [6,7,{formula:`SUMIF(${rng('E')},"${lbl}",${rng('F')})`,result:v},{align:'right',numFmt:XMONEY}],
      [8,9,{formula:`IFERROR(F${r}/$F$${stFirst+5},0)`,result:total?v/total:0},{align:'center',numFmt:'0.0%'}],
    ],{fill:i%2?XC.zebra:XC.white,height:20});
    xStatusCell(rs.getCell(r,2),s); rs.getCell(r,2).alignment={vertical:'middle',horizontal:'left',indent:1};
    rs.getCell(r,3).fill=xfill(XSTATUS[s].bg);
    r++;
  });
  xRow(rs,r,[
    [2,3,'Total'],
    [4,4,{formula:`SUM(D${stFirst}:D${r-1})`,result:N},{align:'center',numFmt:'#,##0'}],
    [5,5,{formula:`IFERROR(SUM(E${stFirst}:E${r-1}),0)`,result:N?1:0},{align:'center',numFmt:'0.0%'}],
    [6,7,{formula:`SUM(F${stFirst}:F${r-1})`,result:total},{align:'right',numFmt:XMONEY}],
    [8,9,{formula:`IFERROR(SUM(H${stFirst}:H${r-1}),0)`,result:total?1:0},{align:'center',numFmt:'0.0%'}],
  ],{fill:XC.tint2,bold:true,color:XC.navy,borderColor:XC.primary,borderStyle:'medium',height:22});
  r+=2;

  // Distribuição por espaço (1º nível)
  const bySpace={};
  rows.forEach(x=>{const k=x.top; const o=bySpace[k]||(bySpace[k]={n:0,active:0,expiring:0,overdue:0,v:0}); o.n++; o.v+=x.value||0; if(o[x.status]!=null) o[x.status]++;});
  const spaces=Object.entries(bySpace).sort((a,b)=>b[1].v-a[1].v||b[1].n-a[1].n);
  xSection(rs,r,2,9,'Distribuição por espaço'); r++;
  [[2,4,'Espaço','left'],[5,5,'Contratos','center'],[6,6,'Ativos','center'],[7,7,'Vencendo','center'],[8,8,'Vencidos','center'],[9,9,'Valor mensal','right']]
    .forEach(([a,b,t,al])=>{ if(b>a) rs.mergeCells(r,a,r,b); for(let k=a;k<=b;k++) xHeaderCell(rs.getCell(r,k),al); rs.getCell(r,a).value=t; });
  rs.getRow(r).height=22; r++;
  spaces.forEach(([name,o],i)=>{
    xRow(rs,r,[
      [2,4,name,{bold:true}],[5,5,o.n,{align:'center'}],
      [6,6,o.active,{align:'center',color:o.active?XSTATUS.active.fg:XC.t4}],
      [7,7,o.expiring,{align:'center',color:o.expiring?XSTATUS.expiring.fg:XC.t4,bold:!!o.expiring}],
      [8,8,o.overdue,{align:'center',color:o.overdue?XSTATUS.overdue.fg:XC.t4,bold:!!o.overdue}],
      [9,9,o.v,{align:'right',numFmt:XMONEY}],
    ],{fill:i%2?XC.zebra:XC.white,height:20});
    r++;
  });
  r++;

  // Contratos que exigem atenção
  const att=rows.filter(x=>x.status==='overdue'||x.status==='expiring').sort((a,b)=>(a.days??1e9)-(b.days??1e9));
  xSection(rs,r,2,9,'Contratos que exigem atenção'); r++;
  if(!att.length){
    xRow(rs,r,[[2,9,'Nenhum contrato vencido ou próximo do vencimento neste recorte.',{color:XSTATUS.active.fg}]],{fill:XSTATUS.active.bg,height:24}); r++;
  }else{
    [[2,4,'Documento','left'],[5,6,'Espaço','left'],[7,7,'Término','center'],[8,8,'Prazo','center'],[9,9,'Status','center']]
      .forEach(([a,b,t,al])=>{ if(b>a) rs.mergeCells(r,a,r,b); for(let k=a;k<=b;k++) xHeaderCell(rs.getCell(r,k),al); rs.getCell(r,a).value=t; });
    rs.getRow(r).height=22; r++;
    const MAX=15;
    att.slice(0,MAX).forEach((x,i)=>{
      xRow(rs,r,[
        [2,4,x.name,{wrap:true}],[5,6,x.space,{color:XC.t2,wrap:true}],
        [7,7,x.end,{align:'center',numFmt:'dd/mm/yyyy'}],
        [8,8,daysLabel(x.days),{align:'center',color:XSTATUS[x.status].fg,bold:true}],
        [9,9,x.statusLbl],
      ],{fill:i%2?XC.zebra:XC.white,height:Math.max(20,Math.max(Math.ceil(x.name.length/44),Math.ceil(x.space.length/30))*14+6)});
      xStatusCell(rs.getCell(r,9),x.status);
      r++;
    });
    if(att.length>MAX){ xRow(rs,r,[[2,9,`+ ${att.length-MAX} outro(s) — veja a aba “Contratos”.`,{color:XC.t3}]],{height:18}); r++; }
  }
  r++;
  rs.mergeCells(r,2,r,9);
  const nt=rs.getCell(r,2);
  nt.value='Relatório gerado automaticamente pelo Autec. Valores mensais conforme cadastrado em cada documento; contratos com valor variável não entram nos totais. Informação de uso interno.';
  nt.font=xfont({size:8,italic:true,color:XC.t3}); nt.alignment={wrapText:true,vertical:'top'}; rs.getRow(r).height=26;
  xPage(rs);

  // ── ABA 2 — CONTRATOS (base detalhada) ──
  const cols=[
    {h:'Nº',w:6,al:'center'},{h:'Documento',w:42,al:'left'},{h:'Espaço',w:30,al:'left'},{h:'Tipo',w:18,al:'left'},
    {h:'Status',w:13,al:'center'},{h:'Valor mensal',w:17,al:'right'},{h:'Início',w:12,al:'center'},{h:'Término',w:12,al:'center'},
    {h:'Prazo (dias)',w:12,al:'center'},{h:'Dia de pagto.',w:12,al:'center'},{h:'Forma de pagamento',w:20,al:'left'},
    {h:'Partes',w:34,al:'left'},{h:'CNPJ',w:22,al:'left'},{h:'Responsável',w:20,al:'left'},{h:'Atualizado em',w:13,al:'center'},
  ];
  const LC=cols.length;
  const ws=wb.addWorksheet('Contratos',{views:[{state:'frozen',ySplit:H,xSplit:2,showGridLines:false}],properties:{tabColor:{argb:argb(XC.primary)}}});
  ws.columns=cols.map(c=>({width:c.w}));
  xBand(wb,ws,LC,'Base Detalhada de Contratos',subtitle,logoId);
  ws.getRow(5).height=6;
  const hr=ws.getRow(H); hr.height=30;
  cols.forEach((c,i)=>{ const cell=ws.getCell(H,i+1); cell.value=c.h; xHeaderCell(cell,c.al); });

  rows.forEach((x,i)=>{
    const rr=D1+i;
    const vals=[
      i+1, x.name, x.space, x.type, x.statusLbl, x.value??(x.valueTxt||null), x.start, x.end,
      x.days, x.payDay, x.payment, x.parties.join('\n')||'—', x.cnpj.join('\n')||'—', x.responsible, x.updated,
    ];
    const lines=Math.max(1,x.parties.length,x.cnpj.length,Math.ceil(x.name.length/46),Math.ceil(x.space.length/32));
    ws.getRow(rr).height=Math.max(20,lines*14+6);
    vals.forEach((v,j)=>{
      const c=ws.getCell(rr,j+1), col=cols[j];
      c.value=(v===null||v===undefined||v==='')?(j===5||j===8?null:'—'):v;
      c.font=xfont({size:10,color:j===0?XC.t4:(j===2||j===13?XC.t2:XC.t1),bold:j===1});
      c.alignment={vertical:'middle',horizontal:col.al,wrapText:[1,2,11,12].includes(j),indent:col.al==='left'?1:0};
      c.fill=xfill(i%2?XC.zebra:XC.white);
      c.border={bottom:xline(XC.line)};
    });
    ws.getCell(rr,6).numFmt=XMONEY;
    [7,8,15].forEach(k=>ws.getCell(rr,k).numFmt='dd/mm/yyyy');
    const dc=ws.getCell(rr,9);
    dc.numFmt='#,##0;-#,##0;0';
    if(x.days!=null&&(x.status==='overdue'||x.status==='expiring')) dc.font=xfont({bold:true,color:XSTATUS[x.status].fg});
    xStatusCell(ws.getCell(rr,5),x.status);
  });

  // Linha de totais
  const TR=DN+1;
  for(let k=1;k<=LC;k++){ const c=ws.getCell(TR,k); c.fill=xfill(XC.tint2); c.border={top:xline(XC.primary,'medium'),bottom:xline(XC.primary,'medium')}; c.font=xfont({bold:true,color:XC.navy}); }
  ws.mergeCells(TR,1,TR,4);
  ws.getCell(TR,1).value={formula:`"Total — "&SUBTOTAL(103,B${D1}:B${DN})&" documento(s) exibido(s)"`,result:`Total — ${N} documento(s) exibido(s)`};
  ws.getCell(TR,1).alignment={vertical:'middle',indent:1};
  ws.getCell(TR,6).value={formula:`SUBTOTAL(109,F${D1}:F${DN})`,result:total};
  ws.getCell(TR,6).numFmt=XMONEY; ws.getCell(TR,6).alignment={vertical:'middle',horizontal:'right'};
  ws.getRow(TR).height=24;

  ws.autoFilter={from:{row:H,column:1},to:{row:Math.max(H,DN),column:LC}};
  xPage(ws,`${H}:${H}`);

  // ── ABA 3 — PAGAMENTOS (uma linha por parcela) ──
  if(pay){
    const pc=[{h:'Contrato',w:40,al:'left'},{h:'Fornecedor',w:28,al:'left'},{h:'Espaço',w:26,al:'left'},{h:'Vencimento',w:12,al:'center'},{h:'Valor previsto',w:16,al:'right'},
      {h:'Situação',w:16,al:'center'},{h:'Pago em',w:12,al:'center'},{h:'Valor pago',w:16,al:'right'},{h:'Diferença',w:14,al:'right'},{h:'Nota fiscal',w:14,al:'left'}];
    const PL=pc.length, PN=pay.list.length, P1=H+1, PE=H+PN;
    const wp=wb.addWorksheet('Pagamentos',{views:[{state:'frozen',ySplit:H,xSplit:1,showGridLines:false}],properties:{tabColor:{argb:argb('1D7A4D')}}});
    wp.columns=pc.map(c=>({width:c.w}));
    xBand(wb,wp,PL,'Calendário de Pagamentos',`${subtitle}     •     ${PN} parcela${PN===1?'':'s'}`,logoId);
    wp.getRow(5).height=6; wp.getRow(H).height=30;
    pc.forEach((c,i)=>{ const cell=wp.getCell(H,i+1); cell.value=c.h; xHeaderCell(cell,c.al); });
    pay.list.sort((a,b)=>a.dueIso.localeCompare(b.dueIso)||a.name.localeCompare(b.name)).forEach((x,i)=>{
      const rr=P1+i, diff=x.paid!=null?x.paid-x.prev:null;
      const vals=[x.name,x.party||'—',x.space,x.due,x.prev,x.stLbl,x.paidAt,x.paid,{formula:`IF(H${rr}="","",H${rr}-E${rr})`,result:diff??''},x.nf||'—'];
      wp.getRow(rr).height=Math.max(20,Math.ceil(x.name.length/44)*14+6);
      vals.forEach((v,j)=>{ const c=wp.getCell(rr,j+1), col=pc[j];
        c.value=v==null?null:v; c.font=xfont({size:10,bold:j===0,color:j===2?XC.t2:XC.t1});
        c.alignment={vertical:'middle',horizontal:col.al,wrapText:j<3,indent:col.al==='left'?1:0};
        c.fill=xfill(i%2?XC.zebra:XC.white); c.border={bottom:xline(XC.line)}; });
      [4,7].forEach(k=>wp.getCell(rr,k).numFmt='dd/mm/yyyy'); [5,8,9].forEach(k=>wp.getCell(rr,k).numFmt=XMONEY);
      const sc=wp.getCell(rr,6), p=PAY_XST[x.st]||PAY_XST.aberto; sc.fill=xfill(p.bg); sc.font=xfont({size:9,bold:true,color:p.fg});
    });
    const TT=PE+1;
    for(let k=1;k<=PL;k++){ const c=wp.getCell(TT,k); c.fill=xfill(XC.tint2); c.border={top:xline(XC.primary,'medium'),bottom:xline(XC.primary,'medium')}; c.font=xfont({bold:true,color:XC.navy}); }
    wp.mergeCells(TT,1,TT,4);
    wp.getCell(TT,1).value={formula:`"Total — "&SUBTOTAL(103,A${P1}:A${PE})&" parcela(s) exibida(s)"`,result:`Total — ${PN} parcela(s) exibida(s)`}; wp.getCell(TT,1).alignment={vertical:'middle',indent:1};
    [[5,'E'],[8,'H']].forEach(([k,L])=>{ const c=wp.getCell(TT,k); c.value={formula:`SUBTOTAL(109,${L}${P1}:${L}${PE})`}; c.numFmt=XMONEY; c.alignment={vertical:'middle',horizontal:'right'}; });
    wp.getRow(TT).height=24;
    wp.autoFilter={from:{row:H,column:1},to:{row:Math.max(H,PE),column:PL}};
    xPage(wp,`${H}:${H}`);
  }

  return wb;
}

// ── Ponto de entrada usado pelos botões ──
async function exportReport(files,filename,scope){
  if(!files||!files.length){showToast('Nenhum documento para exportar','var(--amber)'); return;}
  filename=String(filename||`autec-contratos-${todayISO()}`).replace(/\.(csv|xlsx?)$/i,'')+'.xlsx';
  showToast('Gerando planilha…','var(--blue)');
  try{
    const [ExcelJS,logo]=await Promise.all([loadExcelJS(),loadLogoPNG()]);
    try{ await document.fonts?.load?.("600 14px 'IBM Plex Sans'"); }catch(e){}
    const charts=renderReportCharts(files,(w,h)=>{const c=document.createElement('canvas'); c.width=w; c.height=h; return c;});
    const wb=buildReportWorkbook(ExcelJS,files,{scope:scope||'Todos os espaços',logo,charts});
    const buf=await wb.xlsx.writeBuffer();
    const url=URL.createObjectURL(new Blob([buf],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'}));
    const a=document.createElement('a'); a.href=url; a.download=filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=>URL.revokeObjectURL(url),10000);
    showToast('Relatório exportado (Excel)','var(--green)');
  }catch(e){
    console.error('[Autec] exportação',e);
    showToast('Não foi possível gerar a planilha. Verifique a conexão e tente novamente.','var(--red)');
  }
}

