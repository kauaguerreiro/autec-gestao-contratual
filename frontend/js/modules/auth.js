/* Autec — Login, cadastro, sessão e animações de entrada */
// ── AUTH SYSTEM ──
const USERS_KEY = 'lxv_users';
const SESSION_KEY = 'lxv_session';

function getUsers(){
  try{ return JSON.parse(LS.getItem(USERS_KEY)||'[]'); } catch(e){ return []; }
}
function saveUsers(u){ LS.setItem(USERS_KEY, JSON.stringify(u)); }
function getSession(){ try{ return JSON.parse(LS.getItem(SESSION_KEY)||SS.getItem(SESSION_KEY)||'null'); } catch(e){ return null; } }
// "Lembrar de mim": marcado → fica salvo; desmarcado → só até fechar o navegador
function saveSession(u, remember=true){
  const {hash, salt, algo, ...safe}=u;
  clearSession();
  (remember?LS:SS).setItem(SESSION_KEY, JSON.stringify(safe));
}
function clearSession(){ LS.removeItem(SESSION_KEY); SS.removeItem(SESSION_KEY); }

// ── SENHAS NO MODO LOCAL ──
// PBKDF2-SHA256 com sal aleatório por usuário (Web Crypto). O código antigo (hashPass) ficou
// só para reconhecer contas criadas antes desta versão; elas são atualizadas no próximo login.
function hashPass(p){ let h=0; for(let i=0;i<p.length;i++){h=((h<<5)-h)+p.charCodeAt(i);h|=0;} return h.toString(36); }
const PBKDF2_ITER=150000;
const b64=buf=>btoa(String.fromCharCode(...new Uint8Array(buf)));
function cryptoOK(){ return !!(window.crypto&&crypto.subtle&&crypto.getRandomValues); }
async function pbkdf2(pass,saltB64){
  const salt=Uint8Array.from(atob(saltB64),c=>c.charCodeAt(0));
  const key=await crypto.subtle.importKey('raw',new TextEncoder().encode(pass),'PBKDF2',false,['deriveBits']);
  return b64(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt,iterations:PBKDF2_ITER},key,256));
}
/** Identificador da conta local tirado do e-mail: recriar a conta com o mesmo e-mail traz os contratos de volta. */
async function accountIdFor(email){
  const e=String(email||'').trim().toLowerCase();
  if(!cryptoOK()) return 'u_e'+hashPass(e);
  const h=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('autec:'+e));
  return 'u_e'+[...new Uint8Array(h)].slice(0,10).map(b=>b.toString(16).padStart(2,'0')).join('');
}
/** Grava a senha no registro do usuário (hash + sal). */
async function setUserPassword(u,pass){
  if(!cryptoOK()){ u.hash=hashPass(pass); delete u.salt; delete u.algo; return; } // navegador sem Web Crypto (ex.: http fora do localhost)
  const salt=b64(crypto.getRandomValues(new Uint8Array(16)));
  u.salt=salt; u.algo='pbkdf2'; u.hash=await pbkdf2(pass,salt);
}
/** Confere a senha; contas antigas são migradas para PBKDF2 quando a senha confere. */
async function checkUserPassword(u,pass){
  if(!u||!u.hash) return false;
  if(u.algo==='pbkdf2'){ if(!cryptoOK()) return false; return (await pbkdf2(pass,u.salt))===u.hash; }
  if(u.hash!==hashPass(pass)) return false;
  if(cryptoOK()){ const users=getUsers(); const x=users.find(y=>y.id===u.id); if(x){ await setUserPassword(x,pass); saveUsers(users); } }
  return true;
}

/** No servidor a senha precisa de 10+ caracteres com letras e números (no modo local, 8). */
function passProblem(p){
  if(!API.online) return p.length<8?'Mínimo de 8 caracteres':null;
  if(p.length<10) return 'Mínimo de 10 caracteres';
  if(!/[a-zA-Z]/.test(p)||!/\d/.test(p)) return 'Use letras e números';
  return null;
}
function domainProblem(email){
  const d=(API.online&&API.domains)||[]; if(!d.length) return null;
  return d.includes((email.split('@')[1]||'').toLowerCase())?null:'Use seu e-mail corporativo ('+d.map(x=>'@'+x).join(', ')+')';
}

/** Na nuvem, quem cria conta sem convite abre uma empresa nova. */
function needsCompany(){ return !!API.cloud&&!API.invite; }

let authTab = 'login';

function switchTab(tab){
  authTab = tab;
  const h=document.querySelector('.auth-heading'), hs=document.querySelector('.auth-heading-sub');
  if(h) h.textContent = tab==='login'?'Acesse sua conta':'Criar conta';
  if(hs) hs.textContent = tab==='login'?'Use sua conta corporativa.':'Use seu e-mail corporativo.';
  document.getElementById('tabLogin').classList.toggle('active', tab==='login');
  document.getElementById('tabRegister').classList.toggle('active', tab==='register');
  renderAuthForm();
}

function renderAuthForm(){
  const el = document.getElementById('authFormArea');
  document.getElementById('authCard')?.classList.remove('plain');
  if(authTab === 'login'){
    el.innerHTML = `
      ${API.invite?`<div class="auth-notice" role="status"><span>Você foi convidado para a equipe de <strong>${esc(API.invite.company)}</strong>. ${authTab==='login'?'Entre com o e-mail convidado para aceitar.':'Crie sua senha para entrar.'}</span></div>`:''}
      <div class="auth-field">
        <div class="auth-label">
          <svg width="12" height="12" viewBox="0 0 14 14" fill="none"><rect x="1.5" y="5" width="11" height="8" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5V3.5a2.5 2.5 0 015 0V5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          E-mail
        </div>
        <div class="auth-input-wrap">
          <svg class="auth-input-icon" width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="2" y="4" width="12" height="9" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M2 6l6 4 6-4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input class="auth-input has-icon" id="li_email" type="email" placeholder="seu@email.com" onkeydown="if(event.key==='Enter')doLogin()">
        </div>
        <div class="auth-error-msg" id="li_email_err" style="display:none"></div>
      </div>
      <div class="auth-field">
        <div class="auth-label">
          <svg width="12" height="12" viewBox="0 0 14 14" fill="none"><rect x="1.5" y="5" width="11" height="8" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5V3.5a2.5 2.5 0 015 0V5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          Senha
        </div>
        <div class="auth-input-wrap">
          <svg class="auth-input-icon" width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="1.5" y="5" width="11" height="8" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5V3.5a2.5 2.5 0 015 0V5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input class="auth-input has-icon has-eye" id="li_pass" type="password" placeholder="••••••••" onkeydown="if(event.key==='Enter')doLogin()">
          <span class="auth-eye" onclick="toggleEye('li_pass','li_eye')" id="li_eye">${eyeIcon(false)}</span>
        </div>
        <div class="auth-error-msg" id="li_pass_err" style="display:none"></div>
      </div>
      <div class="auth-row">
        <label class="auth-check-label">
          <input type="checkbox" class="auth-check" id="li_remember" checked> Lembrar de mim
        </label>
        <button class="auth-link" onclick="showForgot()">Esqueceu a senha?</button>
      </div>
      <button class="auth-btn" id="li_btn" onclick="doLogin()">Entrar na plataforma</button>
      <div class="auth-divider"><div class="auth-divider-line"></div><span class="auth-divider-text">ou continue com</span><div class="auth-divider-line"></div></div>
      <div class="social-area" id="socialArea"></div>
      <div class="auth-footer">Ainda não tem acesso? <button class="auth-link" onclick="switchTab('register')">Criar conta</button></div>
    `;
    renderSocial();
  } else {
    el.innerHTML = `
      ${API.invite?`<div class="auth-notice" role="status"><span>Você foi convidado para a equipe de <strong>${esc(API.invite.company)}</strong>. ${authTab==='login'?'Entre com o e-mail convidado para aceitar.':'Crie sua senha para entrar.'}</span></div>`:''}
      <div class="auth-field">
        <div class="auth-label">Nome completo</div>
        <div class="auth-input-wrap">
          <svg class="auth-input-icon" width="14" height="14" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="5.5" r="3" stroke="currentColor" stroke-width="1.3"/><path d="M2 14a6 6 0 0112 0" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input class="auth-input has-icon" id="rg_name" type="text" placeholder="Ana Medeiros" oninput="validateRegister()">
        </div>
        <div class="auth-error-msg" id="rg_name_err" style="display:none"></div>
      </div>
      <div class="auth-field">
        <div class="auth-label">E-mail corporativo</div>
        <div class="auth-input-wrap">
          <svg class="auth-input-icon" width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="2" y="4" width="12" height="9" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M2 6l6 4 6-4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input class="auth-input has-icon" id="rg_email" type="email" placeholder="ana@empresa.com.br" oninput="validateRegister()" ${API.invite?`value="${esc(API.invite.email)}" readonly`:''}>
        </div>
        <div class="auth-error-msg" id="rg_email_err" style="display:none"></div>
      </div>
      ${needsCompany()?`<div class="auth-field">
        <div class="auth-label">Nome da empresa</div>
        <div class="auth-input-wrap">
          <svg class="auth-input-icon" width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M3 14V3.5A1.5 1.5 0 014.5 2h5A1.5 1.5 0 0111 3.5V14M11 7h1.5A1.5 1.5 0 0114 8.5V14M1.5 14h13M5.5 5.5h3M5.5 8.5h3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input class="auth-input has-icon" id="rg_company" type="text" maxlength="120" placeholder="Nome da sua empresa" oninput="validateRegister()">
        </div>
        <div class="auth-hint" style="font-size:11.5px;color:var(--t3);margin-top:6px">Você será o administrador. Se sua empresa já usa o Autec, peça um convite.</div>
      </div>`:''}
      <div class="auth-field">
        <div class="auth-label">Senha</div>
        <div class="auth-input-wrap">
          <svg class="auth-input-icon" width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="1.5" y="5" width="11" height="8" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5V3.5a2.5 2.5 0 015 0V5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input class="auth-input has-icon has-eye" id="rg_pass" type="password" placeholder="${API.online?'Mín. 10 caracteres, com letras e números':'Mín. 8 caracteres'}" oninput="updateStrength();validateRegister()">
          <span class="auth-eye" onclick="toggleEye('rg_pass','rg_eye')" id="rg_eye">${eyeIcon(false)}</span>
        </div>
        <div class="strength-bar" id="strengthBar">
          <div class="strength-seg" id="s1"></div><div class="strength-seg" id="s2"></div><div class="strength-seg" id="s3"></div><div class="strength-seg" id="s4"></div>
        </div>
        <div class="strength-label" id="strengthLabel" style="color:var(--t4);font-size:10px"></div>
        <div class="auth-error-msg" id="rg_pass_err" style="display:none"></div>
      </div>
      <div class="auth-field">
        <div class="auth-label">Confirmar senha</div>
        <div class="auth-input-wrap">
          <svg class="auth-input-icon" width="14" height="14" viewBox="0 0 14 14" fill="none"><rect x="1.5" y="5" width="11" height="8" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5V3.5a2.5 2.5 0 015 0V5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          <input class="auth-input has-icon has-eye" id="rg_confirm" type="password" placeholder="Repita a senha" oninput="validateRegister()" onkeydown="if(event.key==='Enter')doRegister()">
          <span class="auth-eye" onclick="toggleEye('rg_confirm','rg_ceye')" id="rg_ceye">${eyeIcon(false)}</span>
        </div>
        <div class="auth-error-msg" id="rg_confirm_err" style="display:none"></div>
      </div>
      <div style="margin-bottom:18px">
        <label class="auth-check-label">
          <input type="checkbox" class="auth-check" id="rg_terms" onchange="validateRegister()">
          <span>Aceito os <button class="auth-link" style="display:inline;font-size:inherit" onclick="event.preventDefault();event.stopPropagation();showLegal('termos')">Termos de Uso</button> e <button class="auth-link" style="display:inline;font-size:inherit" onclick="event.preventDefault();event.stopPropagation();showLegal('privacidade')">Política de Privacidade</button></span>
        </label>
      </div>
      <div class="auth-hint" id="rg_terms_hint" style="display:none;font-size:11.5px;color:var(--amber);margin:-10px 0 12px">Marque o aceite dos Termos de Uso para continuar.</div>
      <button class="auth-btn" id="rg_btn" onclick="doRegister()" disabled>Criar minha conta</button>
      <div class="auth-footer">Já tem conta? <button class="auth-link" onclick="switchTab('login')">Entrar agora</button></div>
    `;
  }
  setTimeout(()=>{
    const first = document.querySelector('#authFormArea input');
    if(first) first.focus();
  },50);
}

function eyeIcon(visible){
  return visible
    ? `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M1 8s3-5 7-5 7 5 7 5-3 5-7 5-7-5-7-5z" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.3"/><path d="M3 3l10 10" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`
    : `<svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M1 8s3-5 7-5 7 5 7 5-3 5-7 5-7-5-7-5z" stroke="currentColor" stroke-width="1.3"/><circle cx="8" cy="8" r="2" stroke="currentColor" stroke-width="1.3"/></svg>`;
}

function toggleEye(inputId, eyeId){
  const inp = document.getElementById(inputId);
  const eye = document.getElementById(eyeId);
  if(!inp||!eye) return;
  const show = inp.type==='password';
  inp.type = show?'text':'password';
  eye.innerHTML = eyeIcon(show);
}

function fieldErr(id, msg){
  const el = document.getElementById(id);
  if(!el) return;
  if(msg){
    el.style.display='flex';
    el.innerHTML=`<svg width="11" height="11" viewBox="0 0 12 12" fill="none"><circle cx="6" cy="6" r="5" stroke="currentColor" stroke-width="1.2"/><path d="M6 4v2.5M6 8h.01" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/></svg>${msg}`;
  } else {
    el.style.display='none'; el.innerHTML='';
  }
}

function setInputState(id, state){
  const inp = document.getElementById(id);
  if(!inp) return;
  inp.classList.toggle('error', state==='error');
}

// ── Password strength ──
function updateStrength(){
  const p = document.getElementById('rg_pass')?.value||'';
  let score=0;
  if(p.length>=8) score++;
  if(/[A-Z]/.test(p)) score++;
  if(/[0-9]/.test(p)) score++;
  if(/[^A-Za-z0-9]/.test(p)) score++;
  const colors=['','var(--red)','var(--amber)','var(--blue)','var(--green)'];
  const labels=['','Muito fraca','Fraca','Boa','Forte'];
  for(let i=1;i<=4;i++){
    const seg=document.getElementById('s'+i);
    if(seg) seg.style.background = i<=score ? colors[score] : 'var(--s5)';
  }
  const lbl=document.getElementById('strengthLabel');
  if(lbl){lbl.textContent=p.length>0?labels[score]:''; lbl.style.color=colors[score];}
}

// ── Validate register form (enable/disable button) ──
function validateRegister(){
  const name=(document.getElementById('rg_name')?.value||'').trim();
  const email=(document.getElementById('rg_email')?.value||'').trim();
  const pass=document.getElementById('rg_pass')?.value||'';
  const confirm=document.getElementById('rg_confirm')?.value||'';
  const terms=document.getElementById('rg_terms')?.checked;
  const btn=document.getElementById('rg_btn');
  const filled = name.length>1 && (!needsCompany()||(document.getElementById('rg_company')?.value||'').trim().length>1) && /\S+@\S+\.\S+/.test(email) && !passProblem(pass) && pass===confirm;
  const valid = filled && terms;
  if(btn) btn.disabled = !valid;
  const hint=document.getElementById('rg_terms_hint'); if(hint) hint.style.display=(filled&&!terms)?'block':'none';
}

// ── LOGIN ──
/** Converte o usuário vindo do servidor para o formato de sessão da interface. */
function sessionUser(u){
  return {id:u.id,name:u.name,email:u.email,initials:u.initials,company:u.company||'',role:u.role==='admin'?'Administrador':'Usuário'};
}
/** Depois do login no servidor: guarda a sessão e baixa o espaço de trabalho. */
async function afterServerLogin(u,remember){
  const me=await API.me();
  if(me.termsVersion!==me.termsCurrent) await askTerms();
  const su=sessionUser(me);
  saveSession(su,remember);
  applyWorkspace(await API.loadSpaces());
  if(API.cloud) setTimeout(nuvemOffer,3500);
  return su;
}
/** Contas que ainda não aceitaram a versão atual dos termos (ex.: login pelo Google) aceitam aqui. */
function askTerms(){
  return new Promise((resolve,reject)=>{
    makeModal(`<div class="modal" style="max-width:460px">
      <div class="modal-title">Termos de Uso e Privacidade</div>
      <div class="modal-sub">Para usar o Autec, leia e aceite os <button class="auth-link" style="display:inline" onclick="showLegal('termos')">Termos de Uso</button> e a <button class="auth-link" style="display:inline" onclick="showLegal('privacidade')">Política de Privacidade</button>, que explicam como os contratos são guardados, quem pode vê-los e como a leitura por IA funciona.</div>
      <div class="modal-actions"><button class="btn-save" id="trOk">Li e aceito</button><button class="btn-ghost" id="trNo">Não aceito</button></div></div>`);
    document.getElementById('trOk').onclick=async()=>{ try{ await API.acceptTerms(); closeModal(); resolve(); }catch(e){ showToast(e.message,'var(--red)'); } };
    document.getElementById('trNo').onclick=()=>{ closeModal(); API.logout(); reject(new Error('É preciso aceitar os termos para usar o Autec.')); };
  });
}
/** Conta criada, mas aguardando o administrador liberar. */
function showPendingApproval(name){
  document.getElementById('authFormArea').innerHTML=`
    <div class="auth-success">
      <div class="auth-success-icon" style="background:rgba(217,119,6,.12);color:var(--amber)">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/><path d="M12 7v5l3 2" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>
      </div>
      <div style="font-size:17px;font-weight:700;color:var(--t1)">Conta criada. Aguardando aprovação.</div>
      <div style="font-size:13px;color:var(--t3);line-height:1.6">${name?esc(name.split(' ')[0])+', s':'S'}eu acesso será liberado assim que um administrador aprovar o cadastro.</div>
      <button class="auth-btn" style="margin-top:14px" onclick="switchTab('login')">Voltar ao login</button>
    </div>`;
}
function doLogin(){
  const email=(document.getElementById('li_email')?.value||'').trim().toLowerCase();
  const pass=document.getElementById('li_pass')?.value||'';
  let valid=true;

  fieldErr('li_email_err',''); setInputState('li_email','');
  fieldErr('li_pass_err',''); setInputState('li_pass','');
  loginNotice('');

  if(!email||!/\S+@\S+\.\S+/.test(email)){
    fieldErr('li_email_err','E-mail inválido'); setInputState('li_email','error'); valid=false;
  }
  if(!pass){
    fieldErr('li_pass_err','Informe sua senha'); setInputState('li_pass','error'); valid=false;
  }
  if(!valid) return;

  const btn=document.getElementById('li_btn');
  const remember=!!document.getElementById('li_remember')?.checked;
  if(btn){btn.disabled=true; btn.classList.add('loading'); btn.innerHTML='<span class="btn-spin"></span>Verificando credenciais';}

  const resetBtn=()=>{ if(btn){btn.disabled=false; btn.classList.remove('loading'); btn.textContent='Entrar na plataforma';} };
  const fail=(msg,noAccount)=>{
    resetBtn();
    loginNotice(noAccount
      ?`Não encontramos uma conta com este e-mail neste navegador. <button class="auth-link" onclick="registerWith()">Criar conta com este e-mail</button>`
      :esc(msg||'E-mail ou senha não conferem. Confira e tente de novo.'));
    document.getElementById(noAccount?'li_email':'li_pass')?.focus();
  };
  const success=(user)=>{
    if(btn){btn.classList.remove('loading'); btn.classList.add('success'); btn.innerHTML='<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5l3 3 6-6.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Acesso liberado';}
    setTimeout(()=>enterApp(user),motionOK()?520:0);
  };

  if(API.online){
    API.login(email,pass,remember)
      .then(u=>afterServerLogin(u,remember)).then(success)
      .catch(e=>fail(e.status===401?null:e.message));
    return;
  }
  const user=getUsers().find(u=>u.email===email);
  if(!user) return void setTimeout(()=>fail(null,true),300);
  Promise.all([checkUserPassword(user,pass),new Promise(r=>setTimeout(r,400))]).then(([ok])=>{
    if(!ok) return fail();
    saveSession(user,remember); useLocalUser(user.id); success(user);
  }).catch(()=>fail('Não foi possível verificar a senha neste navegador.'));
}

/** Aviso tranquilo acima do botão Entrar (some quando a pessoa volta a digitar). */
function loginNotice(html){
  let el=document.getElementById('li_notice');
  if(!html){ el?.remove(); return; }
  if(!el){
    const btn=document.getElementById('li_btn'); if(!btn) return;
    el=document.createElement('div'); el.id='li_notice'; el.className='auth-notice'; el.setAttribute('role','status');
    btn.parentNode.insertBefore(el,btn);
    ['li_email','li_pass'].forEach(id=>document.getElementById(id)?.addEventListener('input',()=>loginNotice(''),{once:true}));
  }
  el.innerHTML=`<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="6.25" stroke="currentColor" stroke-width="1.3"/><path d="M8 7.2v3.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><circle cx="8" cy="5.1" r=".85" fill="currentColor"/></svg><span>${html}</span>`;
}
function registerWith(){
  const email=(document.getElementById('li_email')?.value||'').trim();
  switchTab('register');
  setTimeout(()=>{ const i=document.getElementById('rg_email'); if(i){ i.value=email; } document.getElementById('rg_name')?.focus(); },30);
}

// ── REGISTER ──
function doRegister(){
  const name=(document.getElementById('rg_name')?.value||'').trim();
  const email=(document.getElementById('rg_email')?.value||'').trim().toLowerCase();
  const pass=document.getElementById('rg_pass')?.value||'';
  const confirm=document.getElementById('rg_confirm')?.value||'';
  let valid=true;

  ['rg_name_err','rg_email_err','rg_pass_err','rg_confirm_err'].forEach(id=>fieldErr(id,''));
  ['rg_name','rg_email','rg_pass','rg_confirm'].forEach(id=>setInputState(id,''));

  if(name.length<2){fieldErr('rg_name_err','Informe seu nome completo'); setInputState('rg_name','error'); valid=false;}
  if(!/\S+@\S+\.\S+/.test(email)){fieldErr('rg_email_err','E-mail inválido'); setInputState('rg_email','error'); valid=false;}
  const pp=passProblem(pass); if(pp){fieldErr('rg_pass_err',pp); setInputState('rg_pass','error'); valid=false;}
  const de=domainProblem(email); if(de){fieldErr('rg_email_err',de); setInputState('rg_email','error'); valid=false;}
  if(pass!==confirm){fieldErr('rg_confirm_err','As senhas não coincidem'); setInputState('rg_confirm','error'); valid=false;}
  if(!valid) return;

  const company=needsCompany()?(document.getElementById('rg_company')?.value||'').trim():undefined;
  if(needsCompany()&&company.length<2) return showToast('Informe o nome da empresa','var(--amber)');

  const btn=document.getElementById('rg_btn');
  const showSuccess=(newUser)=>{
    document.getElementById('authFormArea').innerHTML=`
      <div class="auth-success">
        <div class="auth-success-icon">
          <svg width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M5 12l5 5L19 7" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
        </div>
        <div style="font-size:17px;font-weight:700;color:var(--t1)">Conta criada</div>
        <div style="font-size:13px;color:var(--t3)">Bem-vindo ao Autec, <strong style="color:var(--gold2)">${esc(name.split(' ')[0])}</strong></div>
      </div>`;
    setTimeout(()=>enterApp(newUser), 1200);
  };

  if(API.online){
    if(btn){btn.disabled=true; btn.textContent='Criando conta…';}
    const invited=!!API.invite;
    API.register(name,email,pass,company).then(u=>u&&u.pending?(showPendingApproval(name),null):afterServerLogin(u,true).then(showSuccess)).catch(e=>{
      if(btn){btn.disabled=false; btn.textContent='Criar conta';}
      if(e.status===409){fieldErr('rg_email_err',invited?'Este e-mail já tem conta. Use a aba Entrar para aceitar o convite.':'Este e-mail já está cadastrado'); setInputState('rg_email','error');}
      else if(e.details&&e.details.password){fieldErr('rg_pass_err',e.details.password[0]); setInputState('rg_pass','error');}
      else showToast(e.message,'var(--red)');
    });
    return;
  }

  const users=getUsers();
  if(users.find(u=>u.email===email)){
    fieldErr('rg_email_err','Este e-mail já está cadastrado'); setInputState('rg_email','error'); return;
  }
  if(btn){btn.disabled=true; btn.textContent='Criando conta…';}
  (async()=>{
    const initials=name.split(' ').filter(Boolean).slice(0,2).map(w=>w[0].toUpperCase()).join('');
    const newUser={id:await accountIdFor(email), name, email, role:'Usuário', initials, createdAt:new Date().toISOString()};
    await setUserPassword(newUser,pass);
    users.push(newUser);
    saveUsers(users);
    saveSession(newUser, true);
    useLocalUser(newUser.id);
    showSuccess(newUser);
  })().catch(()=>{ if(btn){btn.disabled=false; btn.textContent='Criar minha conta';} showToast('Não foi possível criar a conta neste navegador','var(--red)'); });
}

// ── LOGIN COM GOOGLE / MICROSOFT ──────────────────────────────
// Usa as janelas oficiais de cada provedor (Google Identity Services e MSAL).
// Modo servidor: o back-end valida o token e cria a sessão.
// Modo local (GitHub Pages): o nome e o e-mail do token criam a conta neste navegador.
const G_LOGO='<svg width="18" height="18" viewBox="0 0 24 24"><path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4"/><path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/><path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" fill="#FBBC05"/><path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/></svg>';
const MS_LOGO='<svg width="18" height="18" viewBox="0 0 21 21"><rect x="1" y="1" width="9" height="9" fill="#F25022"/><rect x="11" y="1" width="9" height="9" fill="#7FBA00"/><rect x="1" y="11" width="9" height="9" fill="#00A4EF"/><rect x="11" y="11" width="9" height="9" fill="#FFB900"/></svg>';

function oauthCfg(){
  const local=window.AUTEC_OAUTH||{};
  const srv=API.online?(API.oauth||{}):{};
  const google=srv.google||local.google||'';
  const ms=(srv.microsoft&&srv.microsoft.clientId)?srv.microsoft:(local.microsoft&&local.microsoft.clientId?local.microsoft:null);
  return {google,microsoft:ms};
}
function loadScriptOnce(src,check){
  if(check()) return Promise.resolve();
  return new Promise((res,rej)=>{
    let el=document.querySelector(`script[src="${src}"]`);
    if(!el){ el=document.createElement('script'); el.src=src; el.async=true; document.head.appendChild(el); }
    el.addEventListener('load',()=>check()?res():rej(new Error('script')));
    el.addEventListener('error',()=>rej(new Error('Não foi possível carregar o login do provedor. Verifique a internet.')));
  });
}
function renderSocial(){
  const area=document.getElementById('socialArea'); if(!area) return;
  const cfg=oauthCfg();
  // sem Client ID configurado o botão não teria como funcionar: esconde a seção inteira
  const divider=area.previousElementSibling&&area.previousElementSibling.classList.contains('auth-divider')?area.previousElementSibling:null;
  if(!cfg.google&&!cfg.microsoft){ area.innerHTML=''; area.style.display='none'; if(divider) divider.style.display='none'; return; }
  area.style.display=''; if(divider) divider.style.display='';
  area.innerHTML=`
    ${cfg.google?`<div class="social-g" id="gBtnHost">
      <button class="auth-social" type="button" onclick="socialNotConfigured('Google')">${G_LOGO}<span>Continuar com o Google</span></button>
    </div>`:''}
    ${cfg.microsoft?`<button class="auth-social ms" type="button" onclick="loginMicrosoft()">${MS_LOGO}<span>Continuar com a Microsoft</span></button>`:''}`;
  if(cfg.google) mountGoogleButton(cfg.google);
}
// Botão oficial do Google (mesmo visual de outros sites)
function mountGoogleButton(clientId){
  loadScriptOnce('https://accounts.google.com/gsi/client',()=>window.google&&google.accounts&&google.accounts.id).then(()=>{
    const host=document.getElementById('gBtnHost'); if(!host) return;
    google.accounts.id.initialize({client_id:clientId,callback:(r)=>finishOAuth('google',r.credential),ux_mode:'popup',auto_select:false,itp_support:true});
    host.innerHTML='';
    google.accounts.id.renderButton(host,{type:'standard',theme:'outline',size:'large',text:'continue_with',shape:'rectangular',logo_alignment:'center',width:Math.min(400,host.clientWidth||400),locale:'pt-BR'});
  }).catch(()=>{ /* mantém o botão próprio, que explica o problema */ });
}
async function loginMicrosoft(){
  const cfg=oauthCfg().microsoft; if(!cfg) return socialNotConfigured('Microsoft');
  const btn=document.querySelector('.auth-social.ms'); if(btn){btn.disabled=true; btn.querySelector('span').textContent='Abrindo a Microsoft…';}
  const reset=()=>{ if(btn){btn.disabled=false; btn.querySelector('span').textContent='Continuar com a Microsoft';} };
  try{
    await loadScriptOnce('https://cdn.jsdelivr.net/npm/@azure/msal-browser@2.38.4/lib/msal-browser.min.js',()=>window.msal&&msal.PublicClientApplication);
    const app=new msal.PublicClientApplication({
      auth:{clientId:cfg.clientId,authority:'https://login.microsoftonline.com/'+(cfg.tenant||'common'),redirectUri:location.origin+location.pathname},
      cache:{cacheLocation:'sessionStorage'}
    });
    const r=await app.loginPopup({scopes:['openid','profile','email'],prompt:'select_account'});
    reset();
    await finishOAuth('microsoft',r.idToken);
  }catch(e){
    reset();
    if(e&&/user_cancelled|popup_window_error|cancel/i.test(String(e.errorCode||e.message))) return;
    showToast('Não foi possível entrar com a Microsoft: '+(e.errorMessage||e.message||'erro'),'var(--red)');
  }
}
function jwtClaims(t){
  try{ const b=t.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'); return JSON.parse(decodeURIComponent(escape(atob(b+'==='.slice((b.length+3)%4))))); }
  catch(e){ return {}; }
}
async function finishOAuth(provider,idToken){
  const label=provider==='google'?'Google':'Microsoft';
  try{
    let user;
    if(API.online){
      const u=await API.oauthLogin(provider,idToken);
      if(u&&u.pending){ showPendingApproval(u.user&&u.user.name); return; }
      user=await afterServerLogin(u,true);
    } else {
      const c=jwtClaims(idToken);
      const email=String(c.email||c.preferred_username||'').toLowerCase();
      if(!email) throw new Error('A conta não informou um e-mail.');
      const name=c.name||email;
      const users=getUsers();
      user=users.find(u=>u.email===email);
      if(!user){
        const initials=name.split(' ').filter(Boolean).slice(0,2).map(w=>w[0].toUpperCase()).join('');
        user={id:await accountIdFor(email),name,email,role:'Usuário',initials,provider:label,hash:null,createdAt:new Date().toISOString()};
        users.push(user); saveUsers(users);
      }
      saveSession(user,true);
      useLocalUser(user.id);
    }
    const btn=document.getElementById('li_btn');
    if(btn){btn.classList.add('success'); btn.innerHTML='<svg width="16" height="16" viewBox="0 0 16 16" fill="none"><path d="M3.5 8.5l3 3 6-6.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>Acesso liberado';}
    setTimeout(()=>enterApp(user),motionOK()?420:0);
  }catch(e){
    showToast(`Não foi possível entrar com ${label}: ${e.message}`,'var(--red)');
  }
}
function socialNotConfigured(label){
  makeModal(`<div class="modal" style="max-width:440px">
    <div class="modal-title">Entrar com ${label}</div>
    <div class="modal-sub">O login com ${label} ainda não foi ativado neste ambiente. O administrador precisa cadastrar o Autec no ${label==='Google'?'Google Cloud':'Microsoft Entra'} e informar o <b>Client ID</b> nas configurações.<br><br>Passo a passo: <code>docs/LOGIN_SOCIAL.md</code>.</div>
    <div class="modal-actions"><button class="btn-save" onclick="closeModal()">Entendi</button></div>
  </div>`);
}

// ── TERMOS / PRIVACIDADE ──
function showLegal(kind){
  // Texto-base: deve ser revisado pelo jurídico / encarregado de dados (DPO) antes do uso oficial.
  const termos=`<h4>1. Objeto</h4>O Autec é uma plataforma interna de organização e gestão de contratos. Ao criar uma conta, você concorda com estes termos.
    <h4>2. Conta e acesso</h4>A conta é pessoal e intransferível e deve usar o e-mail corporativo. Você é responsável por manter a senha em sigilo. Novas contas são liberadas por um administrador.
    <h4>3. Sigilo dos contratos</h4>Os contratos que você envia são privados. Só têm acesso as pessoas com quem você compartilhar um espaço, no nível escolhido (leitor ou editor). Compartilhe somente com quem precisa do acesso para o trabalho.
    <h4>4. Uso adequado</h4>É proibido enviar documentos sem relação com a atividade da empresa ou sobre os quais você não tenha direito de uso.
    <h4>5. Leitura por IA</h4>Os dados extraídos automaticamente devem ser conferidos antes de qualquer decisão.
    <h4>6. Registro de atividades</h4>Acessos, envios, compartilhamentos e downloads ficam registrados para fins de segurança e auditoria.
    <h4>7. Alterações</h4>Estes termos podem ser atualizados; quando isso acontecer, você será convidado a aceitar a nova versão.`;
  const priv=API.online?`<h4>1. Dados tratados</h4>Nome, e-mail corporativo, registros de acesso (data, hora, IP e ação) e os contratos e seus dados (partes, CNPJ/CPF, valores, datas), que podem conter dados pessoais de terceiros.
    <h4>2. Finalidade e base legal</h4>Gestão contratual da empresa e segurança da informação (LGPD, art. 7º, incisos II, V e IX). Os dados não são usados para outra finalidade.
    <h4>3. Quem acessa</h4>Somente você e as pessoas com quem você compartilhar um espaço. Administradores gerenciam contas, mas não acessam o conteúdo dos contratos; quando uma conta é desativada, os arquivos dela podem ser transferidos para outra pessoa, com registro em auditoria.${API.cloud?' O responsável técnico pelo projeto no Supabase pode, em tese, acessar o banco de dados.':''}
    <h4>4. Segurança</h4>Conexão criptografada (HTTPS). ${API.cloud?'Contratos e arquivos ficam no Supabase, que criptografa os discos (AES-256); o banco só entrega a cada pessoa o que ela pode ver.':'Contratos, nomes de espaços, pastas e arquivos são guardados criptografados (AES-256).'} Senhas são armazenadas com hash (bcrypt). Sessões expiram e podem ser encerradas em todos os aparelhos.
    <h4>5. Leitura por IA</h4>Quando a leitura automática está ativa, o arquivo do contrato é enviado à Anthropic (fornecedora do Claude), apenas para extrair os dados, conforme o contrato de serviço entre a empresa e o fornecedor.
    <h4>6. Retenção</h4>Os contratos ficam guardados enquanto forem necessários à empresa ou exigidos por lei. Os registros de acesso são mantidos pelo prazo definido pela empresa (padrão: 5 anos).
    <h4>7. Seus direitos</h4>Você pode baixar seus dados em <b>Minha conta › Baixar meus dados</b> e pedir correção ou exclusão ao encarregado de dados (DPO) da empresa.
    <h4>8. Contato</h4>Dúvidas sobre privacidade: encarregado de dados da empresa.`
  :`<h4>1. Dados coletados</h4>Nome, e-mail e os documentos e metadados de contratos que você cadastrar.
    <h4>2. Finalidade</h4>Os dados são usados exclusivamente para operar a plataforma, conforme a LGPD (Lei nº 13.709/2018).
    <h4>3. Armazenamento</h4>Nesta versão de demonstração, os dados ficam guardados somente neste navegador. Não use contratos reais.
    <h4>4. Seus direitos</h4>Você pode solicitar acesso, correção ou exclusão dos seus dados a qualquer momento.
    <h4>5. Contato</h4>Dúvidas sobre privacidade podem ser enviadas ao encarregado de dados da empresa.`;
  makeModal(`<div class="modal" style="max-width:480px;width:90%">
    <div class="modal-title">${kind==='termos'?'Termos de Uso':'Política de Privacidade'}</div>
    <div class="legal-body">${kind==='termos'?termos:priv}</div>
    <div class="modal-actions"><button class="btn-save" style="flex:1;padding:9px" onclick="closeModal()">Entendi</button></div>
  </div>`);
}

// ── FORGOT PASSWORD (redefinição local) ──
function showForgot(){
  if(API.online){
    makeModal(`<div class="modal" style="max-width:420px">
      <div class="modal-title">Recuperar senha</div>
      <div class="modal-sub">Por segurança, a redefinição é feita por um administrador do Autec. Peça a ele para gerar uma nova senha para o seu e-mail.</div>
      <div class="modal-actions"><button class="btn-save" onclick="closeModal()">Entendi</button></div>
    </div>`);
    return;
  }
  const el=document.getElementById('authFormArea');
  document.getElementById('authCard')?.classList.add('plain');
  el.innerHTML=`
    <div style="margin-bottom:20px">
      <button class="auth-link" style="display:flex;align-items:center;gap:5px;font-size:12px" onclick="switchTab('login')">
        <svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M8 2L4 6l4 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
        Voltar ao login
      </button>
    </div>
    <div style="font-size:19px;font-weight:700;color:var(--t1);margin-bottom:4px">Recuperar senha</div>
    <div style="font-size:12.5px;color:var(--t3);margin-bottom:20px">Informe o e-mail da conta criada neste navegador.</div>
    <div class="auth-field">
      <div class="auth-label">E-mail cadastrado</div>
      <div class="auth-input-wrap">
        <svg class="auth-input-icon" width="14" height="14" viewBox="0 0 16 16" fill="none"><rect x="2" y="4" width="12" height="9" rx="1.5" stroke="currentColor" stroke-width="1.3"/><path d="M2 6l6 4 6-4" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
        <input class="auth-input has-icon" id="fp_email" type="email" placeholder="seu@email.com" onkeydown="if(event.key==='Enter')doForgot()">
      </div>
      <div class="auth-error-msg" id="fp_err" style="display:none"></div>
    </div>
    <button class="auth-btn" onclick="doForgot()">Continuar</button>
  `;
  setTimeout(()=>document.getElementById('fp_email')?.focus(),50);
}

// Modo local não tem e-mail nem servidor para confirmar quem é o dono da conta.
// Por isso, redefinir a senha APAGA os contratos dessa conta neste navegador:
// quem esqueceu a senha recupera o acesso, mas ninguém consegue ver os dados de outra pessoa.
let fpEmail='';
function doForgot(){
  const email=(document.getElementById('fp_email')?.value||'').trim().toLowerCase();
  fieldErr('fp_err',''); setInputState('fp_email','');
  if(!email||!/\S+@\S+\.\S+/.test(email)){fieldErr('fp_err','E-mail inválido'); setInputState('fp_email','error'); return;}
  const user=getUsers().find(u=>u.email===email);
  if(!user){fieldErr('fp_err','Nenhuma conta encontrada com este e-mail neste navegador'); setInputState('fp_email','error'); return;}
  fpEmail=email;
  if(!user.hash){ // conta criada pelo Google/Microsoft: não tem senha para redefinir
    fieldErr('fp_err',`Esta conta entra com ${esc(user.provider||'Google ou Microsoft')}. Use o botão do provedor.`); return;
  }
  document.getElementById('authFormArea').innerHTML=`
    <div style="font-size:19px;font-weight:700;color:var(--t1);margin-bottom:4px">Nova senha</div>
    <div style="font-size:12.5px;color:var(--t3);margin-bottom:14px">Defina uma nova senha para <strong style="color:var(--t2)">${esc(email)}</strong>.</div>
    <div style="font-size:12px;line-height:1.55;color:var(--t2);background:rgba(217,119,6,.08);border:1px solid rgba(217,119,6,.35);border-radius:8px;padding:10px 12px;margin-bottom:16px">
      <strong style="color:var(--amber)">Atenção:</strong> nesta versão de demonstração não há como confirmar sua identidade.
      Por segurança, <strong>os contratos e arquivos desta conta neste navegador serão apagados</strong>.
      Se você lembrar a senha, cancele e entre normalmente.
    </div>
    <div class="auth-field">
      <div class="auth-label">Nova senha</div>
      <div class="auth-input-wrap">
        <input class="auth-input has-eye" id="fp_pass" type="password" placeholder="Mín. 8 caracteres">
        <span class="auth-eye" onclick="toggleEye('fp_pass','fp_eye')" id="fp_eye">${eyeIcon(false)}</span>
      </div>
      <div class="auth-error-msg" id="fp_pass_err" style="display:none"></div>
    </div>
    <div class="auth-field">
      <div class="auth-label">Confirmar nova senha</div>
      <div class="auth-input-wrap">
        <input class="auth-input" id="fp_confirm" type="password" placeholder="Repita a senha" onkeydown="if(event.key==='Enter')doResetPass()">
      </div>
      <div class="auth-error-msg" id="fp_confirm_err" style="display:none"></div>
    </div>
    <label class="auth-check-label" style="margin-bottom:16px">
      <input type="checkbox" class="auth-check" id="fp_ack"> Entendo que os dados desta conta serão apagados
    </label>
    <div class="auth-error-msg" id="fp_ack_err" style="display:none;margin:-10px 0 12px"></div>
    <button class="auth-btn" id="fp_btn" onclick="doResetPass()">Redefinir senha e apagar dados</button>
    <div class="auth-footer"><button class="auth-link" onclick="switchTab('login')">Cancelar</button></div>`;
  setTimeout(()=>document.getElementById('fp_pass')?.focus(),50);
}

async function doResetPass(){
  const email=fpEmail;
  const pass=document.getElementById('fp_pass')?.value||'';
  const confirm=document.getElementById('fp_confirm')?.value||'';
  fieldErr('fp_pass_err',''); fieldErr('fp_confirm_err',''); fieldErr('fp_ack_err','');
  if(pass.length<8){fieldErr('fp_pass_err','Mínimo de 8 caracteres'); return;}
  if(pass!==confirm){fieldErr('fp_confirm_err','As senhas não coincidem'); return;}
  if(!document.getElementById('fp_ack')?.checked){fieldErr('fp_ack_err','Confirme que entende que os dados serão apagados'); return;}
  const users=getUsers(); const u=users.find(x=>x.email===email);
  if(!u){switchTab('login'); return;}
  const btn=document.getElementById('fp_btn'); if(btn){btn.disabled=true; btn.textContent='Redefinindo…';}
  wipeLocalUserData(u.id);
  await setUserPassword(u,pass); saveUsers(users);
  fpEmail='';
  switchTab('login');
  setTimeout(()=>{const i=document.getElementById('li_email'); if(i) i.value=email; document.getElementById('li_pass')?.focus();},60);
  showToast('Senha redefinida e dados da conta apagados. Entre com a nova senha.','var(--green)');
}

// ── ENTER APP ──
function enterApp(user){
  const nameEl=document.querySelector('.sb-user-name');
  const roleEl=document.querySelector('.sb-user-role');
  const avatarEl=document.querySelector('.sb-avatar');
  if(nameEl) nameEl.textContent=user.name;
  if(roleEl) roleEl.textContent=user.role||'Usuário';
  if(avatarEl) avatarEl.textContent=user.initials||user.name.slice(0,2).toUpperCase();

  refreshAll();
  const screen=document.getElementById('authScreen');
  const app=document.getElementById('appRoot');
  if(motionOK()){ playWelcome(user); return; }
  const ms=0;
  screen.classList.remove('auth-enter');
  screen.classList.add('auth-leave');
  setTimeout(()=>{
    screen.style.display='none'; screen.classList.remove('auth-leave');
    app.style.opacity=''; app.style.transition='';
    app.style.display='flex';
    if(motionOK()){ app.classList.remove('app-enter'); void app.offsetWidth; app.classList.add('app-enter'); setTimeout(()=>app.classList.remove('app-enter'),900); }
  },ms);
}

// Boas-vindas: o painel azul se expande, mostra o carregamento real da carteira e abre o sistema
function playWelcome(user){
  const screen=document.getElementById('authScreen');
  const app=document.getElementById('appRoot');
  const aside=document.querySelector('.auth-aside');
  const from=aside&&getComputedStyle(aside).display!=='none'?aside.getBoundingClientRect().width+'px':'0px';
  let rows=[]; try{rows=portfolio();}catch(e){}
  const n=rows.length, venc=rows.filter(r=>r.s==='overdue').length, soon=rows.filter(r=>r.s==='expiring').length;
  const pend=allFilesList().filter(f=>f.hasBlob&&f.processing==='pending').length;
  const first=(user.name||'').split(' ')[0];
  const steps=[
    ['Carregando carteira',`${n} contrato${n!==1?'s':''}`],
    ['Verificando vencimentos',venc||soon?[venc?`${venc} vencido${venc>1?'s':''}`:'',soon?`${soon} vencendo`:''].filter(Boolean).join(' · '):'Tudo em dia'],
    ['Abrindo o painel',pend?`${pend} para leitura da IA`:'Pronto']
  ];
  const ov=document.createElement('div');
  ov.className='welcome'; ov.style.width=from;
  ov.innerHTML=`<div class="boot-lines" aria-hidden="true"></div>
    <div class="wl-inner">
      <div class="wl-mark">${document.querySelector('.auth-aside .brand-mark')?.outerHTML||''}</div>
      <h1 class="wl-hello">Olá, ${esc(first)}</h1>
      <p class="wl-sub">Carregando seus contratos</p>
      <ul class="wl-steps">${steps.map(([t,r])=>`<li><span class="wl-ico"><span class="wl-spin"></span><svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></span><span class="wl-t">${t}</span><b class="wl-r">${esc(r)}</b></li>`).join('')}</ul>
    </div>`;
  document.body.appendChild(ov);
  void ov.offsetWidth;
  ov.style.width='100vw';
  ov.classList.add('open');
  const lis=[...ov.querySelectorAll('.wl-steps li')];
  const t0=620, step=420;
  lis.forEach((li,i)=>{
    setTimeout(()=>li.classList.add('on'),t0+i*step);
    setTimeout(()=>li.classList.add('done'),t0+i*step+300);
  });
  const end=t0+lis.length*step+380;
  setTimeout(()=>{
    screen.style.display='none'; screen.classList.remove('auth-enter','auth-leave');
    app.style.opacity=''; app.style.transition=''; app.style.display='flex';
    ov.classList.add('out');
    app.classList.remove('app-enter'); void app.offsetWidth; app.classList.add('app-enter');
    setTimeout(()=>{ov.remove(); app.classList.remove('app-enter');},900);
  },end);
  ov.addEventListener('click',()=>{ /* clique pula a animação */ lis.forEach(li=>li.classList.add('on','done')); });
}

// ── LOGOUT ──
function logout(){
  if(API.online){ API.logout(); clearData(); } else useLocalUser(null);
  clearSession(); closeModal(); closeDrawer(); clearSearch(); if(S.view==='search') S.view='planilhas';
  const app=document.getElementById('appRoot');
  app.style.transition='opacity .25s'; app.style.opacity='0';
  setTimeout(()=>{
    app.style.display='none';
    const screen=document.getElementById('authScreen');
    screen.style.display='flex'; screen.style.opacity='0'; screen.style.transform='scale(.98)';
    screen.style.transition='opacity .3s,transform .3s';
    authTab='login';
    document.getElementById('tabLogin').classList.add('active');
    document.getElementById('tabRegister').classList.remove('active');
    renderAuthForm();
    screen.style.opacity=''; screen.style.transform=''; screen.style.transition='';
    playAuthEnter();
  },250);
}

// ── INIT AUTH ──
function motionOK(){return !(window.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches);}
function playAuthEnter(){
  const screen=document.getElementById('authScreen');
  if(!motionOK()){ document.getElementById('li_email')?.focus(); return; }
  screen.classList.remove('auth-enter'); void screen.offsetWidth; screen.classList.add('auth-enter');
  setTimeout(()=>document.getElementById('li_email')?.focus({preventScroll:true}),750);
}
// Abertura: a marca se desenha e o painel azul "encolhe" até virar o painel lateral do login
function hideSplash(then,toLogin){
  const sp=document.getElementById('bootSplash');
  if(!sp){then&&then();return;}
  if(!motionOK()){sp.remove(); then&&then(); return;}
  const seen=SS.getItem('autec_boot');
  SS.setItem('autec_boot','1');
  if(seen) sp.classList.add('quick');
  const hold=seen?1350:2950;
  setTimeout(()=>{
    const aside=document.querySelector('.auth-aside');
    const w=toLogin&&aside&&getComputedStyle(aside).display!=='none'?aside.getBoundingClientRect().width:0;
    sp.classList.add('closing');
    if(w){
      sp.style.width=w+'px';            // vira o painel lateral
      setTimeout(()=>{ then&&then(); sp.classList.add('out'); setTimeout(()=>sp.remove(),550); },800);
    } else {
      sp.classList.add('out'); then&&then(); setTimeout(()=>sp.remove(),600);
    }
  },hold);
}
function initAuth(){
  const y=document.getElementById('authYear'); if(y) y.textContent=new Date().getFullYear();
  document.documentElement.classList.toggle('no-signup',API.online&&!API.signup&&!API.invite);
  if(API.invite) switchTab('register'); else renderAuthForm();
  if(API.inviteExpired) setTimeout(()=>showToast('Este convite venceu ou já foi usado. Peça um novo ao administrador.','var(--amber)'),3200);
  if(API.online){
    // modo servidor: a sessão fica num cookie httpOnly; pergunta ao servidor se ela ainda vale
    API.me().then(async u=>{ await afterServerLogin(u,true); showSessionApp(getSession()); if(API.invite) setTimeout(()=>showToast('Você abriu um convite. Para aceitar, saia desta conta e entre com o e-mail convidado.','var(--amber)'),3500); })
      .catch(e=>{ API.authed=false; if(API.unreachable||e.status===0) setTimeout(()=>showToast('Sem conexão com a nuvem. Verifique a internet e recarregue a página.','var(--amber)'),1500); clearSession(); hideSplash(playAuthEnter,true); });
    return;
  }
  const session=getSession();
  if(session&&getUsers().some(u=>u.id===session.id)){ useLocalUser(session.id); showSessionApp(session); }
  else { clearSession(); hideSplash(playAuthEnter,true); }
}
function showSessionApp(session){
  {
    // auto-login: skip animation
    document.getElementById('authScreen').style.display='none';
    document.getElementById('appRoot').style.display='flex';
    const nameEl=document.querySelector('.sb-user-name');
    const roleEl=document.querySelector('.sb-user-role');
    const avatarEl=document.querySelector('.sb-avatar');
    if(nameEl) nameEl.textContent=session.name;
    if(roleEl) roleEl.textContent=session.role||'Usuário';
    if(avatarEl) avatarEl.textContent=session.initials||session.name.slice(0,2).toUpperCase();
    const app=document.getElementById('appRoot');
    hideSplash(()=>{ if(motionOK()){ app.classList.add('app-enter'); setTimeout(()=>app.classList.remove('app-enter'),900);} });
  }
}
