/* Autec — Inicialização */
// ══════════════════════════════════════════════
//  INIT
// ══════════════════════════════════════════════
function init(){
  // Os dados só são carregados depois do login:
  //  - modo servidor: applyWorkspace (auth.js)
  //  - modo local: useLocalUser (data.js), um conjunto de dados por conta
  loadData();
  S.view='dashboard'; S.folder=null;
  S.expandedFolders=new Set();
  refreshAll();
  initAuth();
}
// Detecta o back-end antes de iniciar (modo servidor ou modo local)
API.detect().then(init);
