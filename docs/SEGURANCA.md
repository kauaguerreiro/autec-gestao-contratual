# Segurança e LGPD

O Autec guarda contratos — dados sigilosos da empresa e dados pessoais de terceiros (nomes, CPF/CNPJ, valores).
Este documento descreve as proteções da versão 2.0 e o que a equipe precisa fazer na operação.

> Este documento descreve o **modo servidor**. No modo Supabase a criptografia e o controle de acesso são outros: veja [SUPABASE.md](SUPABASE.md).

## 1. Quem vê o quê

| Regra | Como é garantida |
|---|---|
| Cada pessoa vê **só os próprios contratos** | Todo conteúdo pertence a um *espaço*. O servidor confere, em **cada** requisição, se a pessoa é membro do espaço; quem não é recebe 404 (nem descobre que o item existe). |
| Compartilhar é sempre uma escolha do dono | Só o dono de uma pasta adiciona pessoas, como **Leitor** (vê e baixa) ou **Editor** (envia, altera, exclui). Remover alguém tira o acesso na hora. |
| Administrador não lê contratos | O perfil admin aprova contas, desativa, redefine senha e vê a auditoria. **Não** abre pastas nem arquivos de ninguém. |
| Saída de funcionário | Desative a conta (as sessões caem na hora). Depois, se necessário, use **Transferir arquivos** para passar as pastas a outra pessoa. A transferência só funciona com a conta desativada e fica registrada. |
| Documentos não "mudam de dono" escondido | O servidor recusa salvar num espaço um documento que pertence a outro (impede que alguém ganhe acesso a um arquivo alheio). |

## 2. Contas e sessões

- **Só e-mail corporativo** (`ALLOWED_EMAIL_DOMAINS=renapsi.org.br`), no cadastro e no login com Google/Microsoft.
- **Aprovação (opcional, desligada)**: por padrão, quem se cadastra entra direto, sem ver contratos de ninguém. Com `REQUIRE_APPROVAL=true`, cadastros por e-mail e senha esperam um admin aprovar. Isso impede que alguém crie conta com o e-mail de um colega antes dele. Login pela Microsoft/Google da empresa entra direto (o provedor já confirmou o e-mail).
- **Senhas**: mínimo de 10 caracteres com letras e números; armazenadas com bcrypt (custo 12).
- **Tentativas**: 5 senhas erradas em 15 minutos bloqueiam a combinação e-mail+IP; há também limite por IP.
- **Sessão**: cookie httpOnly (o JavaScript da página não lê o token), `SameSite=Strict`, `Secure` em produção, validade de 8 h. Proteção CSRF por cabeçalho obrigatório.
- **Revogação imediata**: trocar senha, ser desativado, mudar de perfil ou "Sair de todos os aparelhos" invalida as sessões antigas.

## 3. Criptografia

- **Em trânsito**: HTTPS obrigatório em produção (o Render fornece o certificado; o servidor envia HSTS).
- **Em repouso**: o conteúdo de cada espaço (pastas, contratos, valores, partes), os nomes das pastas compartilhadas, os nomes dos arquivos e **os próprios arquivos PDF/DOC** são criptografados com **AES-256-GCM**.
  - Cada gravação usa um IV aleatório; o conteúdo é "amarrado" ao seu dono (AAD), então copiar um dado criptografado para outro registro não funciona.
  - Os arquivos ficam em disco com nomes aleatórios (`<48 hex>.enc`).
  - A chave é derivada de `DATA_ENCRYPTION_KEY`, que **nunca** vai para o banco.
- Quem obtiver uma cópia do banco ou da pasta de arquivos, **sem a chave**, não consegue ler os contratos.

### ⚠️ A chave de criptografia

- Gere com `openssl rand -base64 48` (o `render.yaml` gera automaticamente).
- **Guarde uma cópia em local seguro** (cofre de senhas da empresa), separada dos backups. **Sem ela, os dados não podem ser recuperados.**
- Nunca coloque a chave no Git, em e-mail ou em chat.

## 4. Arquivos enviados

- Só PDF, DOC e DOCX, conferidos pelo **conteúdo** (assinatura do arquivo), não pela extensão.
- Tamanho máximo: `MAX_UPLOAD_MB` (padrão 25).
- No download, o servidor envia `Content-Security-Policy: sandbox` e `nosniff`: o arquivo nunca é executado como página.

## 5. Leitura por IA

- A chave da Anthropic fica só no servidor.
- Não existe repasse livre: o servidor tem instruções fixas e só envia à IA **documentos que a pessoa pode editar**.
- Limite de `AI_HOURLY_LIMIT` leituras por pessoa por hora (protege contra abuso e custo).
- Os arquivos são enviados à Anthropic apenas para a extração. Antes de ativar, o jurídico/DPO deve revisar os termos comerciais e de tratamento de dados da Anthropic (retenção, uso para treinamento, transferência internacional) e registrar o fornecedor como operador.

## 6. Auditoria

Registra (sem conteúdo de contratos): logins e falhas, cadastros e aprovações, abertura e envio de arquivos, compartilhamentos e mudanças de acesso, leituras por IA, exportações de dados, transferências. Inclui data, hora, pessoa e IP.
Retenção: `AUDIT_RETENTION_DAYS` (padrão 1.825 dias = 5 anos); registros mais antigos são apagados automaticamente.

## 7. LGPD — o que o sistema oferece

| Requisito | No Autec |
|---|---|
| Transparência | Termos de Uso e Política de Privacidade na tela de cadastro; **o aceite é registrado com data e versão** (`TERMS_VERSION`). Ao mudar a versão, todos aceitam de novo. |
| Necessidade/minimização | Só nome e e-mail do usuário. A busca de colegas devolve só nome e e-mail. A auditoria não guarda conteúdo. |
| Segurança (art. 46) | Itens 1 a 6 acima. |
| Direitos do titular (art. 18) | **Minha conta › Baixar meus dados** (portabilidade/acesso). Correção e exclusão: pelo DPO, com o admin. |
| Controle de acesso | Privado por padrão, compartilhamento explícito, revogação imediata. |

### O que a empresa precisa fazer (não é código)

1. **Revisar os textos** dos Termos e da Política (em `frontend/js/modules/auth.js`, função `showLegal`) com o jurídico/DPO e preencher o contato do encarregado.
2. **Registrar o tratamento** no inventário de dados (ROPA) e avaliar a necessidade de um Relatório de Impacto (RIPD).
3. **Contratos com operadores**: Render (hospedagem) e Anthropic (IA) — conferir cláusulas de proteção de dados e transferência internacional.
4. **Política de retenção** dos contratos (quanto tempo guardar após o fim da vigência) e rotina de exclusão.
5. **Plano de incidentes**: quem avisar e como comunicar a ANPD e os titulares em caso de vazamento.
6. **Backups criptografados**, com teste de restauração periódico e a chave guardada à parte.

## 8. Configuração mínima em produção

```env
NODE_ENV=production
JWT_SECRET=<64+ caracteres aleatórios>
DATA_ENCRYPTION_KEY=<openssl rand -base64 48>   # guarde uma cópia segura!
ALLOWED_EMAIL_DOMAINS=renapsi.org.br
REQUIRE_APPROVAL=false   # true = esperar aprovação do admin
ALLOW_SIGNUP=true
```

O servidor **não inicia** em produção sem `JWT_SECRET` e `DATA_ENCRYPTION_KEY` fortes.
Sirva o front-end pelo próprio servidor (mesmo endereço da API): o cookie de sessão é `SameSite=Strict`.

## 9. Limitações conhecidas e próximos passos

- A interface ainda usa scripts embutidos nas páginas, então a política de conteúdo (CSP) permite `unsafe-inline`. Todo texto exibido passa por escape, mas o ideal é migrar os `onclick` para eventos em arquivos `.js` e remover `unsafe-inline`.
- Rotação da chave de criptografia (trocar a chave e recriptografar tudo) ainda não é automática.
- Autenticação em dois fatores para login por senha: recomendado usar o login Microsoft da empresa (com MFA do Entra ID).
- Limites de tentativas ficam na memória do servidor (adequado para um servidor; com vários, usar Redis).
- O GitHub Pages continua sendo apenas **demonstração** (dados no navegador): **não use contratos reais lá**.
