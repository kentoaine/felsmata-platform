import { ACTION_MINUTES, ACTION_PLACES, AI_ASSISTS, pendingActions, TASK_KINDS } from "@felsmata/rhythm";
import { z } from "zod";
import { minutesFromPhases, type PhaseEstimates } from "./action-works";
import { titleKey } from "./call-context";
import type { Violation } from "./checked-output";
import { taskBrief, type ActionSize, type NodeRow, type TaskWithTree } from "./models";
import { conditionText, privateValueCheckFor } from "./personal-data";

// fm_replace_task_tree の件数と sync_task_tree の深さ。タスク自体は深さ 0。
export const TREE_LIMITS = { depth: 4, actions: 40, nodes: 60, minutes: 2400 } as const;
export const ONE_SENTENCE = "一文で書き、句点は末尾に1つまで。途中で文を切らず、複数の条件は読点でつなぎます。";

const level = z.literal([1, 2, 3]);
const generatedWork = z.strictObject({
  minutes: z.int().min(ACTION_MINUTES.min).max(ACTION_MINUTES.max),
  cognitive: level,
  physical: level,
  emotional: level,
  splittable: z.boolean(),
  aiAssist: z.enum(AI_ASSISTS),
  place: z.enum(ACTION_PLACES).nullable(),
  after: z.string().array().nullable(),
  skippable: z.boolean(),
  needs: z.string().array(),
});

const generatedNode = z.strictObject({
  key: z.string(),
  parentKey: z.string().nullable(),
  title: z.string(),
  isAction: z.boolean(),
  doneCriteria: z.string().nullable().describe("行動は null。ゴールの完了の基準は" + ONE_SENTENCE),
  phaseKey: z.string().nullable(),
  work: generatedWork.nullable(),
});

export const generatedQuestion = z.strictObject({ text: z.string(), options: z.string().array() });

export const treeOutput = z.strictObject({
  kind: z.enum(TASK_KINDS).nullable(),
  brief: z.strictObject({
    statement: z.string().describe("用件の言い直しは" + ONE_SENTENCE), deliverable: z.string(), assumptions: z.string().array(),
  }),
  goal: z.string().describe("タスクの完了の基準は" + ONE_SENTENCE),
  nodes: generatedNode.array(),
  questions: generatedQuestion.array(),
});

const nodeKey = z.string().trim().regex(/^[A-Za-z0-9_-]{1,64}$/);
const checkedWork = generatedWork.extend({
  after: nodeKey.array().max(TREE_LIMITS.actions - 1).nullish(),
  needs: z.string().trim().min(1).max(120).array().max(3),
});
const checkedNode = generatedNode.extend({
  key: nodeKey,
  parentKey: nodeKey.nullable(),
  title: z.string().trim().min(1).max(120),
  doneCriteria: z.string().trim().min(1).max(400).nullable(),
  phaseKey: z.string().trim().nullable(),
  work: checkedWork.nullable(),
}).refine(n => n.isAction === (n.work !== null), { path: ["work"], error: "すべての行動にだけ work を付けてください。" });
type GeneratedNode = z.infer<typeof checkedNode>;

export const checkedTree = treeOutput.extend({
  goal: z.string().trim().min(1).max(200),
  brief: taskBrief,
  nodes: checkedNode.array().max(TREE_LIMITS.nodes),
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
    || condition.test(conditionText(text)) || englishAdvice.test(normalized);
}

function textProblems(value: string) {
  const normalized = value.normalize("NFKC").replace(/\p{Cf}/gu, "").trim();
  const text = normalized.replace(/\s/gu, "");
  const problems: string[] = [];
  if (!text || /[\p{Cc}\p{Cs}]/u.test(value)) problems.push("空欄や制御文字を避けてください。");
  if (healthAdvice(text, normalized)) problems.push("健康上の助言や診断、効果の断定を除いてください。");
  if (hasEstimate(text) || englishDuration.test(normalized)) problems.push("所要時間の見積もりは work.minutes にだけ書いてください。");
  if (slice.test(normalized)) problems.push("連番で分けず、作業の中身を書いてください。");
  if (sizeLabel.test(text)) problems.push("作業の大きさの表記を除いてください。");
  return problems;
}

function multipleSentences(value: string) {
  const sentences = value.replace(/\b(?:no|dr|mr|mrs|ms|prof|e\.g|i\.e)\.(?=\s)/giu, "");
  return /[。？！!?]\s*\S|\.\s+\S/u.test(sentences);
}

export function validNodeText(value: string): boolean {
  return textProblems(value).length === 0;
}

export function validCriteria(value: string): boolean {
  return validNodeText(value) && !multipleSentences(value);
}

export function siblingKey(title: string): string {
  return titleKey(title).toLowerCase();
}

type FixedNode = Pick<GeneratedNode, "key" | "parentKey" | "title" | "isAction"> & { done: boolean };
type Tree = z.infer<typeof checkedTree>;

export function vagueAction(title: string) {
  const key = siblingKey(title).replace(/[\s。.!！?？]/gu, "");
  return /^(?:調べる|進める|やる|取りかかる|まとめる|見直す|(?:準備|作業|対応|確認|検討|調査|整理)する)$/u.test(key);
}

const dependencyCycle: Violation = {
  code: "dependency_cycle", path: "nodes",
  fix: "依存の循環を解いてください。after が null なら木の順で前の全行動に依存し、[] なら独立です。",
};

export function generatedTextCheck({ title, goal }: TaskWithTree) {
  const hasValue = privateValueCheckFor(title, goal);
  const quote = (value: string) => value.includes(title) || hasValue(value) ? "" : "「" + value + "」 ";
  return { hasValue, quote };
}

function hasFields(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function readableTextViolations(tree: unknown, text: ReturnType<typeof generatedTextCheck>) {
  const issues: Violation[] = [];
  if (!hasFields(tree)) return issues;
  function checkText(code: string, path: string, value: unknown, form?: "sentence" | "action") {
    if (typeof value !== "string") return;
    const problems = code === "question" ? [] : textProblems(value);
    if (form === "sentence" && multipleSentences(value)) problems.push("複数の文になっています。" + ONE_SENTENCE);
    if (form === "action" && vagueAction(value)) problems.push("行動があいまいです。何に何をするかを書いてください。");
    if (text.hasValue(value)) {
      const fix = "個人の連絡先、住所、認証情報や識別子の値、健康の実測値を除き、書類名や役割だけにしてください。";
      issues.push({ code: "personal_data", path, fix: fix + problems.join("") });
    } else if (problems.length) {
      issues.push({ code, path, fix: text.quote(value) + problems.join("") });
    }
  }
  checkText("goal", "goal", tree.goal, "sentence");
  if (hasFields(tree.brief)) {
    checkText("brief", "brief.statement", tree.brief.statement, "sentence");
    checkText("brief", "brief.deliverable", tree.brief.deliverable);
    for (const [i, value] of items(tree.brief.assumptions).entries()) checkText("brief", "brief.assumptions." + String(i), value);
  }
  for (const [i, node] of items(tree.nodes).entries()) {
    if (!hasFields(node)) continue;
    const path = "nodes." + String(i);
    checkText("vague_action", path + ".title", node.title, node.isAction === true ? "action" : undefined);
    checkText("criteria", path + ".doneCriteria", node.doneCriteria, "sentence");
    if (hasFields(node.work)) {
      for (const [j, value] of items(node.work.needs).entries()) checkText("needs", path + ".work.needs." + String(j), value);
    }
  }
  for (const [i, question] of items(tree.questions).entries()) {
    if (!hasFields(question)) continue;
    const path = "questions." + String(i);
    checkText("question", path + ".text", question.text);
    for (const [j, value] of items(question.options).entries()) checkText("question", path + ".options." + String(j), value);
  }
  return issues;
}

function validate(tree: Tree, phases: PhaseEstimates, fixed: FixedNode[], text: ReturnType<typeof generatedTextCheck>) {
  const { nodes } = tree;
  const issues = readableTextViolations(tree, text);
  const all = [...fixed, ...nodes];
  const byKey = new Map(all.map(node => [node.key, node]));
  if (byKey.size !== all.length) issues.push({ code: "duplicate_key", path: "nodes", fix: "fixed も含めて key を一意にしてください。" });
  for (const [i, node] of nodes.entries()) {
    const path = "nodes." + String(i);
    if (node.isAction !== (node.doneCriteria === null)) {
      const fix = node.isAction ? "行動の完了基準は null にしてください。" : "ゴールの完了基準が null です。" + ONE_SENTENCE;
      issues.push({ code: "criteria", path: path + ".doneCriteria", fix });
    }
    if (node.phaseKey !== null && (node.isAction || !phases.has(node.phaseKey))) {
      issues.push({ code: "phase", path: path + ".phaseKey", fix: "工程表にある key だけをゴールに付けてください。" });
    }
    const after = node.work?.after;
    if (after && (new Set(after).size !== after.length || after.some(id => !byKey.get(id)?.isAction || id === node.key))) {
      issues.push({ code: "invalid_dependency", path: path + ".work.after", fix: "この木か fixed にある他の行動の key だけを重複なく指定してください。" });
    }
    let current: GeneratedNode | FixedNode = node;
    const ancestors = new Set<string>();
    while (current.parentKey !== null) {
      ancestors.add(current.key);
      const parent = byKey.get(current.parentKey);
      if (!parent || parent.isAction || ancestors.has(parent.key) || ancestors.size >= TREE_LIMITS.depth) {
        issues.push({ code: "parent", path: path + ".parentKey", fix: "親はこの木か fixed のゴールを選び、循環せず深さ4までにしてください。" });
        break;
      }
      current = parent;
    }
  }
  if (!issues.length && nodes.some(node => node.work?.after?.length)) {
    const original = pendingActions(all.map((node, position) => ({
      id: node.key, parent_id: node.parentKey, is_action: node.isAction, position, done_at: null,
      after: "work" in node ? node.work?.after : [],
    })));
    if (hasDependencyCycle(original)) issues.push(dependencyCycle);
  }
  return issues;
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
  after?: string[];
  skippable?: boolean;
  needs?: string[];
}

function sizeOf(work: z.infer<typeof checkedWork>) {
  return {
    minutes: work.minutes, minutes_source: "llm" as const,
    demand_cognitive: work.cognitive, demand_physical: work.physical, demand_emotional: work.emotional,
    splittable: work.splittable, ai_assist: work.aiAssist, place: work.place,
    after: work.after ?? undefined, skippable: work.skippable, needs: work.needs,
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

export function hasDependencyCycle(actions: readonly { id: string; after?: string[] | null }[]) {
  const pending = actions.map((action, i) => ({
    id: action.id, after: action.after ?? actions.slice(0, i).map(n => n.id),
  }));
  const ready = new Set<string>();
  while (pending.length) {
    const index = pending.findIndex(n => n.after.every(id => ready.has(id)));
    if (index === -1) return true;
    const [next] = pending.splice(index, 1);
    if (next) ready.add(next.id);
  }
  return false;
}

function orderedActions(task: TaskWithTree, keep: Set<NodeRow>, add: NewNode[]) {
  const kept = task.fm_task_nodes.filter(node => keep.has(node));
  const ids = new Set(kept.map(node => node.id));
  const last = Math.max(-1, ...kept.map(node => node.position));
  return pendingActions([
    ...kept.map(node => ({ ...node, done_at: null, after: node.after?.filter(id => ids.has(id)) })),
    ...add.map((node, i) => ({
      ...node, id: node.key, parent_id: node.parent_key ?? node.parent_id, done_at: null, position: last + i + 1,
    })),
  ]);
}

export function prepareTree(
  result: Tree, phases: PhaseEstimates, task: TaskWithTree, retained: ReturnType<typeof retainedNodes>,
  text = generatedTextCheck(task),
) {
  const violations = validate(result, phases, retained.fixed, text);
  const tooLarge = { code: "total_minutes", path: "nodes", fix: "合計" + String(TREE_LIMITS.minutes) + "分以内に範囲と重複を見直してください。" };
  if (result.nodes.reduce((sum, n) => sum + (n.work?.minutes ?? 0), 0) > TREE_LIMITS.minutes) violations.push(tooLarge);
  const add: NewNode[] = [];
  if (violations.length) return { nodes: add, violations };
  const parents = new Set(result.nodes.map(node => node.parentKey));
  const aliases = new Map([...retained.keys].map(([id, key]) => [key, id]));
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
      if (!node) continue;
      if (group.some(n => n.isAction !== node.isAction || n.phaseKey !== node.phaseKey)) {
        violations.push({ code: "duplicate_title", path: "nodes", fix: "工程や役割が違う兄弟には別の題名を付けてください。" });
        continue;
      }
      let kept = siblings.find(n => siblingKey(n.title) === name);
      if (!kept && node.phaseKey && task.kind === result.kind) {
        const phase = siblings.filter(n => !n.is_action && n.phase_key === node.phaseKey);
        if (phase.length === 1) kept = phase[0];
      }
      if (node.isAction) for (const member of group) aliases.set(member.key, kept?.id ?? node.key);
      if (kept) {
        if (node.isAction !== kept.is_action) {
          violations.push({ code: "fixed", path: "nodes", fix: "fixed と同じ題名で役割が違う節を作らないでください。" });
        }
        for (const member of group) children.get(kept.id)?.add(member.key);
        continue;
      }
      if (!node.isAction && !group.some(member => parents.has(member.key))) {
        violations.push({ code: "empty_goal", path: "nodes", fix: "すべてのゴールに子を付けてください。" });
      }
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
  const keep = keptAfterReplacement(task.fm_task_nodes, retained.rows, add);
  if (!add.length) {
    if (![...keep].some(n => n.is_action && !n.done_at)) {
      violations.push({ code: "no_action", path: "nodes", fix: "未完了の行動を少なくとも1つ作ってください。" });
    }
    return { nodes: add, violations };
  }
  const count = [...keep, ...add];
  if (!add.some(n => n.is_action) || count.length > TREE_LIMITS.nodes || count.filter(n => n.is_action).length > TREE_LIMITS.actions) {
    violations.push({ code: "count", path: "nodes", fix: "新しい行動を1つ以上含め、固定分と合わせて節60個、行動40個までにしてください。" });
  }
  for (const node of add) {
    if (!node.after) continue;
    node.after = node.after.map(key => aliases.get(key) ?? key);
    if (new Set(node.after).size !== node.after.length) {
      violations.push({ code: "duplicate_dependency", path: "nodes", fix: "同じ行動を複数の key で指定しないでください。" });
    }
  }
  if (hasDependencyCycle(orderedActions(task, keep, add))) violations.push(dependencyCycle);
  const nodes = fitToPhases(add, [...keep], phases);
  if (nodes.reduce((sum, n) => sum + (n.minutes ?? 0), 0) > TREE_LIMITS.minutes) violations.push(tooLarge);
  return { nodes, violations };
}
