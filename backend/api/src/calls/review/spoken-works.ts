import { z } from "zod";
import { containsPersonalData } from "../../ai/personal-data";
import type { Db } from "../../db";
import { suitableMemory } from "../../memory/life-context";
import { compact } from "../../planning/placement-rule";
import { validAssumption } from "../../tasks/task-questions";
import { clauses, dialogueTurns, replyVerdict } from "./dialogue";
import { mentionedWorks, type WorkName } from "./work-names";

export const MAX_STEPS = 5;
const MAX_STEP = 40;
const MAX_DONE = 100;

/** 通話で話した、終わりの形と手順の案。steps の先頭が最初の一歩。 */
export const outline = z.object({
  done: z.string().min(1).max(MAX_DONE).nullable(),
  steps: z.string().min(1).max(MAX_STEP).array().max(MAX_STEPS),
}).refine(value => value.done !== null || value.steps.length > 0);
export type Outline = z.infer<typeof outline>;

export const projectName = z.string().trim().min(1).max(60);

/** いま使っているプロジェクトの名前。読めなくても、通話の確認は続ける。 */
export async function loadProjects(db: Db) {
  const rows = await db.select("fm_tasks", "select=project&status=in.(open,inbox)&project=not.is.null&limit=200", z.object({ project: z.string() }))
    .catch(() => []);
  return [...new Set(rows.map(row => row.project))];
}

export const spokenWork = z.object({
  taskId: z.string().nullable().describe("一覧の既存タスクか候補なら id をそのまま写す。今回の新しい task なら null"),
  title: z.string().describe("その作業の題名。新しい task は items の題名をそのまま写す"),
  done: z.string().nullable().describe(`本人が話した、終わったと言える状態。${String(MAX_DONE)}字以内。話に出ていなければ null`),
  steps: z.string().array().describe(`本人が話した行動を、やる順に。先頭が最初の一歩。本人の言葉を使い、1件${String(MAX_STEP)}字以内で${String(MAX_STEPS)}件まで。話に出ていなければ []`),
  project: z.string().nullable().describe("その作業が属するプロジェクトの名前。本人が言ったか、一覧の名前と分かるときだけ。ほかは null"),
  lines: z.number().int().array().describe("根拠になる本人の発言の行番号。相手の案に同意したときは、その返事の行番号"),
});
export type SpokenWork = z.infer<typeof spokenWork>;

export function worksPrompt(candidates: readonly { id: string; title: string }[], projects: readonly string[]) {
  return [
    "works には、本人が終わりの形、最初の一歩、プロジェクトのどれかを話した作業だけを、作業ごとに1件入れる。相手だけが言ったこと、断ったこと、もう済んだ行動は入れない。",
    "works の done と steps に日時、締切、分数、体調を書かない。本人が話していない手順を足さない。既存タスクの手順の話から新しい task を作らない。",
    "同じ成果物に向かう細かい用件は、1件ずつ task にせず、成果物を題名にした task 1件にまとめ、細かい用件を works の steps に入れる。別の成果物や、締切・相手が違う用件はまとめない。",
    `まだ本人の用件か確かめていない候補（1行に1件。ここにある作業を task と plan に入れない。引き受けたか断ったかは別に確かめるので summary にも書かない。works には入れてよい）:\n${
      candidates.map(({ id, title }) => JSON.stringify({ id, title })).join("\n") || "なし"}`,
    `いまあるプロジェクト: ${projects.join("、") || "なし"}`,
  ];
}

const pairsOf = (run: string) => run.length > 1 ? Array.from(run.slice(1), (letter, index) => run.charAt(index) + letter) : [run];

/** 言い換えの幅を残しつつ、話に無い中身を通さない。漢字・カタカナ・数の並びを比べ、最初の語（何を）が話に無ければ通さない。 */
function covers(ground: string, text: string) {
  const letters = compact(text).replace(/[^\p{L}\p{N}ー]/gu, "");
  const runs = letters.match(/\P{Script=Hiragana}+/gu);
  if (!runs?.[0]) return !!letters && ground.includes(letters);
  if ((letters.match(/\d+/gu) ?? []).some(number => !ground.includes(number))) return false;
  const heard = (pairs: string[]) => pairs.filter(pair => ground.includes(pair)).length;
  const pairs = runs.flatMap(pairsOf);
  return heard(pairsOf(runs[0])) > 0 && heard(pairs) * 2 >= pairs.length;
}

const proposes = /(?:どう|[よこ]か|いい|ええ|[行い]ける|いけそう|できそう|みる|合(?:う|っ)(?:とる|てる)|[やす]る|[くむつぶぐ]|(?<![でま])す)(?:やろう?|でしょう?|です)?か?\?$/u;
const smallTalk = /ほか|他に|手伝|電話|かけ(?:て|直)|話(?:せ|し)|時間(?:ある|いい|ええ)|今(?:は)?(?:いい|ええ|大丈夫)/u;

/** 話に出た作業の進め方の案に、本人が「うん」と答えたか。読み取りに回すかだけを決め、中身は抽出と裏取りで決める。 */
export function agreesToStep(lines: readonly string[], works: readonly WorkName[]) {
  let known = false;
  let proposed = false;
  return dialogueTurns(lines).some(({ speaker, text }) => {
    if (speaker === "caller") return proposed && replyVerdict(text, { askedAbility: true }) === "yes";
    known ||= mentionedWorks(text, works).length > 0;
    const question = text.split(/(?<=[。!?])/u).filter(sentence => sentence.endsWith("?")).at(-1) ?? "";
    proposed = known && proposes.test(question) && !smallTalk.test(question);
    return false;
  });
}

const dangling = /(?:は|も|を|って|とか|まで|[\p{Script=Han}\p{Script=Katakana}ー])$|(?<![うくすつぬむぶぐるただい])[しが]$/u;
const vague = /(?:いや|でも|ただ|それ|これ|今日|きょう|今|いま|今夜|明日|あした|今週|さすが|ちょっと|もう|やっぱり?|まだ|全部|自分|私|俺|僕|時間|体力|余裕)(?:まで|[はがをもにでの])*/gu;
const ownSubject = /[\p{Script=Han}\p{Script=Katakana}ー\d]\p{Script=Hiragana}*?(?:は|を|も|まで|って)|^[\p{Script=Han}\p{Script=Katakana}ー]{2,}(?:が)?(?:やら|やめ|いら|無理|でき)/u;

/** 断りと済んだ話を除いた節。「見出しを書くのは、ちょっと無理やわ」のように何を断ったかを言わない断りは、つながった前の節まで断っている。 */
function acceptedClauses(text: string) {
  const parts = clauses(text);
  const read = parts.map(part => replyVerdict(part.replace(/けれ?ど$/u, "")));
  const dropped = new Set(read.flatMap((verdict, index) => ["no", "done", "ask"].includes(verdict) ? [index] : []));
  for (const [index, part] of parts.entries()) {
    if (read[index] !== "no") continue;
    let from = index - 1;
    if (!ownSubject.test(part.replace(vague, ""))) dropped.add(from--);
    while (dangling.test(parts[from] ?? "") || (from < index - 1 && /[てで]$/u.test(parts[from] ?? ""))) dropped.add(from--);
    if (dangling.test(parts[index + 1] ?? "")) dropped.add(index + 1);
  }
  return parts.flatMap((part, index) => dropped.has(index) ? [] : [{ part, unsure: read[index] === "unsure" }]);
}

/** 根拠の行にある本人の言葉と、本人が「うん」と答えた相手の案。迷った返事は unsure に分ける。 */
function groundsOf(rows: readonly number[], lines: readonly string[]) {
  const turns = dialogueTurns(lines);
  const agreed: string[] = [];
  const unsure: string[] = [];
  for (const [index, turn] of turns.entries()) {
    if (turn.speaker !== "caller" || !turn.rows.some(row => rows.includes(row))) continue;
    const verdict = replyVerdict(turn.text, { askedAbility: true });
    for (const own of acceptedClauses(turn.text)) (verdict === "unsure" || own.unsure ? unsure : agreed).push(own.part);
    const asked = turns[index - 1]?.text;
    if (asked && verdict === "yes") agreed.push(asked);
    else if (asked && verdict === "unsure") unsure.push(asked);
  }
  return { agreed: agreed.join("。"), all: [...agreed, ...unsure].join("。") };
}

/** 本人の言葉で裏の取れた終わりの形と手順だけを残す。いまの行動と同じ手順は案にしない。 */
export function confirmedOutline({ done, steps, lines: rows }: SpokenWork, lines: readonly string[], current: { goal: string; actions: readonly string[] }) {
  const { agreed, all } = groundsOf(rows, lines);
  const said = (text: string, max: number) => Array.from(text).length <= max && validAssumption(text) && covers(all, text);
  const goal = done?.trim();
  const kept = [...new Set(steps.map(step => step.trim()))].filter(step => said(step, MAX_STEP)).slice(0, MAX_STEPS);
  const [first] = current.actions;
  const known = kept.every(step => current.actions.some(action => covers(compact(action), step)))
    && (!kept[0] || (!!first && covers(compact(first), kept[0])));
  const parsed = outline.safeParse({
    done: goal && goal !== current.goal && said(goal, MAX_DONE) ? goal : null,
    steps: known ? [] : kept,
  }).data;
  if (!parsed) return;
  const sure = [parsed.done ?? [], parsed.steps].flat().every(text => covers(agreed, text));
  return { outline: parsed, sure };
}

/** 本人が言った名前か、すでに使っていて通話にも出た名前だけを、プロジェクトとして残す。 */
export function confirmedProject({ project }: SpokenWork, lines: readonly string[], known: readonly string[]) {
  const name = projectName.safeParse(project).data;
  if (!name || /[\p{Cc}\p{Cs}]/u.test(name) || !suitableMemory(name) || containsPersonalData(name)) return;
  const heard = dialogueTurns(lines).filter(turn => turn.speaker === "caller" || known.includes(name));
  return heard.some(turn => turn.text.includes(compact(name))) ? name : undefined;
}

/** 分解に渡す、本人が確かめた前提。 */
export function outlineAssumptions({ done, steps: [first, ...rest] }: Outline) {
  return [
    done && `終わりの形は「${done}」`,
    first && `最初の一歩は「${first}」`,
    rest.length > 0 && `続く手順は${rest.map(step => `「${step}」`).join("")}`,
  ].filter(text => typeof text === "string");
}
