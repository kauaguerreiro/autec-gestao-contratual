# Autec com Supabase (plano grátis)

Contas, contratos e PDFs ficam no Supabase. Não precisa de servidor próprio: o site conversa direto com ele.
Enquanto `AUTEC_SUPABASE` (em `frontend/js/config.js`) estiver vazio, nada muda no Autec.

## Como ligar

1. No Supabase, crie um projeto no plano **Free**, de preferência na região de São Paulo. Se pedir cartão, pare.
2. Em **SQL Editor**, cole e rode os arquivos de `supabase/migrations/`, um por vez, na ordem do nome.
3. Em **Authentication › Sign In / Providers › Email**: desligue **Confirm email** (o plano grátis envia só 2 e-mails por hora) e use senha mínima de 10 caracteres.
4. Em `frontend/js/config.js`, preencha `AUTEC_SUPABASE` com o endereço do projeto e a chave **pública** (`sb_publishable_…`).
   A chave secreta (`sb_secret_…`) **nunca** entra no site nem no GitHub.
5. Crie a sua conta e a sua empresa pela tela **Criar conta**.

## Várias empresas

- Quem cria a conta sem convite abre uma **empresa nova** e vira o administrador dela.
- Os colegas entram por **convite**: em **Minha conta › Usuários**, o administrador cria um link, que vale 7 dias, serve uma vez e só para aquele e-mail.
- Uma empresa não enxerga nada da outra: contas, contratos, arquivos, auditoria e avisos. O próprio banco recusa misturar pessoas de empresas diferentes no mesmo espaço.

Quem cuida do Autec faz o resto pelo **SQL Editor**:

| Para | Rode |
|---|---|
| Ver as empresas | `select id, name, active, created_at from autec.companies;` |
| Suspender (vale na hora, nada é apagado) | `update autec.companies set active = false where id = 1;` |
| Limitar o espaço de arquivos (500 MB) | `update autec.companies set max_files_bytes = 524288000 where id = 1;` |
| Fechar a criação de empresas novas | `update autec.settings set allow_signup = false;` |

Ao entrar com o mesmo e-mail que já usava, o Autec oferece trazer os contratos guardados naquele navegador. A cópia local não é apagada.

## Limites do plano grátis

| Limite | O que acontece |
|---|---|
| 1 GB de arquivos, 500 MB de banco | O Autec para de aceitar arquivos novos um pouco antes. O uso aparece em **Minha conta › Usuários** |
| 50 MB por arquivo | Arquivos maiores são recusados |
| Pausa após cerca de 7 dias com pouco uso | O Supabase avisa por e-mail. Basta reativar no painel; os dados continuam lá |
| **Sem backup automático** | Baixe cópias com frequência (`supabase db dump`) e guarde os PDFs originais |

## Segurança

- As tabelas ficam no esquema `autec`, fora da API. O site só alcança a função `public.autec_api`, que confere sessão, conta ativa e papel no espaço em cada operação.
- Os PDFs ficam num bucket privado, com o mesmo controle de acesso.
- Desativar alguém, redefinir a senha ou "Sair de todos os aparelhos" vale na hora.
- **Diferença para o servidor próprio:** lá os contratos têm uma criptografia extra, com chave da empresa. No Supabase a proteção é o controle de acesso do banco mais a criptografia de disco deles. Quem administra o projeto no Supabase consegue, tecnicamente, ler o banco. Proteja essa conta com verificação em duas etapas.
- Sem confirmação de e-mail, o Autec não prova que a pessoa é dona do endereço. Confira quem é antes de compartilhar um espaço.
- Com a criação de empresas aberta, qualquer pessoa pode criar uma e usar parte do espaço grátis. Deixe fechada até começar a vender.

## O que ainda não funciona neste modo

- Avisos no Teams/Slack e agenda que se atualiza sozinha (o arquivo de agenda funciona). Os avisos por e-mail saem pelo n8n: veja [PUBLICAR.md](PUBLICAR.md).
- Login com Google e Microsoft.
- Leitura por IA com chave central: cada pessoa informa a chave no próprio navegador.

## Testar sem o Supabase de verdade

`npm test` em `backend/` roda a migração num Postgres em memória e confere as regras de acesso (`tests/supabase.test.ts`).
Para abrir o site ligado num Supabase de mentira: `npx tsx tests/support/fakeSupabase.ts 5190` e acesse `http://localhost:5190`.
O simulado não substitui um teste no projeto real antes de colocar contratos de verdade.
