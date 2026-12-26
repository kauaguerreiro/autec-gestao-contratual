# Referência da API (2.0)

Base: `/api` · Formato: JSON.

**Sessão:** cookie `autec_session` (httpOnly, `SameSite=Strict`, `Secure` em produção), criado no login.
Requisições que alteram dados (POST, PUT, PATCH, DELETE) precisam também do cabeçalho `x-autec-csrf: 1`.
Integrações e testes podem usar `Authorization: Bearer <token>` no lugar do cookie.

Erros: `{ "error": { "message": "Texto para o usuário", "details": { … } } }`

| Código | Significado |
|---|---|
| 400 | Dados inválidos |
| 401 | Sem sessão, sessão expirada ou encerrada |
| 403 | Sem permissão (somente leitura, conta pendente/desativada, e-mail fora do domínio, CSRF) |
| 404 | Não encontrado — **também quando a pessoa não tem acesso** (o sistema não revela que o item existe) |
| 409 | Conflito de versão (outra pessoa salvou antes) ou e-mail já cadastrado |
| 413 | Arquivo grande demais (`MAX_UPLOAD_MB`) |
| 429 | Muitas tentativas (login, IA ou excesso de requisições) |
| 503 | IA não configurada no servidor |

## Autenticação

| Rota | Descrição |
|---|---|
| `GET /health` | Pública. `{ ok, ai, signup, approval, domains, oauth, version }` |
| `POST /auth/register` | `{ name, email, password, acceptTerms: true }`. Primeiro cadastro = admin (201). Demais entram direto (201); com `REQUIRE_APPROVAL=true`, `202 { pending: true }` até aprovação |
| `POST /auth/login` | `{ email, password }` → `{ user }` + cookie. 5 erros em 15 min bloqueiam (429) |
| `POST /auth/oauth` | `{ provider: "google"\|"microsoft", idToken }` |
| `POST /auth/logout` | Apaga o cookie |
| `POST /auth/logout-all` | Encerra a sessão em todos os aparelhos |
| `GET /auth/me` | Dados da conta, incluindo a versão dos termos aceita |
| `POST /auth/terms` | Registra o aceite da versão atual dos termos |
| `POST /auth/password` | `{ current, next }` — encerra as outras sessões |
| `GET /me/export` | LGPD: baixa os dados da própria pessoa (JSON) |

## Espaços (pastas privadas e compartilhadas)

Cada pessoa tem um espaço `personal`. Uma pasta compartilhada é um espaço `shared` com membros `owner`, `editor` ou `viewer`.

| Rota | Quem pode | Descrição |
|---|---|---|
| `GET /spaces` | qualquer conta | Espaços da pessoa com conteúdo: `{ spaces: [{ id, kind, name, role, owner, rev, data: { folders, files, alerts } }] }` |
| `PUT /spaces/:id` | editor/dono | `{ rev, folders, files, alerts }` → `{ rev }`. 409 se `rev` estiver desatualizado |
| `POST /spaces/share` | dono do espaço de origem | `{ fromSpaceId, folderId, rev }` transforma a pasta em espaço compartilhado → `{ spaceId }` |
| `PATCH /spaces/:id` | dono | `{ name }` renomeia |
| `DELETE /spaces/:id` | dono | Exclui a pasta compartilhada e os arquivos |
| `GET /spaces/:id/members` | membros | Quem tem acesso |
| `POST /spaces/:id/members` | dono | `{ email, role: "editor"\|"viewer" }` |
| `PATCH /spaces/:id/members/:userId` | dono | `{ role }` |
| `DELETE /spaces/:id/members/:userId` | dono (ou a própria pessoa, para sair) | Remove o acesso |
| `GET /directory?q=` | qualquer conta | Busca colegas para compartilhar (só id, nome e e-mail; mínimo 3 letras) |

## Arquivos (criptografados no servidor)

| Rota | Quem pode | Descrição |
|---|---|---|
| `PUT /spaces/:id/documents/:docId/file` | editor/dono | Corpo = bytes do arquivo. Só PDF, DOC e DOCX (conferido pelo conteúdo). Cabeçalho opcional `x-file-name` |
| `GET /documents/:docId/file` | membros do espaço do documento | Devolve o arquivo; registra `file.view` na auditoria |

## Leitura por IA (instruções fixas no servidor)

| Rota | Quem pode | Descrição |
|---|---|---|
| `POST /documents/:docId/extract` | editor/dono | PDF é lido direto do arquivo guardado; DOC/DOCX: `{ text }`. → `{ text }` (JSON da extração) |
| `POST /ai/object` | qualquer conta | `{ text }` (até 4.000 caracteres) → rótulo curto do objeto |
| `POST /ai/test` | admin | Testa a conexão com a Anthropic |

Limite: `AI_HOURLY_LIMIT` leituras por pessoa por hora.

## Administração (perfil admin)

O administrador **não** acessa o conteúdo de contratos.

| Rota | Descrição |
|---|---|
| `GET /users` | Contas da organização (inclui pendentes) |
| `POST /users/:id/approve` | Aprova uma conta pendente |
| `PATCH /users/:id` | `{ role?, active?, name? }` — desativar encerra as sessões na hora |
| `POST /users/:id/reset-password` | `{ password }` |
| `POST /users/:id/transfer` | `{ toUserId }` — só para conta **desativada**: as pastas dela passam para outra pessoa |
| `GET /audit?limit=` | Trilha de auditoria (ações, quem, quando, IP; nunca o conteúdo) |
| `GET /reports/summary` | Indicadores dos espaços que a pessoa vê (qualquer conta) |
