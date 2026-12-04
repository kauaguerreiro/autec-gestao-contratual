import type { ContractDocument, FolderNode } from '../models/index.js';

/** "R$ 13.006,28" → 1300628 */
export function moneyToCents(v: unknown): number | null {
  if (typeof v !== 'string') return null;
  const n = Number(v.replace(/[^\d,]/g, '').replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) : null;
}

/** Ids de todas as pastas de uma árvore. */
export function folderIds(nodes: FolderNode[], out = new Set<string>()): Set<string> {
  for (const n of nodes) { out.add(n.id); folderIds(n.children ?? [], out); }
  return out;
}

/** Ids de todos os documentos de um mapa pasta → documentos. */
export function documentIds(files: Record<string, ContractDocument[]>): string[] {
  return Object.values(files ?? {}).flat().map((d) => String(d.id));
}

/** Remove a pasta da árvore e devolve o nó retirado (ou null). */
export function detachFolder(nodes: FolderNode[], id: string): FolderNode | null {
  const i = nodes.findIndex((n) => n.id === id);
  if (i >= 0) return nodes.splice(i, 1)[0]!;
  for (const n of nodes) { const f = detachFolder(n.children ?? [], id); if (f) return f; }
  return null;
}
