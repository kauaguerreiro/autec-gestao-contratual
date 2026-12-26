/**
 * Autec no Supabase: contas, contratos e PDFs na nuvem, sem servidor próprio.
 *
 * Só entra em ação quando AUTEC_SUPABASE (config.js) tem o endereço e a chave pública.
 * Usa os mesmos métodos do cliente do servidor (api.js), então as telas não mudam.
 * Quem decide o que cada pessoa pode ver é o banco (supabase/migrations), nunca este arquivo:
 * a chave usada aqui é pública e, sozinha, não dá acesso a nada.
 */
(function () {
  const cfg = window.AUTEC_SUPABASE || {};
  const url = String(cfg.url || '').replace(/\/+$/, ''), key = String(cfg.key || '');
  if (!url || !key) return;
  const BUCKET = 'autec-docs', SESSION = 'autec_sb_session', INVITE = 'autec_convite', MAX_FILE = 50 * 1024 * 1024;
  const MIME = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

  class SupabaseApi extends window.AutecApi {
    constructor() {
      super();
      this.cloud = true;       // sem servidor próprio: sem avisos por e-mail; a IA usa a chave deste navegador
      this.unreachable = false;
      this.tok = this._read();
      this._refreshing = null;
    }

    // ── sessão ──
    _read() { try { return JSON.parse(LS.getItem(SESSION) || SS.getItem(SESSION) || 'null'); } catch (e) { return null; } }
    _keep(s, remember) {
      const lasting = remember === undefined ? !SS.getItem(SESSION) : remember;
      this.tok = { access: s.access_token, refresh: s.refresh_token, exp: Date.now() + (s.expires_in || 3600) * 1000 };
      this._drop();
      (lasting ? LS : SS).setItem(SESSION, JSON.stringify(this.tok));
    }
    _drop() { LS.removeItem(SESSION); SS.removeItem(SESSION); }

    async _fetch(path, opts = {}) {
      try { return await fetch(url + path, { cache: 'no-store', ...opts, headers: { apikey: key, ...(opts.headers || {}) } }); }
      catch (e) { throw new ApiError(0, 'Sem conexão com o Supabase'); }
    }
    async _authCall(path, body, { method = 'POST', bearer } = {}) {
      const r = await this._fetch('/auth/v1/' + path, {
        method, body: body ? JSON.stringify(body) : undefined,
        headers: { 'content-type': 'application/json', ...(bearer ? { authorization: 'Bearer ' + bearer } : {}) },
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) return j;
      const code = j.error_code || j.error || '';
      if (code === 'invalid_credentials' || code === 'invalid_grant') throw new ApiError(401, 'E-mail ou senha não conferem.');
      if (code === 'user_already_exists' || code === 'email_exists') throw new ApiError(409, 'Este e-mail já está cadastrado');
      if (code === 'weak_password') throw new ApiError(400, 'Senha fraca. Escolha outra.', { password: ['Senha fraca. Escolha outra.'] });
      if (code === 'same_password') throw new ApiError(400, 'A nova senha precisa ser diferente da atual');
      if (code === 'signup_disabled') throw new ApiError(403, 'Cadastro desativado. Peça acesso ao administrador.');
      if (code === 'email_not_confirmed') throw new ApiError(403, 'Confirme seu e-mail antes de entrar.');
      if (r.status === 429) throw new ApiError(429, 'Muitas tentativas. Aguarde alguns minutos.');
      throw new ApiError(r.status, 'O Supabase recusou o pedido (' + (code || r.status) + ')');
    }
    /** Token válido; renova sozinho quando está para vencer. */
    async _token() {
      if (!this.tok) return null;
      if (this.tok.exp - Date.now() > 60000) return this.tok.access;
      // outra aba pode já ter renovado
      const saved = this._read();
      if (saved && saved.exp > this.tok.exp) { this.tok = saved; if (saved.exp - Date.now() > 60000) return saved.access; }
      if (!this._refreshing) {
        this._refreshing = this._authCall('token?grant_type=refresh_token', { refresh_token: this.tok.refresh })
          .then((s) => { this._keep(s); })
          .catch((e) => { if (e.status && e.status !== 429 && e.status < 500) { this.tok = null; this._drop(); throw new ApiError(401, 'Sua sessão expirou. Entre novamente.'); } throw e; })
          .finally(() => { this._refreshing = null; });
      }
      await this._refreshing;
      return this.tok.access;
    }

    /** Chama uma operação do banco. */
    async op(name, args = {}, { quiet = false } = {}) {
      let t;
      try { t = await this._token(); } catch (e) { if (e.status === 401 && !quiet) this.onUnauthorized(); throw e; }
      const r = await this._fetch('/rest/v1/rpc/autec_api', {
        method: 'POST', body: JSON.stringify({ op: name, args }),
        headers: { 'content-type': 'application/json', ...(t ? { authorization: 'Bearer ' + t } : {}) },
      });
      const j = await r.json().catch(() => null);
      if (r.ok) return j;
      if (r.status === 401 && !quiet) this.onUnauthorized();
      const known = j && /^PT\d{3}$/.test(j.code || '');
      throw new ApiError(r.status, known ? j.message : r.status === 401 ? 'Sua sessão expirou. Entre novamente.' : 'O banco recusou o pedido (' + ((j && j.code) || r.status) + ')');
    }

    async detect() {
      // com o Supabase configurado, nunca cai no modo local: senão os contratos "sumiriam" numa falha de internet
      this.online = true; this.ai = false; this.oauth = {};
      document.documentElement.classList.add('api-mode');
      try {
        const c = await this.op('config', {}, { quiet: true });
        this.signup = c.signup !== false; this.domains = []; this.approval = false;
        await this._readInvite();
      } catch (e) { this.unreachable = true; }
      return true;
    }

    /** Link de convite (#convite=…): sai da barra de endereço e fica só nesta aba até a pessoa entrar. */
    async _readInvite() {
      const m = location.hash.match(/^#convite=([a-z0-9]{40,100})$/);
      if (m) { SS.setItem(INVITE, m[1]); history.replaceState(null, '', location.pathname + location.search); }
      const token = SS.getItem(INVITE);
      this.invite = null;
      if (!token) return;
      const i = await this.op('invite.info', { token }, { quiet: true });
      if (i.company) this.invite = { ...i, token };
      else { SS.removeItem(INVITE); this.inviteExpired = true; }
    }
    dropInvite() { SS.removeItem(INVITE); this.invite = null; }

    // ── autenticação ──
    async _enter(args) {
      let r;
      try { r = await this.op('enter', args, { quiet: true }); }
      catch (e) { if (e.status >= 400 && e.status < 500) this._signOut(); throw e; }
      if (r.pending) this._signOut();
      return this._auth(r);
    }
    _signOut() {
      const t = this.tok && this.tok.access;
      this.tok = null; this._drop(); this.authed = false;
      return t ? this._fetch('/auth/v1/logout?scope=local', { method: 'POST', headers: { authorization: 'Bearer ' + t } }).catch(() => {}) : Promise.resolve();
    }
    async login(email, password, remember = true) {
      this._keep(await this._authCall('token?grant_type=password', { email, password }), remember);
      return this._join({ login: true });
    }
    /** Entra e, se a pessoa veio por um convite, usa o convite. */
    async _join(args) {
      const u = await this._enter({ ...args, ...(this.invite ? { invite: this.invite.token } : {}) });
      this.dropInvite();
      return u;
    }
    async register(name, email, password, company) {
      const s = await this._authCall('signup', { email, password, data: { name } });
      if (!s.access_token) throw new ApiError(403, 'Conta criada. Confirme pelo link enviado ao seu e-mail e depois entre.');
      this._keep(s, true);
      return this._join({ login: true, terms: true, company });
    }
    async oauthLogin() { throw new ApiError(400, 'Entre com e-mail e senha'); }
    async me() {
      if (!this.tok) throw new ApiError(401, 'Entre novamente');
      return this._enter({});
    }
    _endSession() { return this._signOut(); }
    async logoutAll() { await this.flush(); await this.op('logout.all'); }
    acceptTerms() { return this.op('terms'); }
    async changePassword(current, next) {
      const email = getSession()?.email;
      let s;
      try { s = await this._authCall('token?grant_type=password', { email, password: current }); }
      catch (e) { throw e.status === 401 ? new ApiError(400, 'Senha atual incorreta') : e; }
      const before = this.tok && this.tok.access;
      this._keep(s);
      if (before) this._fetch('/auth/v1/logout?scope=local', { method: 'POST', headers: { authorization: 'Bearer ' + before } }).catch(() => {});
      await this._authCall('user', { password: next, current_password: current }, { method: 'PUT', bearer: s.access_token });
      await this._authCall('logout?scope=others', null, { bearer: s.access_token }).catch(() => {});
      await this.op('password.changed').catch(() => {});
    }

    // ── espaços ──
    async loadSpaces() {
      const r = await this.op('spaces');
      this.revs = {}; (r.spaces || []).forEach((s) => { this.revs[s.id] = s.rev; });
      if (r.trash && r.trash.length) this._purge(r.trash);
      return r;
    }
    async _saveSpace(id, data) {
      const r = await this.op('space.save', { id, rev: this.revs[id] ?? 0, data });
      if (r.removed.length) this._purge(r.removed);
      return r;
    }
    shareFolder(from, folderId) {
      const src = splitSpaces().find((s) => s.id === from);
      const p = src && detachSharedFolder(JSON.parse(JSON.stringify(src.data)), folderId);
      if (!p) return Promise.reject(new ApiError(404, 'Pasta não encontrada'));
      return this.op('space.share', { from, rev: this.revs[from] ?? 0, name: p.name, rest: p.rest, part: p.part });
    }
    renameSpace(id, name) { return this.op('space.rename', { id, name }); }
    async deleteSpace(id) { const r = await this.op('space.delete', { id }); this._purge(r.removed); }
    async members(id) { return (await this.op('members', { id })).members; }
    async addMember(id, email, role) { return (await this.op('member.add', { id, email, role })).members; }
    async setMemberRole(id, userId, role) { return (await this.op('member.role', { id, userId, role })).members; }
    removeMember(id, userId) { return this.op('member.remove', { id, userId }); }
    async directory(q) { return (await this.op('directory', { q })).users; }

    // ── arquivos (bucket privado) ──
    async putFile(spaceId, id, blob) {
      if (blob.size > MAX_FILE) throw new ApiError(413, 'Arquivo maior que 50 MB');
      const type = await sniff(blob);
      if (!type) throw new ApiError(400, 'Formato não suportado. Envie PDF, DOC ou DOCX.');
      await this.op('file.claim', { id: spaceId, doc: id });
      const r = await this._fetch('/storage/v1/object/' + BUCKET + '/' + encodeURIComponent(id), {
        method: 'POST', body: new Blob([blob], { type }),
        headers: { authorization: 'Bearer ' + (await this._token()), 'content-type': type, 'x-upsert': 'true' },
      });
      if (!r.ok) throw new ApiError(r.status, 'Não foi possível guardar o arquivo no Supabase');
    }
    async getFile(id) {
      try {
        // cacheNonce: sem ele, a rede do Supabase pode devolver por um tempo a cópia de um arquivo já apagado
        const r = await this._fetch('/storage/v1/object/authenticated/' + BUCKET + '/' + encodeURIComponent(id) + '?cacheNonce=' + Date.now(), { headers: { authorization: 'Bearer ' + (await this._token()) } });
        if (!r.ok) return undefined;
        this.op('file.view', { doc: id }).catch(() => {});
        return await r.blob();
      } catch (e) { return undefined; }
    }
    /** Apaga do Storage os arquivos que já saíram dos contratos. Se falhar, tenta de novo na próxima entrada. */
    async _purge(docs) {
      try {
        for (let i = 0; i < docs.length; i += 500) {
          const part = docs.slice(i, i + 500);
          const r = await this._fetch('/storage/v1/object/' + BUCKET, {
            method: 'DELETE', body: JSON.stringify({ prefixes: part }),
            headers: { authorization: 'Bearer ' + (await this._token()), 'content-type': 'application/json' },
          });
          if (r.ok) await this.op('file.purged', { docs: part });
        }
      } catch (e) {}
    }

    // texto dos PDFs para a busca: lido uma vez e guardado no banco, para não baixar todos os arquivos a cada acesso
    async texts(docs) {
      const out = {};
      for (let i = 0; i < docs.length; i += 40) Object.assign(out, (await this.op('text.get', { docs: docs.slice(i, i + 40) })).texts);
      return out;
    }
    putText(doc, sig, text) { return this.op('text.put', { doc, sig, text: text.split(String.fromCharCode(0)).join('') }); }

    // ── avisos por e-mail (enviados pela automação do n8n) ──
    notifications() { return this.op('notices.get'); }
    saveNotifications(patch) { return this.op('notices.save', patch); }
    async noticeToken() { return (await this.op('notices.token')).token; }
    noticeOff() { return this.op('notices.off'); }

    // ── administração ──
    usage() { return this.op('usage'); }
    async users() { return (await this.op('users')).users; }
    updateUser(id, data) { return this.op('user.update', { id, ...data }); }
    company() { return this.op('company.get'); }
    renameCompany(name) { return this.op('company.rename', { name }); }
    async createInvite(email, role) {
      const r = await this.op('invite.create', { email, role });
      return { ...r, link: location.origin + location.pathname + '#convite=' + r.token };
    }
    deleteInvite(id) { return this.op('invite.delete', { id }); }
    resetPassword(id, password) { return this.op('user.password', { id, password }); }
    transferUser(id, to) { return this.op('user.transfer', { id, to }); }
    async audit(limit = 80) { return (await this.op('audit', { limit })).entries; }
    async exportMyData() { return new Blob([JSON.stringify(await this.op('export'), null, 2)], { type: 'application/json' }); }

    // rotas que só existem no servidor próprio
    request() { return Promise.reject(new ApiError(501, 'Este recurso precisa do servidor do Autec')); }
  }

  /** Tipo pelo conteúdo real do arquivo, não pela extensão. */
  async function sniff(blob) {
    const h = new Uint8Array(await blob.slice(0, 8).arrayBuffer()), at = (...b) => b.every((x, i) => h[i] === x);
    if (at(0x25, 0x50, 0x44, 0x46, 0x2d)) return MIME.pdf;
    if (at(0x50, 0x4b, 0x03, 0x04)) return new TextDecoder('latin1').decode(await blob.arrayBuffer()).includes('word/') ? MIME.docx : null;
    if (at(0xd0, 0xcf, 0x11, 0xe0)) return MIME.doc;
    return null;
  }

  /** Separa uma pasta (com tudo dentro) do resto do espaço. */
  function detachSharedFolder(src, folderId) {
    let node = null;
    const cut = (list) => { const i = list.findIndex((n) => n.id === folderId); if (i > -1) { node = list.splice(i, 1)[0]; return true; } return list.some((n) => cut(n.children || [])); };
    if (!cut(src.folders)) return null;
    const ids = []; (function walk(n) { ids.push(n.id); (n.children || []).forEach(walk); })(node);
    const part = { folders: node.children || [], files: { root: [] }, alerts: {}, sheets: {}, vendors: {} };
    ids.forEach((id) => ['files', 'alerts', 'sheets', 'vendors'].forEach((k) => {
      if (src[k] && src[k][id] !== undefined) { part[k][id === node.id ? 'root' : id] = src[k][id]; delete src[k][id]; }
    }));
    return { name: node.name, rest: src, part };
  }

  window.API = new SupabaseApi();
  // convite aberto com o Autec já na tela: o navegador só troca o final do endereço, então recarrega
  addEventListener('hashchange', () => { if (location.hash.startsWith('#convite=')) location.reload(); });
})();
