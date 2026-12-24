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

## Tarefa 2 — Juntar código duplicado ✅ (23/12/2026)

- **Dinheiro:** `brl` e `brlShort` em `core.js`; as montagens à mão passaram a usar `brl()`.
  `moneyShort` ficou só nos gráficos do Excel, de propósito: o rótulo fica em cima da barra e "R$ 4.500,00" não cabe.
- **DOCX:** um só `docxText(buf, tipo)`, em `ai.js`.
- **Janelas:** as 5 montadas à mão usam `makeModal()`.
- **Scripts externos:** um só `loadScriptOnce()`, em `core.js`; se a internet cair, a próxima tentativa carrega de novo.

---

## Ordem sugerida
1. ~~Tarefa 1~~ feita
2. 2.2 e 2.1 (pequenas e de baixo risco)
3. 2.4
4. 2.3 (a maior: 6 janelas para testar)

## Decisões
- 14/12/2026 — Senha: modo local continua com mínimo de 8 caracteres (opção B). Só a tela "Esqueci a senha" passa a usar `passProblem()`.
