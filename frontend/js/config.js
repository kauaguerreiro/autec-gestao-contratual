/**
 * Configuração do front-end.
 *
 * AUTEC_API_URL — endereço do back-end.
 *   ''  (vazio)  → usa o mesmo endereço do site (quando o back-end serve o front-end).
 *   'https://autec-api.onrender.com' → back-end hospedado em outro domínio.
 *
 * Se o back-end não responder, o Autec funciona em "modo local":
 * os dados ficam salvos apenas neste navegador (útil para demonstração, ex.: GitHub Pages).
 */
window.AUTEC_API_URL = '';

/**
 * Supabase (veja docs/SUPABASE.md). Com os dois campos preenchidos, contas, contratos e PDFs ficam
 * no Supabase e o Autec não precisa de servidor próprio. Vazio = desligado.
 *   key: a chave PÚBLICA ("sb_publishable_…"). NUNCA coloque aqui a chave secreta ("sb_secret_…").
 */
window.AUTEC_SUPABASE = { url: 'https://nhkemgkcxpjzgdisxcvr.supabase.co', key: 'sb_publishable_0KKvI6y74FlM88vs8Dm6Kg_2_89O1CR' };

/**
 * Login com Google / Microsoft (veja docs/LOGIN_SOCIAL.md).
 * Os "Client IDs" são públicos (não são senhas). No modo servidor, os valores
 * definidos no backend/.env têm prioridade sobre estes.
 */
window.AUTEC_OAUTH = {
  google: '',                                   // ex.: '1234-abc.apps.googleusercontent.com'
  microsoft: { clientId: '', tenant: 'common' } // ex.: { clientId: 'xxxxxxxx-xxxx-…', tenant: 'common' }
};
