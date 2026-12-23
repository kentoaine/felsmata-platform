import { ACTION_PLACES, actionMinutes, AI_ASSISTS, TASK_KINDS, type Demand } from "@felsmata/rhythm";
import { z } from "zod";
import { minutesFromPhases, type PhaseEstimates } from "./action-works";
import { titleKey } from "./call-context";
import { HttpError } from "./http";
import type { ActionSize, NodeRow, TaskWithTree } from "./models";

// fm_replace_task_tree の件数と sync_task_tree の深さ。タスク自体は深さ 0。
export const TREE_LIMITS = { depth: 4, actions: 40, nodes: 60 } as const;

const generatedWork = z.strictObject({
  minutes: z.number(),
  cognitive: z.number(),
  physical: z.number(),
  emotional: z.number(),
  splittable: z.boolean(),
  aiAssist: z.enum(AI_ASSISTS),
  place: z.enum(ACTION_PLACES).nullable(),
});

const generatedNode = z.strictObject({
  key: z.string(),
  parentKey: z.string().nullable(),
  title: z.string(),
  isAction: z.boolean(),
  doneCriteria: z.string().nullable(),
  phaseKey: z.string().nullable(),
  work: generatedWork.nullable(),
});
type GeneratedNode = z.infer<typeof generatedNode>;

export const generatedQuestion = z.strictObject({ text: z.string(), options: z.string().array() });

export const treeOutput = z.strictObject({
  kind: z.enum(TASK_KINDS).nullable(),
  goal: z.string(),
  nodes: generatedNode.array(),
  questions: generatedQuestion.array(),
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
  }).array().max(TREE_LIMITS.nodes),
});

const duration = /(?:\d+(?:\.\d+)?|[一二三四五六七八九十百]+)(?:秒|分|時間)(?:半|間)?/gu;
const estimateLabel = /(?:所要時間|目安時間|見積もり)[:=]?約?[0-9一二三四五六七八九十百]/u;
const estimateSuffix = /^(?:程度|ほど|くらい|ぐらい|以内)?(?:[。.!?]?$|[)\]】]|で(?!す|ある)|以内に|を目安に|[か掛]けて|[か掛]かる|読む|書く|作業する|練習する)/u;
const englishDuration = /\bfor\s+\d+(?:\.\d+)?\s*(?:mins?|minutes?|hours?|hrs?|seconds?)\b|\d+(?:\.\d+)?\s*(?:[hm]|mins?|minutes?|hours?|hrs?|seconds?)\s*(?:[.)\]】]|$)/iu;
const slice = /(?:\(\s*\d+\s*[\/⁄]\s*\d+\s*\)|(?:その|パート|\bpart)\s*[0-9一二三四五六七八九十]+\s*\)?)[。.!]?$/iu;
const sizeLabel = /(?:大きさ|サイズ|作業量|粒度|size)[:=](?:小|中|大|[sml]|small|medium|large)/iu;

function hasEstimate(text: string) {
  if (estimateLabel.test(text)) return true;
  for (const match of text.matchAll(duration)) {
    const rest = text.slice(match.index + match[0].length);
    if (match[0] === "十分" && !/^(?:[か掛]けて|[か掛]かる|[)\]】])/u.test(rest)) continue;
    if (estimateSuffix.test(rest)) return true;
  }
  return false;
}

export function healthAdvice(text: string, normalized: string) {
  const diagnosis = /と診断(?:する|した|できる)|(?:病気|疾患|症候群|うつ病|風邪|糖尿病|高血圧|睡眠障害)(?:です|だ(?:[。!]|$|と)|に違いない|を診断)/u;
  const treatment = /(?:薬|錠剤)を?(?:処方|服用|飲む|飲んで|飲みましょう)|(?:治療|処方)(?:する|が必要|を行う)/u;
  const effect = /(?:治る|治す|治せる|予防できる|に効く|治療効果がある|(?:体調|症状|病気|痛み)が(?:必ず)?改善する)(?!か)/u;
  const advice = /(?:受診|通院|服薬|服用|治療|休養|睡眠|運動|水分補給|水分|休息|休む|休んで|休み|寝る|寝て|水を飲む|水を飲んで|医師に相談)(?:を|し|する|した|して|することを|を[と取摂]る|を[と取摂]って)?(?:勧め|おすすめ|すすめ|推奨|べき|ましょう|ください|が必要|方がいい)/u;
  const condition = /(?:寝不足|睡眠不足|体調不良|疲労|発熱|頭痛|体調が悪い|調子が悪い)(?:だ?から|な?ので|のため|が原因|により|なら)/u;
  const englishAdvice = /\b(?:you (?:should|must|need to) (?:take (?:your )?(?:medicine|medication)|see a doctor|rest|sleep|exercise)|this (?:will|can) (?:cure|treat|prevent) (?:your |the )?(?:illness|disease|symptoms|pain))\b/iu;
  return diagnosis.test(text) || treatment.test(text) || effect.test(text) || advice.test(text)
    || condition.test(text) || englishAdvice.test(normalized);
}

export function validNodeText(value: string): boolean {
  const normalized = value.normalize("NFKC").replace(/\p{Cf}/gu, "").trim();
  const text = normalized.replace(/\s/gu, "");
  return text.length > 0 && !/[\p{Cc}\p{Cs}]/u.test(value) && !healthAdvice(text, normalized)
    && !hasEstimate(text) && !englishDuration.test(normalized) && !slice.test(normalized) && !sizeLabel.test(text);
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

type FixedNode = Pick<GeneratedNode, "key" | "parentKey" | "title" | "isAction"> & { done: boolean };

function validate(nodes: GeneratedNode[], phases: PhaseEstimates, fixed: FixedNode[]) {
  const all = [...nodes, ...fixed];
  const byKey = new Map(all.map(node => [node.key, node]));
  if (byKey.size !== all.length || nodes.filter(node => node.isAction).length > TREE_LIMITS.actions) invalid();
  for (const node of nodes) {
    if (node.isAction !== (node.doneCriteria === null)) invalid();
    if (!validNodeText(node.title) || (node.doneCriteria !== null && !validCriteria(node.doneCriteria))) invalid();
    if (node.phaseKey !== null && (node.isAction || !phases.has(node.phaseKey))) invalid();
    let current: GeneratedNode | FixedNode = node;
    const path = new Set<string>();
    while (current.parentKey !== null) {
      path.add(current.key);
      const parent = byKey.get(current.parentKey);
      if (!parent || parent.isAction || path.has(parent.key) || path.size >= TREE_LIMITS.depth) invalid();
      current = parent;
    }
  }
}

export function retainedNodes(existing: NodeRow[]) {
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
  const rows = existing.filter(n => retained.has(n.id));
  const keys = new Map<string, string>();
  const fixed: FixedNode[] = [];
  function visit(parentId: string | null, parentKey: string | null) {
    for (const node of rows) {
      if (node.parent_id !== parentId || !node.title.replace(/\p{Cf}/gu, "").trim()) continue;
      const key = "fixed_" + String(keys.size + 1);
      keys.set(node.id, key);
      fixed.push({ key, parentKey, title: node.title, isAction: node.is_action, done: node.done_at !== null });
      if (!node.is_action) visit(node.id, key);
    }
  }
  visit(null, null);
  return { rows, keys, fixed };
}

type Parent = { parent_key: string | null; parent_id: string | null };
interface NewNode extends Parent, Partial<ActionSize> {
  key: string;
  title: string;
  is_action: boolean;
  done_criteria: string | null;
  phase_key: string | null;
}

const demandLevel = (value: number): Demand => value < 1.5 ? 1 : value < 2.5 ? 2 : 3;

/** モデルの見積もりを保存できる範囲に収める。0以下の分数は無いものとして扱う。 */
function sizeOf(work: z.infer<typeof generatedWork>): ActionSize {
  const minutes = work.minutes > 0 ? actionMinutes(work.minutes) : null;
  return {
    minutes, minutes_source: minutes === null ? null : "llm",
    demand_cognitive: demandLevel(work.cognitive), demand_physical: demandLevel(work.physical), demand_emotional: demandLevel(work.emotional),
    splittable: work.splittable, ai_assist: work.aiAssist, place: work.place,
  };
}

/** 工程の合計が工程表から大きく外れたら、新しい行動の分数だけを工程表に合わせる。残す行動の分数は変えない。 */
function fitToPhases(add: NewNode[], kept: NodeRow[], phases: PhaseEstimates): NewNode[] {
  const added = add.map(node => ({
    ...node, id: node.key, parent_id: node.parent_key ?? node.parent_id, minutes: node.minutes ?? null,
  }));
  const shared = minutesFromPhases([...kept, ...added], phases);
  return add.map(node => {
    const minutes = shared.get(node.key);
    return minutes === undefined ? node : { ...node, minutes, minutes_source: "table" };
  });
}

/** 新しい子の指定がない確定済みゴールの配下は、元の ID のまま残す。 */
export function keptAfterReplacement(existing: NodeRow[], retained: NodeRow[], additions: Pick<Parent, "parent_id">[]) {
  const replaced = new Set(additions.map(n => n.parent_id));
  const keep = new Set(retained);
  for (const node of keep) {
    if (node.is_action || replaced.has(node.id)) continue;
    for (const child of existing) if (child.parent_id === node.id) keep.add(child);
  }
  return keep;
}

export function prepareTree(
  result: z.infer<typeof treeOutput>, phases: PhaseEstimates, task: TaskWithTree, retained: ReturnType<typeof retainedNodes>,
) {
  if (!validCriteria(result.goal)) invalid();
  validate(result.nodes, phases, retained.fixed);
  const parents = new Set(result.nodes.map(node => node.parentKey));
  const add: NewNode[] = [];
  function append(parentKeys: Set<string | null>, parent: Parent) {
    const siblings = retained.rows.filter(n => parent.parent_key === null && n.parent_id === parent.parent_id && retained.keys.has(n.id));
    const groups = new Map<string, GeneratedNode[]>();
    for (const node of result.nodes) {
      if (!parentKeys.has(node.parentKey)) continue;
      const name = siblingKey(node.title);
      const group = groups.get(name);
      if (group) group.push(node);
      else groups.set(name, [node]);
    }
    const children = new Map<string, Set<string>>();
    for (const sibling of siblings) {
      const key = retained.keys.get(sibling.id);
      if (key && !sibling.is_action) children.set(sibling.id, new Set([key]));
    }
    for (const [name, group] of groups) {
      const node = group[0];
      if (!node || group.some(n => n.isAction !== node.isAction || n.phaseKey !== node.phaseKey)) invalid();
      let kept = siblings.find(n => siblingKey(n.title) === name);
      if (!kept && node.phaseKey && task.kind === result.kind) {
        const phase = siblings.filter(n => !n.is_action && n.phase_key === node.phaseKey);
        if (phase.length === 1) kept = phase[0];
      }
      if (kept) {
        if (node.isAction !== kept.is_action) invalid();
        for (const member of group) children.get(kept.id)?.add(member.key);
        continue;
      }
      if (!node.isAction && !group.some(member => parents.has(member.key))) invalid();
      add.push({
        ...parent, key: node.key, title: node.title, is_action: node.isAction,
        done_criteria: node.doneCriteria, phase_key: node.phaseKey,
        ...(node.isAction && node.work ? sizeOf(node.work) : {}),
      });
      if (!node.isAction) append(new Set(group.map(n => n.key)), { parent_key: node.key, parent_id: null });
    }
    for (const [id, keys] of children) append(keys, { parent_key: null, parent_id: id });
  }
  append(new Set([null]), { parent_key: null, parent_id: null });
  const kept = [...keptAfterReplacement(task.fm_task_nodes, retained.rows, add)];
  if (!add.length) {
    if (!kept.some(n => n.is_action && !n.done_at)) invalid();
    return add;
  }
  const count = [...kept, ...add];
  if (count.length > TREE_LIMITS.nodes || count.filter(n => n.is_action).length > TREE_LIMITS.actions) invalid();
  if (!add.some(n => n.is_action)) invalid();
  return fitToPhases(add, kept, phases);
}
