/** Índices de reajuste acumulados em 12 meses, do Banco Central (SGS). Guarda em memória por 12 horas. */
const SERIES: Record<string, number> = { 'IPCA': 433, 'IGP-M': 189, 'INPC': 188, 'IGP-DI': 190, 'IPC-FIPE': 193 };

export class IndexService {
  private cache: { at: number; value: Record<string, { acc12: number; ref: string }> } | null = null;

  constructor(private readonly fetcher: typeof fetch = fetch) {}

  async current(): Promise<Record<string, { acc12: number; ref: string }>> {
    if (this.cache && Date.now() - this.cache.at < 12 * 3600_000) return this.cache.value;
    const value: Record<string, { acc12: number; ref: string }> = {};
    await Promise.all(Object.entries(SERIES).map(async ([name, code]) => {
      try {
        const d = new Date(); d.setMonth(d.getMonth() - 14);
        const start = `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
        // consulta por período: a de "últimos 12" às vezes volta vazia (304)
        const r = await this.fetcher(`https://api.bcb.gov.br/dados/serie/bcdata.sgs.${code}/dados?formato=json&dataInicial=${start}`, { signal: AbortSignal.timeout(8000) });
        const rows = ((await r.json()) as Array<{ data: string; valor: string }>).slice(-12);
        if (!Array.isArray(rows) || rows.length < 12) return;
        const acc = rows.reduce((m, x) => m * (1 + Number(String(x.valor).replace(',', '.')) / 100), 1);
        if (Number.isFinite(acc)) value[name] = { acc12: Math.round((acc - 1) * 10000) / 100, ref: rows[rows.length - 1].data };
      } catch { /* índice fica de fora; a tela pede o percentual */ }
    }));
    if (Object.keys(value).length) this.cache = { at: Date.now(), value };
    return value;
  }
}
