/**
 * Cliente da API do Autec.
 *
 * Detecta se o back-end está disponível. Se estiver ("modo servidor"):
 *   - login e cadastro são feitos no servidor; a sessão fica num cookie httpOnly
 *     (o JavaScript da página não consegue ler o token);
 *   - cada pessoa tem um espaço privado; pastas só aparecem para outras pessoas quando compartilhadas;
 *   - arquivos ficam criptografados no servidor; a leitura por IA passa pelo servidor.
 * Se não estiver ("modo local"), tudo continua funcionando só no navegador.
 */
(function () {
  const base = (window.AUTEC_API_URL || '').replace(/\/$/, '');
  try { LS.removeItem('autec_token'); } catch (e) {} // versões antigas guardavam o token no navegador

  class ApiError extends Error {
    constructor(status, message, details) { super(message); this.status = status; this.details = details; }
  }

  class AutecApi {
    constructor() {
      this.base = base;
      this.online = false;   // back-end respondeu?
      this.ai = false;       // IA configurada no servidor?
      this.signup = true;    // cadastro liberado?
      this.authed = false;   // há sessão aberta?
      this.revs = {};        // versão de cada espaço
      this.snap = {};        // último conteúdo salvo de cada espaço (para enviar só o que mudou)
      this._saveTimer = null;
      this._saving = null;
      this._pending = false;
    }

    /** Verifica se há back-end. Timeout curto para não atrasar a abertura. */
    async detect() {
      if (location.protocol === 'file:' && !this.base) { this.online = false; return false; }
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 2500);
        const r = await fetch(this.base + '/api/health', { cache: 'no-store', signal: ctl.signal, credentials: 'same-origin' });
        clearTimeout(t);
        const j = r.ok ? await r.json() : null;
        this.online = !!(j && j.ok);
        this.ai = !!(j && j.ai);
        this.signup = j ? j.signup !== false : true;
        this.oauth = (j && j.oauth) || {};
        this.domains = (j && j.domains) || [];
        this.approval = !!(j && j.approval);
      } catch { this.online = false; }
      document.documentElement.classList.toggle('api-mode', this.online);
      return this.online;
    }

    async request(method, path, { body, raw, headers = {}, blob = false } = {}) {
      const h = { 'x-autec-csrf': '1', ...headers };
      let payload;
      if (raw !== undefined) { payload = raw; }
      else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
      let res;
      try { res = await fetch(this.base + '/api' + path, { method, headers: h, body: payload, credentials: 'same-origin', cache: 'no-store' }); }
      catch { throw new ApiError(0, 'Sem conexão com o servidor'); }
      if (res.status === 204) return null;
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('application/json') && !blob ? await res.json().catch(() => null) : await res.blob();
      if (!res.ok) {
        let err = data && data.error ? data.error : {};
        if (data instanceof Blob) { try { err = (JSON.parse(await data.text()) || {}).error || {}; } catch (e) {} }
        if (res.status === 401 && !path.startsWith('/auth/')) this.onUnauthorized();
        throw new ApiError(res.status, err.message || 'Erro ' + res.status, err.details);
      }
      return data;
    }

    // ── autenticação ──
    _auth(r) { if (r && r.pending) return { pending: true, user: r.user }; this.authed = true; return r.user; }
    async login(email, password) { return this._auth(await this.request('POST', '/auth/login', { body: { email, password } })); }
    async register(name, email, password) { return this._auth(await this.request('POST', '/auth/register', { body: { name, email, password, acceptTerms: true } })); }
    async oauthLogin(provider, idToken) { return this._auth(await this.request('POST', '/auth/oauth', { body: { provider, idToken } })); }
    async me() { const u = (await this.request('GET', '/auth/me')).user; this.authed = true; return u; }
    /** Sai da conta. O que ainda não tinha sido salvo é enviado antes de encerrar a sessão. */
    async logout() {
      const last = this.authed && this._getSpaces ? this._getSpaces().map((s) => ({ id: s.id, data: JSON.parse(JSON.stringify(s.data)) })) : null;
      this.authed = false;
      clearTimeout(this._saveTimer);
      // a tela é limpa logo em seguida: daqui em diante só vale esta cópia (senão um espaço vazio seria salvo)
      this._getSpaces = last ? () => last : null;
      if (last) { await this.flush(); while (this._saving) await this._saving; }
      if (this.authed) return; // já entrou de novo
      this._getSpaces = null; this.revs = {}; this.snap = {};
      await this._endSession();
    }
    _endSession() { return this.request('POST', '/auth/logout').catch(() => {}); }
    /** Tudo o que está na tela já foi salvo? */
    isSaved() { return ((this._getSpaces && this._getSpaces()) || []).every((s) => this.snap[s.id] === JSON.stringify(s.data)); }
    logoutAll() { return this.request('POST', '/auth/logout-all'); }
    acceptTerms() { return this.request('POST', '/auth/terms'); }
    onUnauthorized() {
      this.authed = false;
      if (typeof logout === 'function' && document.getElementById('appRoot')?.style.display !== 'none') {
        logout(); showToast('Sua sessão expirou. Entre novamente.', 'var(--amber)');
      }
    }

    // ── espaços ──
    async loadSpaces() {
      const r = await this.request('GET', '/spaces');
      this.revs = {}; (r.spaces || []).forEach((s) => { this.revs[s.id] = s.rev; });
      return r;
    }
    /** Guarda o conteúdo atual como "já salvo" (chamado depois de carregar). */
    setSnapshots(list) { this.snap = {}; list.forEach((s) => { this.snap[s.id] = JSON.stringify(s.data); }); }

    /** Salva com pequeno atraso para agrupar várias alterações seguidas. */
    scheduleSave(getSpaces) {
      this._getSpaces = getSpaces;
      clearTimeout(this._saveTimer);
      this._saveTimer = setTimeout(() => this.flush(), 450);
    }

    _saveSpace(id, data) { return this.request('PUT', '/spaces/' + id, { body: { rev: this.revs[id] ?? 0, ...data } }); }

    async flush() {
      clearTimeout(this._saveTimer);
      if (this._saving) { this._pending = true; return this._saving; }
      const list = (this._getSpaces && this._getSpaces()) || [];
      const changed = list.filter((s) => this.snap[s.id] !== JSON.stringify(s.data));
      if (!changed.length) return;
      this._saving = (async () => {
        for (const s of changed) {
          const json = JSON.stringify(s.data);
          try {
            const r = await this._saveSpace(s.id, s.data);
            this.revs[s.id] = r.rev; this.snap[s.id] = json;
          } catch (e) {
            if (!this.authed) return; // saindo da conta
            if (e.status === 409 || e.status === 404 || e.status === 403) {
              showToast(e.status === 409 ? 'Outra pessoa alterou esta pasta. Carregamos a versão mais recente.' : e.message, 'var(--amber)');
              window.applyWorkspace && window.applyWorkspace(await this.loadSpaces());
              return;
            }
            showToast('Não foi possível salvar no servidor: ' + e.message, 'var(--red)');
          }
        }
      })().finally(() => { this._saving = null; if (this._pending) { this._pending = false; this.flush(); } });
      return this._saving;
    }

    shareFolder(fromSpaceId, folderId) { return this.request('POST', '/spaces/share', { body: { fromSpaceId, folderId, rev: this.revs[fromSpaceId] ?? 0 } }); }
    renameSpace(id, name) { return this.request('PATCH', '/spaces/' + id, { body: { name } }); }
    deleteSpace(id) { return this.request('DELETE', '/spaces/' + id); }
    async members(id) { return (await this.request('GET', `/spaces/${id}/members`)).members; }
    async addMember(id, email, role) { return (await this.request('POST', `/spaces/${id}/members`, { body: { email, role } })).members; }
    async setMemberRole(id, userId, role) { return (await this.request('PATCH', `/spaces/${id}/members/${userId}`, { body: { role } })).members; }
    removeMember(id, userId) { return this.request('DELETE', `/spaces/${id}/members/${userId}`); }
    async directory(q) { return (await this.request('GET', '/directory?q=' + encodeURIComponent(q))).users; }

    // ── arquivos ──
    putFile(spaceId, id, blob) {
      return this.request('PUT', `/spaces/${spaceId}/documents/${encodeURIComponent(id)}/file`, {
        raw: blob, headers: { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(blob.name || id) },
      });
    }
    async getFile(id) { try { return await this.request('GET', '/documents/' + encodeURIComponent(id) + '/file', { blob: true }); } catch { return undefined; } }

    // ── conta e administração ──
    changePassword(current, next) { return this.request('POST', '/auth/password', { body: { current, next } }); }
    async users() { return (await this.request('GET', '/users')).users; }
    updateUser(id, data) { return this.request('PATCH', '/users/' + id, { body: data }); }
    approveUser(id) { return this.request('POST', '/users/' + id + '/approve'); }
    resetPassword(id, password) { return this.request('POST', '/users/' + id + '/reset-password', { body: { password } }); }
    transferUser(id, toUserId) { return this.request('POST', '/users/' + id + '/transfer', { body: { toUserId } }); }
    async audit(limit = 80) { return (await this.request('GET', '/audit?limit=' + limit)).entries; }
    exportMyData() { return this.request('GET', '/me/export', { blob: true }); }

    // ── IA (instruções fixas no servidor) ──
    async extract(docId, text) { return (await this.request('POST', '/documents/' + encodeURIComponent(docId) + '/extract', { body: text ? { text } : {} })).text; }
    async shortObject(text) { return (await this.request('POST', '/ai/object', { body: { text } })).text; }
    aiTest() { return this.request('POST', '/ai/test'); }

    // avisos de vencimento
    notifications() { return this.request('GET', '/notifications'); }
    saveNotifications(p) { return this.request('PUT', '/notifications', { body: p }); }
    testNotifications() { return this.request('POST', '/notifications/test'); }
    rotateCalendar() { return this.request('POST', '/notifications/calendar'); }
    disableCalendar() { return this.request('DELETE', '/notifications/calendar'); }
  }

  window.ApiError = ApiError;
  window.AutecApi = AutecApi; // supabase.js estende esta classe
  window.API = new AutecApi();
})();
