import { TASK_KINDS } from "@felsmata/rhythm";
import { z } from "zod";
import { titleKey } from "./call-context";
import { HttpError } from "./http";
import { suitableMemory } from "./life-context";
import type { NodeRow, TaskWithTree } from "./models";

// fm_replace_task_tree の件数と sync_task_tree の深さ。タスク自体は深さ 0。
export const TREE_LIMITS = { depth: 4, actions: 40, nodes: 60 } as const;

const nodeKey = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const generatedNode = z.strictObject({
  key: nodeKey,
  parentKey: nodeKey.nullable(),
  title: z.string().trim().min(1).max(120),
  isAction: z.boolean(),
  doneCriteria: z.string().trim().min(1).max(400).nullable(),
  phaseKey: z.string().nullable(),
});
type GeneratedNode = z.infer<typeof generatedNode>;

export const treeOutput = z.strictObject({
  kind: z.enum(TASK_KINDS).nullable(),
  goal: z.string().trim().min(1).max(200),
  nodes: generatedNode.array().min(1).max(TREE_LIMITS.nodes),
});

export function safeTaskText(value: string): boolean {
  const normalized = value.normalize("NFKC").replace(/\p{Cf}/gu, "").toLowerCase();
  const text = normalized.replace(/\s/gu, "");
  return suitableMemory(normalized)
    && !/コンディション|体力|寝[つ付]|寝てない|調子が|体重|血中酸素|受診|処方|治る|効く|治す|予防でき|必ず改善/u.test(text)
    && !/sleep|fatigue|heart_?rate|easetoday|health|blood_?pressure|recovery_?score|condition_?(?:score|level)/u.test(text);
}

const duration = /(?:[0-9一二三四五六七八九十百半]+(?:[.][0-9]+)?\s*(?:秒|分(?!析|類|割|野|岐|解|布|散|配|子|母)|時間|[hm]\b|mins?\b|minutes?\b|hours?\b)|所要時間|目安時間)/iu;
const slice = /(?:\d+[\/⁄]\d+|その[0-9一二三四五六七八九十]+|(?:part|パート)\d+)/iu;
const sizeLabel = /(?:大きさ|サイズ|作業量|粒度|size)[:=](?:小|中|大|[sml]|small|medium|large)/iu;

export function validNodeText(value: string): boolean {
  const normalized = value.normalize("NFKC").replace(/\p{Cf}/gu, "");
  const text = normalized.replace(/\s/gu, "");
  return text.length > 0 && safeTaskText(value) && !/[\p{Cc}\p{Cs}]/u.test(value)
    && !duration.test(normalized) && !duration.test(text) && !slice.test(text) && !sizeLabel.test(text);
}

export function validCriteria(value: string): boolean {
  return validNodeText(value) && !/[。？！!?]\s*\S|\.\s+\S/u.test(value);
}

export function initialActionTitle(title: string): string {
  return validNodeText(title) ? title : "作業内容を確認する";
}

export function siblingKey(title: string): string {
  return titleKey(title).toLowerCase();
}

function invalid(): never {
  throw new HttpError(502, "model_output_invalid");
}

function validate(nodes: GeneratedNode[], phaseKeys: ReadonlySet<string>) {
  const byKey = new Map(nodes.map(node => [node.key, node]));
  const parents = new Set(nodes.map(node => node.parentKey));
  if (byKey.size !== nodes.length || nodes.filter(node => node.isAction).length > TREE_LIMITS.actions) invalid();
  for (const node of nodes) {
    if (node.isAction === parents.has(node.key) || node.isAction !== (node.doneCriteria === null)) invalid();
    if (!validNodeText(node.title) || (node.doneCriteria !== null && !validCriteria(node.doneCriteria))) invalid();
    if (node.phaseKey !== null && (node.isAction || !phaseKeys.has(node.phaseKey))) invalid();
    let current = node;
    const path = new Set<string>();
    while (current.parentKey !== null) {
      path.add(current.key);
      const parent = byKey.get(current.parentKey);
      if (!parent || path.has(parent.key) || path.size >= TREE_LIMITS.depth) invalid();
      current = parent;
    }
  }
}

function retainedNodes(existing: NodeRow[]) {
  const byId = new Map(existing.map(node => [node.id, node]));
  const retained = new Map<string, NodeRow>();
  for (const node of existing) {
    if (node.origin !== "user" && !(node.is_action && node.done_at !== null)) continue;
    let parent: NodeRow | undefined = node;
    while (parent && !retained.has(parent.id)) {
      retained.set(parent.id, parent);
      parent = parent.parent_id ? byId.get(parent.parent_id) : undefined;
    }
  }
  return [...retained.values()];
}

type Parent = { parent_key: string | null; parent_id: string | null };
interface NewNode extends Parent {
  key: string;
  title: string;
  is_action: boolean;
  done_criteria: string | null;
  phase_key: string | null;
}

/** 残す節の本文や UUID はモデルへ送らない。兄弟の重複をまとめ、子を残したゴールにつなぎ直す。 */
export function prepareTree(result: z.infer<typeof treeOutput>, phaseKeys: ReadonlySet<string>, task: TaskWithTree) {
  if (!validCriteria(result.goal)) invalid();
  validate(result.nodes, phaseKeys);
  const retained = retainedNodes(task.fm_task_nodes);
  const add: NewNode[] = [];
  function append(parentKeys: Set<string | null>, parent: Parent) {
    const siblings = retained.filter(n => parent.parent_key === null && n.parent_id === parent.parent_id);
    const groups = new Map<string, GeneratedNode[]>();
    for (const node of result.nodes) {
      if (!parentKeys.has(node.parentKey)) continue;
      const name = siblingKey(node.title);
      const group = groups.get(name);
      if (group) group.push(node);
      else groups.set(name, [node]);
    }
    const matched = new Set<string>();
    for (const [name, group] of groups) {
      const node = group[0];
      if (!node || group.some(n => n.isAction !== node.isAction || n.phaseKey !== node.phaseKey)) invalid();
      let kept = siblings.find(n => siblingKey(n.title) === name);
      if (!kept && node.phaseKey && task.kind === result.kind) {
        const phase = siblings.filter(n => !n.is_action && n.phase_key === node.phaseKey);
        if (phase.length === 1) kept = phase[0];
      }
      if (kept) {
        if (node.isAction !== kept.is_action || matched.has(kept.id)) invalid();
        matched.add(kept.id);
      }
      if (!kept) {
        add.push({
          ...parent, key: node.key, title: node.title, is_action: node.isAction,
          done_criteria: node.doneCriteria, phase_key: node.phaseKey,
        });
      }
      if (!node.isAction) append(new Set(group.map(n => n.key)), {
        parent_key: kept ? null : node.key, parent_id: kept?.id ?? null,
      });
    }
  }
  append(new Set([null]), { parent_key: null, parent_id: null });
  const count = [...retained, ...add];
  if (count.length > TREE_LIMITS.nodes || count.filter(n => n.is_action).length > TREE_LIMITS.actions) invalid();
  const parents = new Set(count.map(n => n.parent_id));
  if (retained.some(n => !n.is_action && !parents.has(n.id))) invalid();
  if (!add.some(n => n.is_action) && (add.length > 0 || retained.length !== task.fm_task_nodes.length)) invalid();
  return add;
}
