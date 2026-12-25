import { z } from "zod";
import { callerReply, settledReply } from "./call-speech";
import type { Db } from "./db";
import { containsPersonalData } from "./personal-data";
import { compact } from "./placement-rule";
import { listTaskTrees } from "./task-data";
import { decomposeTaskTree } from "./task-decomposition";
import { closeQuestion, freeAnswer, QUESTION_LIMITS } from "./task-questions";
import { scopeAnswer } from "./task-scope";
import { logUpstreamStatus } from "./upstream-log";

const row = z.object({ id: z.uuid(), task_id: z.uuid(), question: z.string(), options: z.string().array() });
const columns = "select=id,task_id,question,options";
type AskedQuestion = z.infer<typeof row>;

export const questionAnswer = z.object({ id: z.uuid(), answer: z.string().min(1).max(QUESTION_LIMITS.answer) });
export const spokenAnswer = z.object({
  option: z.number().int().nullable().describe("本人が選んだ選択肢の番号。先頭は0。選択肢に無い答えなら null"),
  text: z.string().nullable().describe("選択肢に無い答えのとき、本人の言葉を短く。選択肢から選んだなら null"),
  line: z.number().int().describe("本人が答えた発言の行番号。先頭は0"),
}).nullable().describe("通話の目標で聞いた「決めてほしいこと」に本人が答えたときだけ。ほかは null");

export async function askedQuestion(db: Db, callId: string): Promise<AskedQuestion | undefined> {
  const rows = await db.select("fm_task_questions", `${columns}&asked_call_id=eq.${callId}&closed_at=is.null&limit=1`, row).catch(() => []);
  const asked = rows[0];
  if (asked && ![asked.question, ...asked.options].some(containsPersonalData)) return asked;
}

export function answerPrompt({ question, options }: AskedQuestion) {
  const choices = options.map((option, index) => `${String(index)}=${option}`).join(" / ");
  return [
    `通話の目標で「${question}」（選択肢: ${choices}）と聞いた。本人がこれに答えたときだけ questionAnswer を返す。`,
    "選択肢のどれかを選んだなら option にその番号、どれでもない答えなら text に本人の言葉を40字以内で入れ、line に本人の発言の行番号を入れる。",
    "相手の提案だけ、相槌、推測、言い直し、保留、返事なしなら null。この答えを summary や items に重ねて書かない。",
  ];
}

/** 本人の発言に基づく答えだけを通す。体調や作業時間の見積もりに触れる自由な答えは残さない。 */
export function confirmedAnswer(asked: AskedQuestion, answer: unknown, lines: string[]): string | undefined {
  const spoken = spokenAnswer.safeParse(answer).data;
  if (!spoken || (spoken.option !== null && spoken.text !== null)) return;
  const reply = callerReply(lines[spoken.line] ?? "");
  const text = spoken.option === null ? freeAnswer(spoken.text ?? "") : undefined;
  const expected = spoken.option === null ? text : asked.options[spoken.option];
  if (!reply || !expected) return;
  const key = (value: string) => compact(value).replace(/にしたい$/u, "").replace(/(\d+\D{1,3})(?:くらい|ぐらい)$/u, "$1前後");
  const read = (speech: string) => {
    const reply = scopeAnswer(asked.question, key(speech));
    const choices = asked.options.filter(option => key(option) === reply);
    if (choices.length > 1) return null;
    return text && compact(text) === speech ? text : choices[0];
  };
  if (read(reply) === expected && settledReply(lines, read) === expected) return expected;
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
    await Promise.allSettled(tasks.map(task => decomposeTaskTree(db, env, task, { answered: true })));
  } catch {
    logUpstreamStatus("PostgREST", "decompose_context", 0);
  }
  return taskIds.size;
}
