# Plano — próximas tarefas

Atualizado em 14/12/2026. Marque `[x]` ao concluir e anote decisões no fim.

O PR #2 (limpeza do código) foi mesclado em 14/12/2026.

---

## Tarefa 1 — Regra de senha ✅ (branch `senha-esqueci`)

**Situação hoje**
- Servidor: mínimo de **10** caracteres, com letras e números (`backend/src/services/AuthService.ts:18`, `backend/src/controllers/schemas.ts`).
- Modo local: mínimo de **8** caracteres, sem exigir letras e números (`passProblem()` em `frontend/js/modules/auth.js:47`).
- A tela "Esqueci a senha" só existe no modo local e repete a regra à mão, em vez de chamar `passProblem()` (`auth.js:570` e `auth.js:596`).

Ou seja: hoje não é um bug, é uma regra diferente de propósito no modo local. A dúvida é se ela deve continuar diferente.

**Decisão**
- [ ] ~~**A)** Mesma regra nos dois modos: 10 caracteres, com letras e números.~~
- [x] **B)** Manter 8 no modo local e só tirar a repetição. ← **escolhida**

**Passos**
1. [x] "Esqueci a senha" passa a usar `passProblem()`, e os placeholders usam `passHint()`.
2. ~~Se A: mesma regra do servidor~~ (não se aplica: escolhida B)
3. [x] Testado no modo local: cadastro e "Esqueci a senha". As telas do admin.js só existem no modo servidor (10 caracteres, já certo). O modo servidor não foi testado aqui: sem backend rodando.

**Pronto quando:** cada modo usa uma só regra (local 8, servidor 10), sempre via `passProblem()`.

---

## Tarefa 2 — Juntar código duplicado

Mexe no funcionamento, então vai em PR próprio e é testado tela por tela.

### 2.1 Formatação de dinheiro
- `brlShort` (`dashboard.js:18`) e `moneyShort` (`export.js:152`) **não são iguais**: um abrevia a partir de R$ 10 mil, o outro a partir de R$ 1 mil.
- `contracts.js:329` e `explorer.js:181` montam `'R$ ' + toLocaleString(...)` à mão, em vez de usar `brl()`.
- [ ] Escolher um limite para "mil" (sugestão: o da tela, R$ 10 mil) e o Excel passa a usar `brlShort`.
- [ ] Trocar as duas montagens à mão por `brl()`.
- [ ] Mover `brl`/`brlShort` para `core.js`, junto dos outros formatadores.

### 2.2 Leitura de DOCX (3 cópias)
- A mesma linha em `ai.js:73`, `ai.js:120` e `documents.js:59`.
- [ ] Criar `docxText(buf)` e usar nos três lugares.

### 2.3 Janelas (modais) montadas à mão (6 lugares)
- Já existe `makeModal(html)` (`documents.js:148`), mas 6 funções criam a janela à mão: `documents.js:151`, `explorer.js:383, 424, 482, 519` e `views.js:277`.
- [ ] Trocar cada uma por `makeModal(...)`, uma por vez.
- [ ] Testar cada janela: abrir, fechar no X, fechar clicando fora e confirmar.

### 2.4 Carregadores de script (3 jeitos)
- `loadPdfJs` (documents.js), `loadExcelJS` (export.js) e `loadScriptOnce` (auth.js) fazem a mesma coisa.
- [ ] Usar `loadScriptOnce` nos três.
- [ ] Testar: prévia de PDF, exportar Excel e login com Google/Microsoft.

**Pronto quando:** cada item tem uma só versão, o site funciona sem erros no console e o CI passa.

---

## Ordem sugerida
1. ~~Tarefa 1~~ feita
2. 2.2 e 2.1 (pequenas e de baixo risco)
3. 2.4
4. 2.3 (a maior: 6 janelas para testar)

## Decisões
- 14/12/2026 — Senha: modo local continua com mínimo de 8 caracteres (opção B). Só a tela "Esqueci a senha" passa a usar `passProblem()`.
