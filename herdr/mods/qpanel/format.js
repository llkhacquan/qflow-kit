export const TABS = [["qboard", "board"], ["files", "files"], ["changes", "changes"]];

export function stackActive(tree, id) {
  if (Array.isArray(tree)) {
    for (const n of tree) {
      const hit = stackActive(n, id);
      if (hit) return hit;
    }
    return null;
  }
  if (!tree || typeof tree !== "object") return null;
  if (tree.id === id) return tree.active ?? tree.children?.[0]?.id ?? null;
  return stackActive(tree.children ?? [], id);
}
