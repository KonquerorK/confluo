/**
 * Utilitaires purs pour l'arbre de messages d'une conversation.
 *
 * Une conversation est un arbre : chaque message a un `parentId` (null pour
 * la racine). Les branches naissent de l'édition / régénération. La vue
 * affiche le chemin racine → `activeLeafId`.
 */
import type { MessageNode } from "./contract";

export interface TreeIndex {
  byId: Map<string, MessageNode>;
  /** Enfants triés par date de création (puis id pour la stabilité). */
  children: Map<string | null, MessageNode[]>;
}

function byCreation(a: MessageNode, b: MessageNode): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function buildIndex(messages: readonly MessageNode[]): TreeIndex {
  const byId = new Map<string, MessageNode>();
  const children = new Map<string | null, MessageNode[]>();
  for (const m of messages) byId.set(m.id, m);
  for (const m of messages) {
    // Un parent inconnu est traité comme une racine (données partielles).
    const key = m.parentId !== null && byId.has(m.parentId) ? m.parentId : null;
    const list = children.get(key);
    if (list) list.push(m);
    else children.set(key, [m]);
  }
  for (const list of children.values()) list.sort(byCreation);
  return { byId, children };
}

/** Chemin racine → `leafId` (inclus). Robuste aux cycles. */
export function pathTo(index: TreeIndex, leafId: string): MessageNode[] {
  const path: MessageNode[] = [];
  const seen = new Set<string>();
  let cur = index.byId.get(leafId);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.push(cur);
    cur = cur.parentId !== null ? index.byId.get(cur.parentId) : undefined;
  }
  return path.reverse();
}

/** Descend depuis `id` en suivant toujours l'enfant le plus récent. */
export function deepestLeaf(index: TreeIndex, id: string): string {
  let cur = id;
  const seen = new Set<string>([cur]);
  for (;;) {
    const kids = index.children.get(cur);
    const last = kids?.[kids.length - 1];
    if (!last || seen.has(last.id)) return cur;
    seen.add(last.id);
    cur = last.id;
  }
}

/** Feuille par défaut : la plus profonde sous la racine la plus récente. */
export function defaultLeaf(index: TreeIndex): string | null {
  const roots = index.children.get(null);
  const last = roots?.[roots.length - 1];
  return last ? deepestLeaf(index, last.id) : null;
}

/** Branche affichée : `activeLeafId` s'il existe, sinon la branche par défaut. */
export function activePath(
  messages: readonly MessageNode[],
  activeLeafId: string | null,
): MessageNode[] {
  const index = buildIndex(messages);
  const leaf =
    activeLeafId !== null && index.byId.has(activeLeafId) ? activeLeafId : defaultLeaf(index);
  return leaf === null ? [] : pathTo(index, leaf);
}

export function siblingsOf(index: TreeIndex, id: string): MessageNode[] {
  const node = index.byId.get(id);
  if (!node) return [];
  const key = node.parentId !== null && index.byId.has(node.parentId) ? node.parentId : null;
  return index.children.get(key) ?? [node];
}

/** Position (0-based) d'un message parmi ses frères, et nombre de frères. */
export function siblingPosition(index: TreeIndex, id: string): { index: number; count: number } {
  const sibs = siblingsOf(index, id);
  return { index: Math.max(0, sibs.findIndex((s) => s.id === id)), count: sibs.length };
}

/**
 * Passe au frère `delta` (-1 / +1) du message `id` et renvoie la nouvelle
 * feuille active (feuille la plus profonde du frère), ou null hors limites.
 */
export function switchSibling(index: TreeIndex, id: string, delta: number): string | null {
  const sibs = siblingsOf(index, id);
  const pos = sibs.findIndex((s) => s.id === id);
  const target = sibs[pos + delta];
  if (pos < 0 || !target) return null;
  return deepestLeaf(index, target.id);
}
