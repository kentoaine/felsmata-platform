interface TreeNode {
  id: string;
  parent_id: string | null;
  is_action: boolean;
  done_at: string | null;
  archived_at?: string | null;
  position: number;
}

/** 兄弟の同順位は木の保存・旧版への投影と同じく ID 順。退避した枝には入らない。 */
export function pendingActions<T extends TreeNode>(nodes: readonly T[]): T[] {
  const children = new Map<string | null, T[]>();
  for (const node of nodes) {
    if (node.archived_at) continue;
    const siblings = children.get(node.parent_id) ?? [];
    siblings.push(node);
    children.set(node.parent_id, siblings);
  }
  const actions: T[] = [];
  function visit(parent: string | null) {
    const siblings = children.get(parent) ?? [];
    siblings.sort((a, b) => a.position - b.position || a.id.localeCompare(b.id, "en"));
    for (const node of siblings) {
      if (!node.is_action) visit(node.id);
      else if (node.done_at === null) actions.push(node);
    }
  }
  visit(null);
  return actions;
}
