import { env } from '../config/env.js';
import { HttpError } from '../utils/HttpError.js';
import { EXTRACT_SYSTEM, OBJECT_SYSTEM } from './aiPrompts.js';

/**
 * Leitura de contratos com a API da Anthropic (Claude).
 * - A chave ANTHROPIC_API_KEY fica só no servidor.
 * - As instruções (prompts) são fixas e ficam no servidor: o navegador não consegue usar a chave para outra finalidade.
 * - Só são enviados à IA documentos que a pessoa pode editar (checado no controlador).
 */
export class AiService {
  get configured(): boolean {
    return !!env.anthropicApiKey;
  }

  /** Extrai os dados de um contrato. PDF vai como documento; DOC/DOCX como texto já extraído. */
  async extract(input: { pdf?: Buffer; text?: string; fileName: string }) {
    const ask = { type: 'text', text: `Arquivo: "${input.fileName.slice(0, 200)}". Extraia os dados deste contrato no formato JSON solicitado.` };
    const content = input.pdf
      ? [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: input.pdf.toString('base64') } }, ask]
      : [{ type: 'text', text: `<documento>\n${(input.text ?? '').slice(0, 180_000)}\n</documento>` }, ask];
    // 4000: a ficha completa (várias partes, observações) passa de 1000 e chegava cortada
    return this.call(EXTRACT_SYSTEM, content, 4000);
  }

  /** Resume o objeto do contrato em um rótulo curto. */
  async shortObject(text: string) {
    return this.call(OBJECT_SYSTEM, [{ type: 'text', text: text.slice(0, 4000) }], 60);
  }

  async test() {
    return this.call('Responda apenas {"ok":true}', [{ type: 'text', text: 'teste' }], 20);
  }

  private async call(system: string, content: unknown[], maxTokens: number): Promise<{ text: string; usage: unknown }> {
    if (!this.configured) throw new HttpError(503, 'A leitura por IA não está configurada no servidor (ANTHROPIC_API_KEY).');
    const res = await fetch(env.anthropicBaseUrl + '/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': env.anthropicApiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: env.anthropicModel, max_tokens: maxTokens, system, messages: [{ role: 'user', content }] }),
    });
    const data: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = res.status === 429 ? 'Limite de uso da IA atingido, tente novamente em instantes' : 'Falha no serviço de IA';
      console.error('Anthropic', res.status, data?.error?.message);
      throw new HttpError(res.status === 429 ? 429 : 502, msg);
    }
    if (data.stop_reason === 'max_tokens' && maxTokens >= 1000) throw new HttpError(502, 'A resposta da IA ficou longa demais e veio cortada. Tente ler de novo.');
    const text = (data.content || []).filter((b: any) => b.type === 'text').map((b: any) => b.text).join('\n');
    return { text, usage: data.usage };
  }
}
