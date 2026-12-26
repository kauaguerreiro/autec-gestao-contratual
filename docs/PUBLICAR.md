# Colocar o Autec no ar

Quatro peças: **Supabase** (contas, contratos e PDFs), **Vercel** (o site), **Cloudflare** (o endereço) e **n8n** (avisos por e-mail).
Faça nesta ordem. Nenhuma compra é feita sem você decidir.

## Quanto custa

| Peça | Grátis? | Atenção |
|---|---|---|
| Supabase | Sim | Limites em [SUPABASE.md](SUPABASE.md) |
| Vercel | O plano Hobby é grátis, mas só para uso **pessoal e não comercial** | Para uso da organização, a regra pede o Pro: US$ 20 por mês |
| Cloudflare | DNS grátis | O **domínio** é pago por ano, a não ser que você use um subdomínio de um que a organização já tem |
| n8n | Grátis no próprio computador ou servidor (edição Community) | O n8n Cloud é pago depois de 14 dias de teste |

**Alternativa sem mensalidade:** o Cloudflare Pages também hospeda este site. É a mesma pasta `frontend`, sem comando de build.
Nesse caso, copie os cabeçalhos de segurança do `vercel.json` para um arquivo `frontend/_headers`.

## 1. Supabase
Siga [SUPABASE.md](SUPABASE.md).

## 2. Vercel
1. Entre em vercel.com com a conta do GitHub e importe `autec-gestao-contratual`.
2. Não mude nada: o `vercel.json` já diz qual pasta publicar e aplica as regras de segurança.
3. O endereço principal publica o ramo `main`, então os PRs precisam ser aceitos antes. Outros ramos ganham um endereço de teste.

## 3. Domínio no Cloudflare
O Cloudflare **não vende** domínios `.br`. As opções:
- **Subdomínio que a organização já tem** (ex.: `autec.suaempresa.org.br`): sem custo. Basta criar um registro no DNS atual.
- **Domínio novo `.br`**: compre no registro.br e aponte os servidores DNS para o Cloudflare.
- **Domínio novo `.com` ou `.app`**: dá para comprar direto no Cloudflare.

Depois, na Vercel, abra **Settings › Domains**, adicione o endereço e crie no Cloudflare o registro que ela mostrar.
Deixe o registro como **DNS only** (nuvem cinza): a Vercel já cuida do HTTPS.
No Supabase, em **Authentication › URL Configuration**, coloque o endereço novo em **Site URL**.

## 4. n8n: avisos de vencimento por e-mail
O fluxo `automacao/autec-avisos.n8n.json` roda de segunda a sexta às 8h e manda, para cada pessoa que ligou o aviso, os contratos vencidos e a vencer.
Quem escolheu "semanal" recebe na segunda-feira. Pagamentos, planilhas e documentos do fornecedor ainda não entram.

1. Com o Docker aberto, na pasta `automacao`: `docker compose up -d`. Abra http://localhost:5678 e crie seu usuário.
2. Importe `autec-avisos.n8n.json`.
3. Em **Preencha aqui**, coloque o endereço do Supabase, a chave **pública** e o e-mail remetente.
4. No Autec, em **Avisos de vencimento › Automação de e-mail**, clique em **Criar chave**.
5. No n8n, em **Buscar vencimentos**, crie a credencial **Header Auth** com nome `x-autec-token` e a chave como valor.
6. Em **Enviar**, crie a credencial **SMTP** do e-mail da organização.
7. Teste com **Execute workflow** e só então ative.

Os avisos só saem com o computador e o Docker ligados. Para não depender disso, use um servidor da organização.

**Segurança da chave:** ela não abre contratos, contas nem PDFs. Mas quem a tiver consegue ver nome, objeto e término dos contratos de quem ligou o aviso.
Se vazar, clique em **Criar outra chave**: a anterior para na hora.
