# Autec com Supabase (plano grátis)

Contas, contratos e PDFs ficam no Supabase. Não precisa de servidor próprio: o site conversa direto com ele.
Enquanto `AUTEC_SUPABASE` (em `frontend/js/config.js`) estiver vazio, nada muda no Autec.

## Como ligar

1. No Supabase, crie um projeto no plano **Free**, de preferência na região de São Paulo. Se pedir cartão, pare.
2. Em **SQL Editor**, cole e rode o arquivo `supabase/migrations/20261223000000_autec.sql` (ou deixe o Claude aplicar pelo conector).
3. Em **Authentication › Sign In / Providers › Email**: desligue **Confirm email** (o plano grátis envia só 2 e-mails por hora) e use senha mínima de 10 caracteres.
4. Em `frontend/js/config.js`, preencha `AUTEC_SUPABASE` com o endereço do projeto e a chave **pública** (`sb_publishable_…`).
   A chave secreta (`sb_secret_…`) **nunca** entra no site nem no GitHub.
5. **Crie a sua conta logo em seguida: a primeira conta vira administradora.** As próximas entram direto, vendo só o que é delas.
6. Para aceitar só e-mails da empresa, rode no SQL Editor: `update autec.settings set allowed_domains = '{suaempresa.org.br}';`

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
- Qualquer pessoa com o endereço do site consegue criar conta, usar o espaço grátis e buscar nome e e-mail dos colegas. Limite aos e-mails da organização (passo 6) ou volte a exigir aprovação: `update autec.settings set require_approval = true;`

## O que ainda não funciona neste modo

- Avisos no Teams/Slack e agenda que se atualiza sozinha (o arquivo de agenda funciona). Os avisos por e-mail saem pelo n8n: veja [PUBLICAR.md](PUBLICAR.md).
- Login com Google e Microsoft.
- Leitura por IA com chave central: cada pessoa informa a chave no próprio navegador.

## Testar sem o Supabase de verdade

`npm test` em `backend/` roda a migração num Postgres em memória e confere as regras de acesso (`tests/supabase.test.ts`).
Para abrir o site ligado num Supabase de mentira: `npx tsx tests/support/fakeSupabase.ts 5190` e acesse `http://localhost:5190`.
O simulado não substitui um teste no projeto real antes de colocar contratos de verdade.
