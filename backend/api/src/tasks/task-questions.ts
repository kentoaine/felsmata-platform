import { z } from "zod";
import { asksDeadline } from "../planning/answer-deadline";
import type { Db } from "../db";
import { suitableMemory } from "../memory/life-context";
import { containsPersonalData, containsPrivateValue } from "../ai/personal-data";
import { compact } from "../planning/placement-rule";
import { mentionsTaskSchedule } from "./task-scope";
import { generatedQuestion, siblingKey, validNodeText } from "./task-tree";

export const QUESTION_LIMITS = { questions: 2, text: 40, option: 20, answer: 40 } as const;

const storedQuestion = z.object({ question: z.string(), answer: z.string().nullable() });
const asksGoalOrTime = /何ができたら|どうなったら|終わりにする|完了の基準|ゴールは|いつまで|締切|期限|何分|何時間|所要時間|(?:どのくらい|どれくらい)(?:の?時間|かか)/u;
const openEnded = /^(?:その他|ほか|わからない|分からない|未定|なし|特になし)$/u;
const asksSchedule = /何時|いつ(?!も)|何曜|どの曜日|作業枠|時間帯|(?:開始|着手|作業)(?:の)?(?:時刻|時間|日[時程]?)|(?:\d{1,2}|[一二三四五六七八九十]+)時(?!間)|\d{1,2}:\d{2}|^(?:朝|昼|夕方|夜|午前中?|午後|今日|明日|明後日)(?:から|[にで])?$/u;

export function validAssumption(value: string) {
  const text = compact(value);
  return validNodeText(value) && suitableMemory(value) && !containsPersonalData(value)
    && !asksSchedule.test(text) && !/[月火水木金土日]曜/u.test(text) && !mentionsTaskSchedule(text);
}

const asking = [
  `questions は、答えによって木が大きく変わる点があるときだけ、最大${String(QUESTION_LIMITS.questions)}つ作ります。無ければ空の配列にします。`,
  `各質問は text（${String(QUESTION_LIMITS.text)}文字以内の短い問い）と options（2〜4個、各${String(QUESTION_LIMITS.option)}文字以内）です。本人が一目で一つ選べる、具体的な選択肢にします。`,
  "例: 「スライドは何枚くらい？」に「5枚まで」「10枚前後」「20枚以上」。「どこから始める？」に「構成から」「資料集めから」。",
  "ゴールや終わりの基準、締切、かかる時間、体調は聞きません。選択肢で答えられない開いた問いも作らず、「その他」「わからない」は選択肢に入れません。",
  "作業日、開始時刻、曜日、時間帯を選ばせません。工程を変える判断が一つで済むなら一問で終えます。",
  "入力から分かることは聞きません。質問を作っても、nodes はいちばんありそうな答えを仮定して最後まで作ります。",
].join("\n");
const notAsking = "questions は空の配列にします。";
const answered = "answers は本人がこのタスクについて答えた内容です。作業の分け方も、最初に着手する行動とその後の順序も、必ず答えに合わせます。";

export function questionInstructions(mayAsk: boolean, hasAnswers: boolean) {
  return [mayAsk ? asking : notAsking, ...(hasAnswers ? [answered] : [])].join("\n");
}

/** モデルが返した質問のうち、短い選択式として本人に出せるものだけを残す。合わないものは木を失敗にせず捨てる。 */
export function checkedQuestions(raw: z.infer<typeof generatedQuestion>[], excluded?: (value: string) => boolean) {
  const seen = new Set<string>();
  return raw.flatMap(({ text, options }) => {
    const question = text.trim();
    const choices = [...new Map(options.map(option => [siblingKey(option), option.trim()])).values()];
    const key = siblingKey(question);
    const fits = Array.from(question).length <= QUESTION_LIMITS.text && choices.length >= 2 && choices.length <= 4
      && choices.every(choice => Array.from(choice).length <= QUESTION_LIMITS.option && !openEnded.test(choice));
    if (seen.has(key) || !fits || asksGoalOrTime.test(compact(question))
      || [question, ...choices].some(text => !validNodeText(text) || containsPrivateValue(text)
        || asksSchedule.test(compact(text)) || mentionsTaskSchedule(text) || excluded?.(text))) return [];
    seen.add(key);
    return [{ question, options: choices }];
  }).slice(0, QUESTION_LIMITS.questions);
}

/** 選択肢に無い、本人の言葉での答え。体調や所要時間に触れるものは保存も送信もしない。 */
export function freeAnswer(text: string) {
  const answer = text.trim();
  const fits = answer.length > 0 && Array.from(answer).length <= QUESTION_LIMITS.answer && !/[\p{Cc}\p{Cs}]/u.test(answer);
  return fits && suitableMemory(answer) && validNodeText(answer) ? answer : undefined;
}

/** このタスクにこれまで作った質問。読めないときは、聞き直しも答えの反映もしない。 */
export async function taskQuestionState(db: Db, taskId: string, signal: AbortSignal) {
  const rows = await db.select("fm_task_questions", `select=question,answer&task_id=eq.${taskId}&order=position.asc`, storedQuestion, signal)
    .catch(() => null);
  const answers = (rows ?? []).flatMap(({ question, answer }) =>
    answer === null || asksDeadline.test(question) || mentionsTaskSchedule(question) || mentionsTaskSchedule(answer)
      ? [] : [{ question, answer }]);
  return { mayAsk: rows?.length === 0, answers };
}

export async function saveQuestions(db: Db, taskId: string, questions: ReturnType<typeof checkedQuestions>) {
  if (!questions.length) return;
  const rows = questions.map(({ question, options }, position) => ({ task_id: taskId, position, question, options }));
  await db.insert("fm_task_questions", rows, z.object({ id: z.uuid() })).catch(() => undefined);
}

/** まだ開いている質問だけを閉じる。答えが無いときは、答えずに閉じた質問として残す。 */
export async function closeQuestion(db: Db, questionId: string, answerText: string | null) {
  const [closed] = await db.update("fm_task_questions", `id=eq.${questionId}&closed_at=is.null`,
    { answer: answerText, closed_at: new Date().toISOString() }, z.object({ task_id: z.uuid() }), "task_id");
  return closed?.task_id;
}
