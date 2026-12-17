import { TASK_KINDS } from "@felsmata/rhythm";
import { z } from "zod";
import { titleKey } from "./call-context";
import { HttpError } from "./http";
import type { NodeRow, TaskWithTree } from "./models";

// fm_replace_task_tree の件数と sync_task_tree の深さ。タスク自体は深さ 0。
export const TREE_LIMITS = { depth: 4, actions: 40, nodes: 60 } as const;

const generatedNode = z.strictObject({
  key: z.string(),
  parentKey: z.string().nullable(),
  title: z.string(),
  isAction: z.boolean(),
  doneCriteria: z.string().nullable(),
  phaseKey: z.string().nullable(),
});
type GeneratedNode = z.infer<typeof generatedNode>;

export const treeOutput = z.strictObject({
  kind: z.enum(TASK_KINDS).nullable(),
  goal: z.string(),
  nodes: generatedNode.array(),
});

const nodeKey = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/);
export const checkedTree = treeOutput.extend({
  goal: z.string().trim().min(1).max(200),
  nodes: generatedNode.extend({
    key: nodeKey,
    parentKey: nodeKey.nullable(),
    title: z.string().trim().min(1).max(120),
    doneCriteria: z.string().trim().min(1).max(400).nullable(),
    phaseKey: z.string().trim().nullable(),
  }).array().min(1).max(TREE_LIMITS.nodes),
});

const duration = /(?:\d+(?:\.\d+)?|[一二三四五六七八九十百]+)(?:秒|分|時間)(?:半|間)?(?:程度|ほど|くらい|ぐらい|以内)?(?:[。.!?]?$|[)\]】]|で(?!す|ある)|[か掛]けて|[か掛]かる|読む|書く|作業する|練習する)/u;
const estimate = /(?:所要時間|目安時間|見積もり)[:=]?約?[0-9一二三四五六七八九十百]/u;
const englishDuration = /\bfor\s+\d+(?:\.\d+)?\s*(?:mins?|minutes?|hours?|hrs?|seconds?)\b|\d+(?:\.\d+)?\s*(?:[hm]|mins?|minutes?|hours?|hrs?|seconds?)\s*(?:[.)\]】]|$)/iu;
const slice = /(?:\(\s*\d+\s*[\/⁄]\s*\d+\s*\)|(?:その|パート|\bpart)\s*[0-9一二三四五六七八九十]+\s*\)?)[。.!]?$/iu;
const sizeLabel = /(?:大きさ|サイズ|作業量|粒度|size)[:=](?:小|中|大|[sml]|small|medium|large)/iu;

function healthAdvice(text: string) {
  const diagnosis = /(?:と|を)診断(?:する|した|できる)|(?:病気|疾患|症候群|うつ病|風邪|睡眠障害)(?:です|だと|に違いない)/u;
  const treatment = /(?:薬|錠剤)を?(?:処方|服用|飲む|飲んで)|(?:治療|処方)(?:する|が必要|を行う)/u;
  const effect = /(?:治る|治す|治せる|予防できる|に効く|必ず改善|治療効果がある|症状が改善する)(?!か)/u;
  const advice = /(?:受診|通院|服薬|治療|休養|睡眠|運動|水分補給|休息|休む|休んで|休み|寝る|寝て|水を飲む|水を飲んで)(?:を|し|する|した|して|することを|をとる|をとって)?(?:勧め|すすめ|推奨|べき|ましょう|ください|必要|方がいい)/u;
  const condition = /(?:寝不足|睡眠不足|体調不良|疲労|発熱|頭痛|体調が悪い|調子が悪い)(?:だ?から|な?ので|のため|が原因|により|なら)/u;
  return diagnosis.test(text) || treatment.test(text) || effect.test(text) || advice.test(text) || condition.test(text);
}

export function validNodeText(value: string): boolean {
  const normalized = value.normalize("NFKC").replace(/\p{Cf}/gu, "").trim();
  const text = normalized.replace(/\s/gu, "");
  return text.length > 0 && !/[\p{Cc}\p{Cs}]/u.test(value) && !healthAdvice(text)
    && !duration.test(text) && !estimate.test(text) && !englishDuration.test(normalized) && !slice.test(normalized) && !sizeLabel.test(text);
}

export function validCriteria(value: string): boolean {
  const sentences = value.replace(/\b(?:no|dr|mr|mrs|ms|prof|e\.g|i\.e)\.(?=\s)/giu, "");
  return validNodeText(value) && !/[。？！!?]\s*\S|\.\s+\S/u.test(sentences);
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
