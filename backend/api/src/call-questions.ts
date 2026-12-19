import { z } from "zod";
import type { DecisionQuestion } from "./call-context";
import type { Db } from "./db";
import { compact } from "./placement-rule";
import { listTaskTrees } from "./task-data";
import { decomposeTaskTree } from "./task-decomposition";
import { closeQuestion, freeAnswer, QUESTION_LIMITS } from "./task-questions";
import { logUpstreamStatus } from "./upstream-log";

const CANDIDATE_LIMIT = 20;
const row = z.object({ id: z.uuid(), task_id: z.uuid(), question: z.string(), options: z.string().array() });
const columns = "select=id,task_id,question,options";
type AskedQuestion = z.infer<typeof row>;

export const questionAnswer = z.object({ id: z.uuid(), answer: z.string().min(1).max(QUESTION_LIMITS.answer) });
export const spokenAnswer = z.object({
  option: z.number().int().nullable().describe("本人が選んだ選択肢の番号。先頭は0。選択肢に無い答えなら null"),
  text: z.string().nullable().describe("選択肢に無い答えのとき、本人の言葉を短く。選択肢から選んだなら null"),
  line: z.number().int().describe("本人が答えた発言の行番号。先頭は0"),
}).nullable().describe("通話の目標で聞いた「決めてほしいこと」に本人が答えたときだけ。ほかは null");

/** 通話で聞ける質問。読めないときは聞かずに通話を始める。 */
export async function unaskedQuestions(db: Db): Promise<DecisionQuestion[]> {
  const rows = await db.select("fm_task_questions",
    `${columns}&closed_at=is.null&asked_call_id=is.null&order=created_at.asc,position.asc&limit=${String(CANDIDATE_LIMIT)}`, row)
    .catch(() => []);
  return rows.map(({ task_id, ...question }) => ({ ...question, taskId: task_id }));
}

/** 同じ質問を別の通話で聞き直さないよう、聞く通話を1つに決める。決められなければ聞かない。 */
export async function markAsked(db: Db, questionId: string, callId: string) {
  const marked = await db.update("fm_task_questions", `id=eq.${questionId}&closed_at=is.null&asked_call_id=is.null`,
    { asked_call_id: callId }, z.object({ id: z.uuid() }), "id").catch(() => []);
  return marked.length > 0;
}

export async function askedQuestion(db: Db, callId: string): Promise<AskedQuestion | undefined> {
  const rows = await db.select("fm_task_questions", `${columns}&asked_call_id=eq.${callId}&closed_at=is.null&limit=1`, row).catch(() => []);
  return rows[0];
}

export function answerPrompt({ question, options }: AskedQuestion) {
  const choices = options.map((option, index) => `${String(index)}=${option}`).join(" / ");
  return [
    `通話の目標で「${question}」（選択肢: ${choices}）と聞いた。本人がこれに答えたときだけ questionAnswer を返す。`,
    "選択肢のどれかを選んだなら option にその番号、どれでもない答えなら text に本人の言葉を40字以内で入れ、line に本人の発言の行番号を入れる。",
    "相手の提案だけ、推測、保留、返事なしなら null。この答えを summary や items に重ねて書かない。",
  ];
}

/** 本人の発言に基づく答えだけを通す。体調や作業時間の見積もりに触れる自由な答えは残さない。 */
export function confirmedAnswer(asked: AskedQuestion, answer: unknown, lines: string[]): string | undefined {
  const spoken = spokenAnswer.safeParse(answer).data;
  if (!spoken || !compact(lines[spoken.line] ?? "").startsWith("本人:")) return;
  return spoken.option === null ? freeAnswer(spoken.text ?? "") : asked.options[spoken.option];
}

/** 本人が確認画面で承認した答えを質問に書き、答えたタスクを確定済みの節を保ったまま分け直す。 */
export async function applyAnswers(db: Db, env: Parameters<typeof decomposeTaskTree>[1], answers: z.infer<typeof questionAnswer>[]) {
  const taskIds = new Set<string>();
  for (const { id, answer } of answers) {
    const taskId = await closeQuestion(db, id, answer).catch(() => undefined);
    if (taskId) taskIds.add(taskId);
  }
  if (!taskIds.size) return 0;
  try {
    const tasks = await listTaskTrees(db, `id=in.(${[...taskIds].join(",")})&status=eq.open`);
    await Promise.allSettled(tasks.map(task => decomposeTaskTree(db, env, task)));
  } catch {
    logUpstreamStatus("PostgREST", "decompose_context", 0);
  }
  return taskIds.size;
}
