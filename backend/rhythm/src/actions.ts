import { MINUTE } from "./time.js";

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

interface ActionCandidate {
  taskId: string;
  plannedAt: number | null;
  dueAt: number | null;
  start?: number;
}

/** タスク内は深さ優先の先頭だけ。近い約束を優先し、ほかは今日の配置順、同じ時刻は締切順。 */
export function nextAction<T extends ActionCandidate>(actions: readonly T[], now: number): T | undefined {
  const first = new Map<string, T>();
  for (const action of actions) if (!first.has(action.taskId)) first.set(action.taskId, action);
  const distance = ({ plannedAt }: T) =>
    plannedAt !== null && plannedAt >= now - 60 * MINUTE && plannedAt <= now + 30 * MINUTE
      ? Math.abs(plannedAt - now) : Infinity;
  return [...first.values()].sort((a, b) => distance(a) - distance(b)
    || (a.start ?? Infinity) - (b.start ?? Infinity)
    || (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity)
    || a.taskId.localeCompare(b.taskId, "en"))[0];
}
