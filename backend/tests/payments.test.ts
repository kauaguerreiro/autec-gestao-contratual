import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { paymentSchedule } from '../src/services/NotificationService.js';

describe('calendário de pagamentos', () => {
  const root = { id: 'p', contractType: 'Principal', value: 'R$ 5.000,00', startDate: '2025-01-10', endDate: '2026-01-10', payDay: '10' };

  it('uma parcela por mês, do início ao término', () => {
    const s = paymentSchedule(root, [], '2025-06-01');
    assert.equal(s.length, 13);
    assert.deepEqual(s[0], { key: '2025-01', due: '2025-01-10', v: 5000 });
    assert.equal(s.at(-1)!.due, '2026-01-10');
  });

  it('o aditivo muda o valor dali em diante e prorroga', () => {
    const ad = { id: 'a', parentId: 'p', contractType: 'Aditivo', value: 'R$ 5.400,00', startDate: '2026-01-05', endDate: '2026-06-10' };
    const s = paymentSchedule(root, [ad], '2025-06-01');
    assert.equal(s.find((p) => p.key === '2025-12')!.v, 5000);
    assert.equal(s.find((p) => p.key === '2026-01')!.v, 5400);
    assert.equal(s.at(-1)!.due, '2026-06-10');
  });

  it('para no distrato e entende dia útil e dia 31', () => {
    const di = { id: 'd', parentId: 'p', contractType: 'Distrato', startDate: '2025-03-15' };
    assert.equal(paymentSchedule(root, [di], '2025-06-01').length, 3);
    const util = paymentSchedule({ ...root, payDay: '5º dia útil', startDate: '2026-12-01', endDate: '2026-12-31' }, [], '2026-12-01');
    assert.equal(util[0].due, '2026-12-07');
    const d31 = paymentSchedule({ ...root, payDay: '31', startDate: '2026-02-01', endDate: '2026-02-28' }, [], '2026-02-01');
    assert.equal(d31[0].due, '2026-02-28');
  });

  it('sem valor mensal ou pagamento único não gera parcelas', () => {
    assert.equal(paymentSchedule({ ...root, value: '—' }, [], '2025-06-01').length, 0);
    assert.equal(paymentSchedule({ ...root, value: 'R$ 9.000,00 (pagamento único)' }, [], '2025-06-01').length, 0);
  });
});
