import { STEP_MINUTES, TASK_KINDS, addDays, atLocal, localDate, localIso, planDateFor, taskKindSpec, type TaskKind } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono, type HonoRequest } from "hono";
import { z } from "zod";
import { hasAIConsent, hasStoredAIConsent } from "../ai-consent";
import { syncAgreedStarts } from "../agreed-starts";
import type { AppEnv } from "../auth";
import { asksDeadline } from "../answer-deadline";
import { answerRecord } from "../answer-record";
import { callPrompt, eveningTime, spokenChoice, spokenDeadline, storedPrompt } from "../call-day-answer";
import { buildCallVariables, titleKey } from "../call-context";
import { brainFor, callAgent, callBrainToken as brainTokenField, startBrain } from "../call-brain";
import { earlierPlacements, requestedTarget, shortCallKind, shortKind } from "../call-brain-context";
import { recoverOffers } from "../call-brain-recovery";
import { prepareCall, voiceVariables } from "../call-brain-session";
import { quietIntent } from "../call-brain-intent";
import { quietInCall } from "../call-brain-short";
import { LOCAL_LIMIT, SUMMARY_LIMIT } from "../call-memories";
import { actionProgress, spokenProgress } from "../call-progress";
import { answerPrompt, applyAnswers, askedQuestion, confirmedAnswer, questionAnswer, spokenAnswer } from "../call-questions";
import { callRule, lastRuleOnly, ruleTitle } from "../call-rule-proposal";
import { callerReply, callSpeech } from "../call-speech";
import { confirmedTime, taskSpeech } from "../call-task-speech";
import {
  WEIGHT_CHANGES, callWeight, lastWeightOnly, reflectWeight, type CurrentWeight,
} from "../call-weight";
import { replayTime, saveRecord } from "../day-answers";
import type { Db } from "../db";
import type { Env } from "../env";
import { HttpError, withinDeadline } from "../http";
import { memoryChange, mentionsWorkEstimate, privatePlanningContext, suitableMemory } from "../life-context";
import { MAX_MEMORY_CHANGES, proposeMemories } from "../memory-proposals";
import { indexAfterSave } from "../memory-background";
import { extractedMemory, localCallPreferences, memoryInfo, reviewCallMemories } from "../memory-call";
import { captureFor } from "../memory-capture";
import { knownAtIntake, matchingInstructions, memoryKey, numberedMemories, semanticNeighbors } from "../memory-matching";
import { searchCallMemories } from "../memory-search";
import { captureNotes } from "../memory-notes";
import { confirmedMissed, missedAnswer, repeatsMissed } from "../missed-call";
import { callItemRow, callRow, categoryRow, type CallItemRow, type CallRow, type PlanningTask } from "../models";
import { localOneOff, localOneOffs, mentionsDatedTime, mentionsOneOffTime, oneOffProposal } from "../one-off-plan";
import { askStructured } from "../openai";
import { compact, localPlacements, mentionsPlacement, mentionsPlacementRule, placementProposal, repeatsPlacement } from "../placement-rule";
import { recordPlacements } from "../placements";
import { missedCall, missedLabel, missedRule, preferredTime, type MissedCall } from "../ring-history";
import { subject } from "../question-text";
import { schedulerFor } from "../scheduler";
import { taskActions } from "../task-actions";
import { hasCountUnit, spokenCounts, taskFromSpeech, taskKindsForExtraction, taskWeightsText } from "../task-kind-text";
import { listTaskTrees, listTasks } from "../task-data";
import { decomposeTaskTree } from "../task-decomposition";
import { inRangeQuantity, loadCallWeights } from "../task-plan";
import { logUpstreamStatus } from "../upstream-log";
import { deleteConversation } from "../voice-cleanup";
import { capture } from "./capture";
import { activeMemories } from "./memories";
import { dayInput, todaysPlan } from "./plan";
import { loadProfile } from "./profile";

const ELEVENLABS = "https://api.elevenlabs.io/v1/convai";
const CATEGORY_COLORS = ["#3EC5AD", "#887DDD", "#7491D0", "#C94EB9", "#E97660"];
const SHORT_MEMORY_DAYS = 7;
const DAY_MS = 86_400_000;
const MAX_NOTED_ITEMS = 30;
const MAX_EXTRACTED_ITEMS = 20;
const PENDING_DAYS = 30;
const DATE_TIME_EXAMPLE = "2026-12-10T18:00:00+09:00";

const id = z.object({ id: z.uuid() });

const startCall = dayInput.extend({
  kind: z.enum(["morning", "evening", "checkin", "nudge", "manual"]),
  localMemories: z.array(z.string().max(300)).max(LOCAL_LIMIT).default([]),
  supportsTaskQuestions: z.boolean().default(false),
  supportsCallBrain: z.boolean().default(false),
  shortCallKind: shortCallKind.optional(),
  actionId: z.uuid().toLowerCase().optional(),
  taskId: z.uuid().toLowerCase().optional(),
});

const notedItem = z.object({
  group: z.enum(["task", "plan", "memory"]),
  candidateId: z.uuid().optional(),
  title: z.string().trim().min(1).max(200),
  /** 通話中にキャラクターが拾った締切と始める時刻。題名に書かせず、欄で受け取る。 */
  dueAt: z.string().max(40).nullable().default(null),
  startAt: z.string().max(40).nullable().default(null),
});
type NotedItem = z.infer<typeof notedItem>;
const confirmedItem = callItemRow.pick({ item_group: true, title: true, accepted: true });

const finishCall = z.object({
  callBrainToken: brainTokenField.optional(),
  conversationId: z.string().min(1).max(120).nullable().default(null),
  noted: notedItem.array().max(MAX_NOTED_ITEMS).default([]),
  // 端末専用の項目の ID を /apply に送り返さない版だけに渡す。
  supportsLocalPlans: z.boolean().default(false),
  supportsPlacementRules: z.boolean().default(false),
  supportsOneOffPlans: z.boolean().default(false),
  supportsTaskQuestions: z.boolean().default(false),
  transcript: z.string().max(40_000).default(""),
});

const restMinutes = z.number().int().min(10).max(60);
const extraction = z.object({
  summary: z.string().describe("次の通話の冒頭で使う、決まったことと気がかりの要約。発言をそのまま写さない。200字以内"),
  items: z.array(z.object({
    group: z.enum(["task", "plan", "memory"]).describe(
      "task=新しいやることとその開始・締切をまとめた1件 / plan=既存タスクの締切・開始の合意、休息、単発の予定 / memory=次回以降の計画や分解に役立つ本人の事情や好み",
    ),
    title: z.string().describe("画面に1行で出す短い文。既存タスクの plan は一覧の題名をそのまま写す。日時は題名に入れない"),
    actionCount: z.number().int().min(1).nullable().describe(
      "task または plan で、本人が今回やると明示的に合意した行動の個数。時間・量・残りの数から推測しない。ほかは null",
    ),
    kind: z.enum(TASK_KINDS).nullable().describe("task のとき、類型の一覧でもっとも近いもの。当てはまらなければ null"),
    quantity: z.number().int().min(1).nullable().describe("task で kind を選んだとき、その単位での量（枚数・字数など）。話に出ていなければ null"),
    weight: z.object({
      kind: z.string().describe("類型の一覧の kind"),
      phaseKey: z.string().describe("その類型で省略可能な工程の key"),
      change: z.enum(WEIGHT_CHANGES).describe("skip=その工程を省く / restore=その工程の省略を取り消す"),
    }).nullable().describe("memory のとき、本人が決めた工程の省略またはその取り消しなら入れる。そうでなければ null"),
    callRule: callRule.nullable().describe("memory で電話の時刻・停止・毎週避ける時間の明示がある場合だけ。時刻は0時からの分、夜の翌1時は1500。ほかは null"),
    placementRule: placementProposal.nullable().describe("本人が今後も作業できない時間を明言した場合のmemoryだけ。ほかはnull"),
    oneOff: oneOffProposal.nullable().describe("単発の予定のplanだけ。ほかはnull"),
    reasonLine: z.number().int().nullable().describe("夜の置き直しの理由を本人が話した行番号。先頭は0。ほかはnull"),
    restMinutes: restMinutes.nullable().describe("本人が受け入れた休息の plan の分数。長さを指定しなければ20。ほかは null"),
    dueAt: z.string().nullable().describe(`締切。必ず ${DATE_TIME_EXAMPLE} の形（日付・時刻・+09:00）。時刻を言わなかった締切はその日の 23:59:00。話に出ていなければ null`),
    startAt: z.string().nullable().describe(`本人が指定した最初の開始日時。新規は task 自身、既存は plan に入れる。休息の合意、本人が明言した単発の予定の開始もここ。${DATE_TIME_EXAMPLE} の形。ほかは null`),
    category: z.string().nullable().describe("task の区分、または memory で新しく出てきた区分の名前"),
    goal: z.string().nullable().describe("task が終わったと言える状態"),
    taskId: z.string().nullable().describe("既存タスクの plan は一覧から対象を1件特定し id をそのまま写す。新しい task、休息、単発の予定、対象が不明なら null"),
    notedIndex: z.number().int().nullable().describe("通話中に拾ったメモと同じ内容なら、そのメモの番号。どれでもなければ null"),
    memory: extractedMemory.describe("長期のmemoryの種類と照合結果。ほかはnull"),
    lasting: z.boolean().describe("memory のとき、1週間より長く変わらない事情なら true"),
  })).max(MAX_EXTRACTED_ITEMS),
});
type Extracted = z.infer<typeof extraction>["items"][number];
const withMissedAnswer = extraction.extend({
  missedAnswer: missedAnswer.nullable().describe("通話の目標で聞いた前の電話に出られなかった理由を本人が話したときだけ。ほかはnull"),
});

function incompatibleReview(req: HonoRequest, item: CallItemRow): boolean {
  const missed = missedRule.safeParse(item.detail.callRule);
  return (!!item.detail.memoryChange && req.query("supportsMemoryChanges") !== "true")
    || (!!item.detail.actionProgress && req.query("supportsActionProgress") !== "true")
    || (missed.success && req.query("supportsMissedCalls") !== "true")
    || (missed.data?.adjustsTime === true && req.query("supportsEveningShifts") !== "true")
    || (!!answerRecord.safeParse(item.detail.dayAnswer).data?.effect.context && req.query("supportsDayAnswers") !== "true");
}

const dateOnly = z.iso.date();
const dateTime = z.iso.datetime({ local: true, offset: true });

/** モデルが返した日時を、オフセット付きの ISO にそろえる。オフセットの無い日時は本人のタイムゾーンとして読む。 */
export function normalizeDateTime(value: string | null, timeZone: string, field: "due" | "start" = "due"): string | null {
  const text = value?.normalize("NFKC").trim().replace(" ", "T").replace(/(T\d{2}:\d{2})(?=Z|[+-])/, "$1:00");
  if (!text) return null;
  if (field === "due" && dateOnly.safeParse(text).success) return new Date(atLocal(text, 23 * 60 + 59, timeZone)).toISOString();
  if (!dateTime.safeParse(text).success) return null;
  if (/(?:Z|[+-]\d{2}:\d{2})$/.test(text)) return Number.isNaN(Date.parse(text)) ? null : text;
  const minutes = Number(text.slice(11, 13)) * 60 + Number(text.slice(14, 16));
  return new Date(atLocal(text.slice(0, 10), minutes, timeZone) + Number(text.slice(17)) * 1000).toISOString();
}

function normalizeStart(value: string | null, timeZone: string): string | null {
  return normalizeDateTime(value, timeZone, "start");
}

async function elevenLabs<S extends z.ZodType>(env: Env, path: string, schema: S): Promise<z.infer<S>> {
  const response = await fetch(`${ELEVENLABS}/${path}`, { headers: { "xi-api-key": env.ELEVENLABS_API_KEY } });
  if (!response.ok) {
    logUpstreamStatus("ElevenLabs", "conversation_token", response.status);
    throw new HttpError(502, "voice_service_error");
  }
  return schema.parse(await response.json());
}

function itemKey(group: CallItemRow["item_group"], title: string): string {
  return `${group}:${titleKey(title)}`;
}

function memoryCandidate(text: string) {
  return !mentionsPlacementRule(text) && !mentionsOneOffTime(text);
}

type ReviewRow = { item_group: CallItemRow["item_group"]; title: string; detail: z.infer<typeof itemDetail> };

function rowOf(item: Extracted, timeZone: string, weights: readonly CurrentWeight[]): ReviewRow {
  const group = item.group === "task" && item.taskId ? "plan" : item.group;
  const kind = group === "task" ? item.kind : null;
  if (group === "memory" && item.callRule && !item.weight) {
    return { item_group: group, title: ruleTitle(item.callRule), detail: itemDetail.parse({ callRule: item.callRule }) };
  }
  const reflected = group === "memory" && item.weight ? reflectWeight(item.weight, weights) : null;
  return {
    item_group: group,
    title: (reflected?.title ?? item.title.trim()).slice(0, 200),
    detail: {
      minutes: null,
      actionCount: group === "memory" ? null : item.actionCount,
      kind,
      quantity: kind === null || !hasCountUnit(kind) ? null : inRangeQuantity(taskKindSpec(kind), item.quantity),
      weight: reflected?.weight ?? null,
      callRule: null,
      ...reviewTimes(item, timeZone),
      category: item.category,
      goal: item.goal,
      taskId: group === "plan" ? item.taskId : null,
      taskTitle: null,
      lasting: item.lasting,
    },
  };
}

const itemDetail = z.object({
  candidateId: z.uuid().optional(),
  needsConfirmation: z.literal(true).optional(),
  taskChanged: z.literal(true).optional(),
  minutes: z.null().catch(null).default(null),
  actionCount: z.number().int().min(1).nullable().default(null),
  kind: z.enum(TASK_KINDS).nullable().catch(null).default(null),
  quantity: z.number().int().min(1).nullable().catch(null).default(null),
  weight: callWeight.nullable().catch(null).default(null),
  callRule: z.union([callRule, missedRule]).nullable().default(null),
  memoryChange: memoryChange.optional(),
  memoryInfo: memoryInfo.optional(),
  questionAnswer: questionAnswer.optional(),
  actionProgress: actionProgress.optional(),
  dayAnswer: answerRecord.optional(),
  restMinutes: restMinutes.optional(),
  summaryFromApproval: z.literal(true).optional(),
  dueAt: z.iso.datetime({ offset: true }).nullable().catch(null).default(null),
  invalidDue: z.boolean().optional(),
  startAt: z.iso.datetime({ offset: true }).nullable().catch(null).default(null),
  category: z.string().nullable().default(null),
  goal: z.string().nullable().default(null),
  taskId: z.uuid().nullable().catch(null).default(null),
  taskTitle: z.string().nullable().default(null),
  lasting: z.boolean().default(false),
});

function isRestNote(item: NotedItem | undefined): boolean {
  if (!item) return false;
  return titleKey(item.title) === "休息" || (item.group === "memory" && item.title.includes("休息"));
}

/** 通話中のメモでも抽出結果でも、休息は確認用の応答にだけ載せる。 */
function localRest(callId: string, item: Extracted | undefined, note: NotedItem | undefined, timeZone: string): CallItemRow | undefined {
  if ((item ?? note)?.group !== "plan" || item?.taskId) return;
  const start = normalizeStart(item?.startAt ?? note?.startAt ?? null, timeZone);
  if (!start) return;
  const detail = itemDetail.parse({ startAt: new Date(start).toISOString(), restMinutes: item?.restMinutes ?? 20 });
  return { id: callId, call_id: callId, item_group: "plan", title: "休息", detail, accepted: null };
}

function extractionPrompt(input: {
  evening: boolean;
  missed?: MissedCall;
  asked?: Parameters<typeof answerPrompt>[0];
  startedAt: string;
  timeZone: string;
  categories: string[];
  open: PlanningTask[];
  lasting: ReturnType<typeof numberedMemories>;
  weights: CurrentWeight[];
  confirmed: z.infer<typeof confirmedItem>[];
  noted: NotedItem[];
}): string {
  const tasks = input.open.map(task => {
    const actions = taskActions(task);
    return JSON.stringify({ id: task.id, title: task.title, dueAt: task.due_at, goal: task.goal,
      remainingActions: actions.length, nextAction: actions[0]?.title ?? null });
  });
  return [
    "通話の記録から、本人があとで確認して反映するものを取り出す。",
    "本人の依頼と明言した事実だけを取り出す。相槌・沈黙・断り・撤回・言いかけや相手の案を合意にしない。既知の内容や変更のない項目は出さない。",
    "既存の作業の途中経過（例「原稿は半分書いた」）は別に確認するので、task、plan、memory、要約に重ねて入れない。本人が別に依頼した締切変更や新しい作業は残す。",
    "既存タスクは締切だけの変更でも plan 1件にまとめる。対象が1件に決まれば一覧の id を taskId に、題名を title にそのまま写す。変更後の締切は dueAt。既存の作業を task にも出さない。対象が不明なら推測で選ばず taskId を null にする。",
    "新しいやることは日時がなくても task 1件にまとめる。ゴールは goal、本人が指定した開始日時だけをその task 自身の startAt に入れる。taskId と oneOff は null。別の plan を作らない。",
    "task と plan の dueAt は本人が決めた締切だけ。開始の指定とは別に扱う。「明日やる」「午後にやりたい」は両方 null。「明日まで」は締切だけ。予定やメモから空き枠や締切を推測しない。割り当ての変更や連絡を実行したと書かない。",
    "同じ文で開始と締切を指定したら、同じ作業の startAt と dueAt に分ける。別の作業や予定の終了は使わない。訂正は最後に明言した内容だけ。時刻を断ったらその欄だけ null、作業を撤回したらメモに残っていても項目ごと除く。",
    "通話中のメモが新規の task とその締切・開始の plan に分かれていても同じ task にまとめ、notedIndex は task の番号にする。例「図版を作る。明日10時からやる」なら task「図版を作る」に明日10時の startAt。提案だけ、辞退、撤回、日付だけなら開始は null。",
    "その日だけの約束・外出・実験・やりたいことは、本人が日と開始を明言した場合だけplanにして、startAtとoneOffに根拠の行番号と終了日時（言っていなければnull）を入れる。午後だけなら12時開始。題名は本人の発言から日時を除いた短い連続する語を使う。",
    "既存タスク、繰り返し、提案、仮定、辞退、撤回、体調の話を単発の予定にしない。単発の予定はtaskId・actionCount・区分・ゴール・締切をnull、lastingをfalseにし、summaryや他の項目、記憶には一切書かない。",
    "休息は本人が開始時刻に合意した場合だけ、題名「休息」の plan に startAt と restMinutes を入れ、taskId は null にする。提案だけ・断ったものは出さない。休息と体調の理由は summary や memory に書かない。",
    "前の電話に出られなかった理由とその曜日だけの電話の希望時刻は、summary、items、callRule、作業を見送った理由に入れない。",
    ...(input.missed ? [
      `${missedLabel(input.missed.weekday, input.missed.kind)}の電話に出られなかった理由を本人が話したときだけmissedAnswerを返す。`,
      "提案・推測・否定・返事なしならnull。体調の理由はotherにして本文を残さない。本人がその曜日のその電話に出やすいと明言した時刻だけpreferredMinutesに入れる。夜の9時半は1290、翌1時は60。希望なしならnull。元の着信時刻や予定の時刻を使わない。",
    ] : []),
    ...(input.asked ? answerPrompt(input.asked) : []),
    "今日は何個、どれを、何時から行うかを区別する。本人が合意した行動の個数だけを actionCount に入れる。枚数や残りの数とは別。開始時刻への合意だけなら個数は null。",
    "作業の途中経過は別に照合する。「原稿を半分書いた」などを新しい task、plan、memory、summary に加えない。本人が明示した別の依頼や締切は拾う。",
    "「2時間くらいかかる」のような所要時間から行動の数を逆算しない。見積もりの補正はしない。所要時間は題名、ゴール、量、要約、記憶のどこにも残さない。",
    "task には、下の類型の一覧でもっとも近いものを kind に、その単位での量を quantity に入れる。当てはまらない、または量が話に出ていなければ null にする。",
    "作業の対象と『字幕だけ』『下書きまで』『修正済み』などの範囲を題名かゴールに残す。動画編集とSNS投稿、授業の小課題とレポート、ゼミの論文紹介と進捗報告を区別し、中身が分からないレポート・ゼミ資料は種類を決めない。",
    "設問を解き考察も書く課題は problemset。quantity は問の数とし、指定された考察の字数や枚数は goal に残す。",
    `日時は必ず ${DATE_TIME_EXAMPLE} の形で書く。「明日」「木曜」などは通話開始日から計算して日付にする。`,
    "memory には、次の計画やタスクの分解に役立つ本人の事情を入れる。受けている授業と曜日・時限、宿題や課題の出され方、ゼミや研究のテーマといまの段階、使っている教材や道具、場所や時間帯の向き不向き、進め方の好み。場所名や継続する予定名は残せる。座標は書かない。",
    "長期のmemoryにはattributesを付ける。場所の向き不向きはplace、時間の向き不向きはtime。本人が言った呼び名がなければnameはnull。作業の方法はway、その他の事実はfact。向く場合はsuits、避けるならavoid。重い作業はheavy、軽い作業はlight、指定なしはany。",
    "曜日と時間の決まった授業など繰り返しの予定はroutine。電話も受けられないと本人が言ったときだけblocksCallsをtrueにする。単発の予定や電話や配置の規則は含めない。長期の候補は8件まで。照合はwayとfactのみ。",
    matchingInstructions,
    `今日 ${localDate(Date.now(), input.timeZone)}。観測した日 ${localDate(Date.parse(input.startedAt), input.timeZone)}。`,
    "授業・研究・生活のように1週間より長く変わらない事情は lasting=true、今日・今週だけの事情は lasting=false にする。すでに覚えていることと同じ内容は出さない。",
    ...(input.evening ? [
      "夜の置き直しで、今日の作業に取りかかれなかった・途中で区切った理由を本人が明言したら、次の計画に役立つ事情だけ短く言い換え、memoryを1件まで。reasonLineに本人の行番号、lasting=false。体調・病気・薬の話や推測は拾わず、理由をsummaryや他の項目に重ねない。",
      `起きたあとの日付は${addDays(planDateFor(input.startedAt, input.timeZone), 1)}。既存タスクで本人が指定した開始日時はそのplanに入れる。小さく分ける案だけで新しいタスクを作らない。`,
    ] : []),
    "本人が明言した工程の省略か解除だけを memory の weight に入れる。kind は類型の一覧の kind、phaseKey は省略できる工程の key。すでに覚えていても、今回の通話で話に出たなら weight として出す。",
    "体調・病気・薬、余裕の目安やその理由、休息や数を減らした理由を summary、memory、タスクやゴールに入れない。診断、原因や効果の断定はしない。",
    "作業を置かない希望は本人が今後もできないと明言した場合だけmemoryのplacementRuleに1件ずつ入れ、lasting=true、題名は「作業を置かない」。できないと明言した本人の発言の行番号をsourceLineに入れる。直後に分数を聞き返した場合は本人が答えた分数を使う。",
    "weeklyは曜日と開始・終了。beforeは予定開始前、afterは終了後。本人が明言した10〜90分だけ。時間帯の指定がなければ両端null、指定があれば0時からの分。午前は0〜720、朝は240〜720、午後は720〜0。終了が早ければ翌日。",
    "一度の拒否、今日だけの事情、仮定、曖昧な話、体調・病気・薬や広い時間帯の好みだけから規則を作らない。placementRuleに予定の題名・種類、場所、理由は残さない。summaryや自由文、電話の規則と重複させない。",
    "朝夜の電話の時刻変更・停止、毎週電話を避けたい曜日と開始・終了の合意は、1件ずつ memory の callRule に入れる。weight は別の項目にする。",
    "stopMorning・stopEvening は本人が停止を希望した時だけ。avoid の終了が開始より早ければ翌日。曖昧な時間や場所だけの話から規則を推測しない。callRuleに場所名は書かない。",
    `いまの日時: ${localIso(Date.now(), input.timeZone)}`,
    `単発の予定の日付は通話開始時を基準にする: ${localIso(Date.parse(input.startedAt), input.timeZone)}`,
    `いまある区分: ${input.categories.join("、") || "なし"}`,
    `いまあるタスク（1行に1件）:\n${tasks.join("\n") || "なし"}`,
    `すでに覚えていること memories: ${JSON.stringify(input.lasting)}`,
    `類型の一覧（kind=ラベル 工程: key=名前）:\n${taskKindsForExtraction()}`,
    `いまの進め方（kind/工程の key=変更）: ${taskWeightsText(input.weights, true) || "まだない"}`,
    `すでに本人が確認した項目（同じ内容をもう一度出さない）: ${input.confirmed.map((item) => `${item.item_group}:${item.title}`).join(" / ") || "なし"}`,
    `通話中に拾ったメモ（番号:種類:内容[締切・始める時刻]。同じ内容の項目には notedIndex にその番号を入れる。同じ作業のメモは統合し、本人の発言を優先する）: ${
      input.noted.map((item, index) => `${String(index)}:${item.group}:${item.title}${notedTimes(item)}`).join(" / ") || "なし"}`,
  ].join("\n");
}

function notedTimes(item: NotedItem): string {
  const times = [item.dueAt ? `締切 ${item.dueAt}` : null, item.startAt ? `始める ${item.startAt}` : null].filter(Boolean);
  return times.length > 0 ? `[${times.join("・")}]` : "";
}

function reviewTimes(item: NotedItem, timeZone: string) {
  const dueAt = normalizeDateTime(item.dueAt, timeZone);
  const startAt = normalizeStart(item.startAt, timeZone);
  return { dueAt, startAt, ...(!dueAt && item.dueAt?.trim() ? { invalidDue: true } : {}) };
}

function fillMissingTimes(detail: ReviewRow["detail"], other: ReturnType<typeof reviewTimes>) {
  detail.dueAt ??= other.dueAt;
  detail.startAt ??= other.startAt;
  if (detail.dueAt) delete detail.invalidDue;
  else if (other.invalidDue) detail.invalidDue = true;
}

function uniqueByTitle<T extends { title: string }>(tasks: T[]) {
  const index = new Map<string, T | null>();
  for (const task of tasks) {
    const key = titleKey(task.title);
    index.set(key, index.has(key) ? null : task);
  }
  return index;
}

function linkTaskChanges<T extends ReviewRow>(rows: T[], open: PlanningTask[], existing: Map<string, PlanningTask | null>): T[] {
  const byId = new Map(open.map(task => [task.id.toLowerCase(), task]));
  const added = uniqueByTitle(rows.filter(row => row.item_group === "task" && !existing.has(titleKey(row.title))));
  const changes = new Map<PlanningTask | T, T[]>();
  const merged = new Set<T>();
  for (const row of rows) {
    if (row.item_group === "memory") continue;
    const key = titleKey(row.title);
    if (row.item_group === "task") {
      if (!existing.has(key)) continue;
      row.item_group = "plan";
      row.detail.kind = null;
      row.detail.quantity = null;
      if (!row.detail.startAt && !row.detail.dueAt && !row.detail.invalidDue && !row.detail.actionCount
        && rows.some(other => other !== row && other.item_group === "plan" && titleKey(other.title) === key)) {
        merged.add(row);
        continue;
      }
    }
    const id = row.detail.taskId;
    row.detail.taskId = null;
    const target = id ? byId.get(id.toLowerCase()) : existing.has(key) ? existing.get(key) : added.get(key);
    if (!target || (id && titleKey(target.title) !== key && (existing.has(key) || added.has(key)))) continue;
    const parts = changes.get(target) ?? [];
    parts.push(row);
    changes.set(target, parts);
  }
  for (const [target, parts] of changes) {
    const change = "item_group" in target ? target : parts[0];
    if (!change) continue;
    const conflicts = (field: "startAt" | "dueAt") => new Set([change, ...parts].flatMap(row =>
      row.detail[field] ? [Date.parse(row.detail[field])] : [])).size > 1;
    if (conflicts("startAt") || conflicts("dueAt")) continue;
    if (!("item_group" in target)) {
      change.title = target.title;
      change.detail.taskId = target.id;
      change.detail.taskTitle = target.title;
    }
    for (const part of parts) {
      if (part === change) continue;
      fillMissingTimes(change.detail, part.detail);
      change.detail.actionCount ??= part.detail.actionCount;
      merged.add(part);
    }
  }
  return rows.filter(row => !merged.has(row));
}

async function summarizeApprovedTasks(db: Db, callId: string, timeZone: string) {
  const approved = await db.select("fm_call_items", `select=item_group,detail&call_id=eq.${callId}&accepted=is.true&order=id.asc`,
    callItemRow.pick({ item_group: true, detail: true }));
  const tasks = approved.flatMap((item) => {
    if (item.item_group === "memory" || item.detail.summaryFromApproval !== true) return [];
    const { taskId, kind, startAt, dueAt, restMinutes } = itemDetail.parse(item.detail);
    const at = startAt ?? dueAt;
    if (restMinutes || (item.item_group === "plan" && (!taskId || !at))) return [];
    const label = kind ? taskKindSpec(kind).label : "タスク";
    if (!at) return [{ at: Number.MAX_SAFE_INTEGER, text: `${label}を追加` }];
    const date = Date.parse(at);
    const stamp = localIso(date, timeZone).slice(5, 16).replace("-", "/").replace("T", " ");
    return [{ at: date, text: `${label}は${stamp}${startAt ? "開始" : "締切"}` }];
  }).sort((a, b) => a.at - b.at);
  if (tasks.length === 0) return;
  const parts = tasks.slice(0, 3).map((task) => task.text);
  if (tasks.length > 3) parts.push(`ほか${String(tasks.length - 3)}件`);
  await db.update("fm_calls", `id=eq.${callId}`, { summary: parts.join("。") + "。" }, callRow);
}

async function saveReview(db: Db, started: CallRow, conversationId: string | undefined | null,
  review: (ReviewRow & { call_id: string })[], end?: { summary: string; missed_call?: null; day_question?: z.infer<typeof storedPrompt> | null }) {
  await db.remove("fm_call_items", `call_id=eq.${started.id}&accepted=is.null`);
  const items = review.length > 0 ? await db.insert("fm_call_items", review, callItemRow) : [];
  if (!end) return { call: started, items };
  const [call] = await db.update("fm_calls", `id=eq.${started.id}`, {
    ...(conversationId ? { conversation_id: conversationId } : {}),
    ended_at: new Date().toISOString(), ...end,
  }, callRow);
  if (!call) throw new HttpError(404, "call_not_found");
  return { call, items };
}

function applyChanges(items: CallItemRow[], now: number) {
  const expires = (days: number) => new Date(now + days * DAY_MS).toISOString();
  const tasks: {
    item_id: string; id: string; title: string; category: string | null; due_at: string | null; planned_at: string | null; goal: string;
    kind: TaskKind | null; quantity: number | null;
  }[] = [];
  const steps: { task_id: string; title: string; minutes: number; position: number }[] = [];
  const plans: { item_id: string; task_id: string | null; task_title: string | null; due_at: string | null; planned_at: string | null }[] = [];
  const memories: { item_id: string; kind: "short" | "long"; body: string; expires_at: string | null; category: string | null }[] = [];
  const weights: { item_id: string; kind: string; phase_key: string; multiplier: number; skip: boolean }[] = [];
  for (const item of items) {
    const detail = itemDetail.parse(item.detail);
    if (detail.invalidDue && item.item_group !== "memory") throw new HttpError(409, "call_items_changed");
    if (item.item_group === "memory" && (detail.callRule || detail.memoryChange)) continue;
    const category = (detail.category ?? "").trim().slice(0, 24) || null;
    if (item.item_group === "task") {
      const taskId = crypto.randomUUID();
      const title = item.title.slice(0, 120);
      tasks.push({
        item_id: item.id, id: taskId, title, category, due_at: detail.dueAt, planned_at: detail.startAt, goal: (detail.goal ?? "").slice(0, 200),
        kind: detail.kind, quantity: detail.kind === null ? null : detail.quantity,
      });
      steps.push({ task_id: taskId, title, minutes: STEP_MINUTES, position: 0 });
    } else if (item.item_group === "memory" && detail.weight) {
      weights.push({
        item_id: item.id, kind: detail.weight.kind, phase_key: detail.weight.phaseKey, multiplier: detail.weight.multiplier, skip: detail.weight.skip,
      });
    } else if (item.item_group === "plan") {
      if (detail.dueAt && !detail.taskId && !detail.taskTitle) throw new HttpError(409, "call_items_changed");
      if ((detail.taskId ?? detail.taskTitle) && (detail.dueAt ?? detail.startAt)) {
        plans.push({ item_id: item.id, task_id: detail.taskId, task_title: detail.taskTitle, due_at: detail.dueAt, planned_at: detail.startAt });
      }
    } else {
      memories.push({
        item_id: item.id,
        kind: detail.lasting ? "long" : "short",
        body: item.title.slice(0, 400),
        expires_at: detail.lasting ? null : expires(SHORT_MEMORY_DAYS),
        category,
      });
    }
  }
  return { created: tasks.map(task => task.id), args: { p_tasks: tasks, p_steps: steps, p_plans: plans, p_memories: memories, p_weights: weights } };
}

async function planCreated(db: Db, env: Env, created: string[]) {
  let failed = created;
  let decomposed = 0;
  if (failed.length === 0) return { decomposed, failed };
  try {
    const current = await listTaskTrees(db, `id=in.(${failed.join(",")})`);
    const results = await Promise.allSettled(current.map(task => decomposeTaskTree(db, env, task)));
    failed = current.filter((_, index) => {
      const result = results[index];
      return result?.status !== "fulfilled" || !result.value;
    }).map(task => task.id);
    decomposed = current.length - failed.length;
  } catch {
    logUpstreamStatus("PostgREST", "decompose_context", 0);
  }
  if (failed.length > 0) {
    try {
      const marked = await db.select("fm_tasks", `select=id&id=in.(${failed.join(",")})&decompose_failed=eq.true`, id);
      failed = marked.map((task) => task.id);
    } catch {
      logUpstreamStatus("PostgREST", "decompose_failed_read", 0);
    }
  }
  return { decomposed, failed };
}

export const calls = new Hono<AppEnv>()
  .post("/calls", zValidator("json", startCall), async (c) => {
    const db = c.var.db;
    const input = c.req.valid("json");
    const nowIso = new Date(Date.parse(input.now)).toISOString();
    const supported = input.supportsCallBrain;
    const short = supported ? shortKind(input.kind, input.shortCallKind) : undefined;
    const credential = (agent: string) => elevenLabs(c.env, `conversation/token?agent_id=${encodeURIComponent(agent)}`, z.object({ token: z.string() }));
    const [today, categories, recent, memories, taskWeights, legacy] = await Promise.all([
      todaysPlan(db, c.env, c.var.user.userId, input, "call"),
      db.select("fm_categories", "select=*&order=position.asc", categoryRow),
      db.select("fm_calls", `select=*&summary=neq.&order=started_at.desc&limit=${String(SUMMARY_LIMIT)}`, callRow),
      activeMemories(db, nowIso),
      loadCallWeights(db),
      supported ? undefined : credential(c.env.ELEVENLABS_AGENT_ID),
    ]);
    const { slotContext, assignments, profile, selection, callProjection, ...context } = today;
    const { plan, tasks } = context;
    const voice = callAgent(c.env, supported, !!short, hasAIConsent(profile));
    const ownOpening = supported && (voice.custom || !!short || input.kind === "evening");
    const [token, history, target] = await Promise.all([
      legacy ?? credential(voice.agent),
      supported && input.kind === "evening" ? earlierPlacements(db, plan.date) : undefined,
      requestedTarget(db, short, input, plan.date, c.env.TIME_ZONE),
    ]);
    const callContext = {
      kind: input.kind, now: input.now, timeZone: c.env.TIME_ZONE, profile, ...context,
      declined: input.declined, calendarUnconfirmed: !input.future?.calendarChecked,
      categories: categories.map((category) => category.name),
      recentSummaries: recent.map((item) => item.summary),
      memories: [...memories.long, ...memories.short],
      localMemories: input.localMemories,
      taskWeights,
    };
    const [[call], known] = await Promise.all([
      db.insert("fm_calls", { kind: input.kind, day_question: ownOpening ? undefined : await callPrompt(selection) }, callRow),
      searchCallMemories(db, callContext),
      recordPlacements(db, { plan, tasks, assignments }, input.now),
    ]);
    if (!call) throw new HttpError(502, "database_error");
    const scheduler = schedulerFor(c.env, c.var.user.userId);
    const question = await scheduler.answered(input.kind);
    if (question) {
      try {
        const [saved] = await db.update("fm_calls", `id=eq.${call.id}`, { missed_call: question }, id, "id");
        if (!saved) throw new HttpError(502, "database_error");
      } catch (error) {
        await scheduler.restoreUnasked(question);
        throw error;
      }
    }
    const contextWithKnown = { ...callContext, known, plan: ownOpening
      ? { ...plan, decision: { ...plan.decision, question: undefined } } : plan };
    const variables = buildCallVariables(contextWithKnown);
    const prepared = supported ? prepareCall(contextWithKnown, {
      opening: variables.opening_line, source: callProjection, short, history, custom: voice.custom, target,
    }) : undefined;
    const callBrainToken = prepared && voice.custom ? await startBrain(c.env, c.var.user.userId, call.id, prepared) : undefined;
    const conversation = voice.custom && !callBrainToken
      ? await credential(callAgent(c.env, true, !!short, false).agent) : token;
    return c.json({
      callId: call.id,
      conversationToken: conversation.token,
      slotContext, decision: plan.decision,
      variables: prepared ? voiceVariables(variables, prepared, !!callBrainToken) : variables,
      ...(prepared ? { shortCallKind: prepared.short ?? null } : {}),
      ...(callBrainToken ? { callBrainToken } : {}),
    }, 201);
  })
  .post("/calls/:id/finish", zValidator("param", id), zValidator("json", finishCall), async (c) => {
    const db = c.var.db;
    const supportsChanges = c.req.query("supportsMemoryChanges") === "true";
    const callId = c.req.valid("param").id;
    const input = c.req.valid("json");
    const [[record], categories, tasks, confirmed, known, weights, asked, consent] = await Promise.all([
      db.select("fm_calls", `select=*&id=eq.${callId}`, callRow.extend({ missed_call: missedCall.nullish(), day_question: storedPrompt.nullish() })),
      db.select("fm_categories", "select=*", categoryRow),
      listTasks(db, "status=eq.open"),
      db.select("fm_call_items", `select=item_group,title,accepted&call_id=eq.${callId}&accepted=not.is.null`, confirmedItem),
      knownAtIntake(db),
      loadCallWeights(db),
      input.supportsTaskQuestions ? askedQuestion(db, callId) : undefined,
      withinDeadline(1000, signal => hasStoredAIConsent(db, signal)).then(value => value === true),
    ]);
    if (!record) throw new HttpError(404, "call_not_found");
    const open = tasks.filter(task => task.status === "open" && !task.completed_at);
    const { missed_call: question, day_question: prompt, ...started } = record;
    const userId = c.var.user.userId;
    const brain = input.callBrainToken ? brainFor(c.env, input.callBrainToken) : undefined;
    const checkedCall = !!input.callBrainToken || input.noted.some(item => item.candidateId);
    const closeBrain = async () => {
      if (brain) await withinDeadline(1000, () => brain.finish(userId, callId));
    };
    const missed = question && started.kind !== "nudge" && c.req.query("supportsMissedCalls") === "true" ? question : undefined;
    // 文字起こしは ElevenLabs から取りに行かない。端末が送ってきた分だけを使い、向こうの記録はここで消す。
    const forgetVoice = input.conversationId ? deleteConversation(c.env, input.conversationId) : Promise.resolve(true);
    const lines = input.transcript.split("\n");
    const at = Date.parse(started.started_at);
    const previous = !prompt && asked && asksDeadline.test(asked.question) ? asked : undefined;
    const target = previous && open.find(t => t.id === previous.task_id);
    const spoken = prompt?.options ? await spokenChoice(prompt, lines, at, c.env.TIME_ZONE)
      : previous && target?.updated_at && !started.ended_at ? await spokenDeadline({
        id: "task-" + previous.id, task: { id: target.id, updated_at: target.updated_at }, questionId: previous.id,
      }, lines, at, c.env.TIME_ZONE) : undefined;
    const slot = prompt?.localHash ? await eveningTime(prompt.id, prompt.localHash, lines, c.env.TIME_ZONE) : spoken?.local;
    const local = slot && input.supportsOneOffPlans ? localOneOff(callId, "予定", slot.start, slot.end, callId) : undefined;
    if (started.ended_at) {
      // 端末が応答を受け取れずにやり直してきたとき。抽出を繰り返さず、まだ確かめていない項目を返す。
      const [items, quietDay] = await Promise.all([
        db.select("fm_call_items", `select=*&call_id=eq.${callId}&accepted=is.null&order=created_at.asc`, callItemRow),
        quietInCall(lines) ? schedulerFor(c.env, userId).quietDay() : undefined,
        forgetVoice,
        closeBrain(),
      ]);
      if (items.some((i) => incompatibleReview(c.req, i))) throw new HttpError(409, "call_items_changed");
      if (local) items.push(local);
      const date = planDateFor(started.started_at, c.env.TIME_ZONE);
      return c.json({ call: started, items, transcript: "", quietPlanDate: quietDay === date ? date : undefined });
    }
    if (!prompt?.options && !previous && !input.transcript.trim() && input.noted.length === 0 && confirmed.length === 0) {
      await Promise.all([forgetVoice, closeBrain()]);
      throw new HttpError(422, "call_empty");
    }
    const caller = prompt?.options || previous ? undefined : callSpeech(lines);
    const quiet = quietInCall(lines);
    let quietPlanDate: string | undefined;
    if (quiet) {
      const now = Date.now();
      const date = planDateFor(new Date(now).toISOString(), c.env.TIME_ZONE);
      if (planDateFor(started.started_at, c.env.TIME_ZONE) === date) {
        await schedulerFor(c.env, userId).quietFromCall(now);
        quietPlanDate = date;
      }
    }
    const progress = c.req.query("supportsActionProgress") === "true"
      ? spokenProgress(open, lines, { startedAt: started.started_at, timeZone: c.env.TIME_ZONE }) : undefined;
    const confirmedKeys = new Set(confirmed.map((item) => itemKey(item.item_group, item.title)));
    const ids = input.noted.flatMap(item => item.group === "plan" && item.candidateId ? [item.candidateId] : []);
    if (input.callBrainToken && !brain) throw new HttpError(503, "call_review_unavailable");
    const accepted = brain ? await withinDeadline(1500, () => brain.review(userId, callId, ids, input.transcript)) : null;
    if (accepted === undefined) throw new HttpError(503, "call_review_unavailable");
    const recover = checkedCall && (accepted === null || (accepted.length > 0 && ids.some(id => !accepted.some(row => row.candidateId === id))));
    const plans = (accepted ?? []).flatMap(({ candidateId, effect, updated, needsConfirmation }) => {
      const task = open.find(t => t.id === effect.taskId);
      if (!task || confirmedKeys.has(itemKey("plan", task.title))) return [];
      const taskChanged = task.updated_at !== updated || undefined;
      return [{ call_id: callId, item_group: "plan" as const, title: task.title,
        detail: itemDetail.parse({ ...effect, candidateId, taskChanged, needsConfirmation: taskChanged ?? needsConfirmation,
          summaryFromApproval: true }) }];
    });
    if (recover) {
      for (const effect of recoverOffers(input.transcript, open, at, c.env.TIME_ZONE)) {
        const task = open.find(t => t.id === effect.taskId);
        if (!task || plans.some(row => row.detail.taskId === task.id) || confirmedKeys.has(itemKey("plan", task.title))) continue;
        plans.push({ call_id: callId, item_group: "plan", title: task.title,
          detail: itemDetail.parse({ ...effect, needsConfirmation: true, summaryFromApproval: true }) });
      }
    }
    const noted = input.noted.filter(item => !item.candidateId && !(checkedCall && item.group === "plan")
      && !confirmedKeys.has(itemKey(item.group, item.title)) && !progress?.repeats(item));
    const checkpoint = progress && {
      call_id: callId, item_group: "plan" as const, title: progress.title,
      detail: itemDetail.parse({ taskId: progress.taskId, actionProgress: progress.actionProgress }),
    };
    const savedTexts = new Set(known.memories.map(row => memoryKey(row.body)));
    const repeated = !noted.length && !!input.transcript.trim() && (caller?.replies ?? lines).every(line =>
      line.split(/[。！？!?]/u).every(part => !part.trim() || savedTexts.has(memoryKey(part))));
    const quietOnly = quiet && !noted.length && caller?.replies.every(reply => quietIntent(reply) !== "no");
    if (prompt?.options || previous || caller?.hasContent === false || quietOnly || (progress?.only && !noted.length) || repeated) {
      await forgetVoice;
      const review: (ReviewRow & { call_id: string })[] = [...plans];
      let keep: z.infer<typeof storedPrompt> | null = null;
      if (spoken && (!spoken.local || local)) {
        const { record: dayAnswer, label } = spoken;
        if (dayAnswer.id.startsWith("evening-")) {
          await saveRecord(db, dayAnswer);
          await schedulerFor(c.env, c.var.user.userId).setQuestion(0, Date.now());
          if (local) keep = { id: dayAnswer.id, localHash: dayAnswer.hash };
        } else if (!dayAnswer.effect.context || c.req.query("supportsDayAnswers") === "true") {
          const taskId = dayAnswer.effect.task?.id;
          const task = open.find(t => t.id === taskId);
          if (taskId && !task) throw new HttpError(409, "question_changed");
          const title = task ? subject(task.title) + " " + label : label;
          review.push({ item_group: "plan", call_id: callId, title: title.slice(0, 200), detail: itemDetail.parse({ taskId, dayAnswer }) });
          keep = { id: dayAnswer.id };
        }
      }
      if (checkpoint) review.push(checkpoint);
      const { call, items } = await saveReview(db, started, input.conversationId, review, {
        summary: "", missed_call: null, day_question: keep,
      });
      await closeBrain();
      if (local) items.push(local);
      return c.json({ call, items, transcript: "", quietPlanDate });
    }
    const evening = started.kind === "evening";
    const outcomeSchema = missed ? withMissedAnswer : extraction;
    const transcript = (missed || evening || asked || input.supportsPlacementRules || input.supportsOneOffPlans) && input.transcript
      ? lines.map((line, index) => `${String(index)}: ${line}`).join("\n") : input.transcript;
    const memoryTranscript = (caller ? lines.filter(callerReply) : lines).filter(memoryCandidate).join("\n");
    const neighbors = consent ? semanticNeighbors(known.memories.filter(row => suitableMemory(row.body)), memoryTranscript) : [];
    const canExtract = (!checkedCall || consent) && c.env.OPENAI_API_KEY.trim() && c.env.OPENAI_MODEL.trim();
    const [outcome, life] = await Promise.allSettled([
      (canExtract ? askStructured(c.env, {
        name: "call_outcome",
        schema: asked ? outcomeSchema.extend({ questionAnswer: spokenAnswer }) : outcomeSchema,
        system: extractionPrompt({
          evening,
          missed,
          asked,
          startedAt: started.started_at,
          timeZone: c.env.TIME_ZONE,
          categories: categories.map((category) => category.name),
          open,
          lasting: numberedMemories(neighbors),
          weights,
          confirmed: confirmed.filter(item => item.accepted),
          noted,
        }),
        user: transcript || "（文字起こしなし）",
      }) : Promise.reject(new HttpError(502, "model_error"))).catch((error: unknown) => {
        if (plans.length) return { degradedReason: "model_error", items: [] };
        if ((noted.length > 0 || checkpoint) && error instanceof HttpError && ["model_error", "model_output_invalid"].includes(error.code)) {
          return { degradedReason: error.code, items: [] };
        }
        throw error;
      }),
      supportsChanges ? proposeMemories(c.env, memoryTranscript, known.memories, {
        consent, observed: localDate(at, c.env.TIME_ZONE), today: localDate(Date.now(), c.env.TIME_ZONE),
      }) : [],
      forgetVoice,
    ]);
    const fallback = caller && !caller.revised && (outcome.status === "rejected" || "degradedReason" in outcome.value)
      ? localCallPreferences(caller.replies).filter(row => !confirmedKeys.has(itemKey("memory", row.title))) : [];
    if (outcome.status === "rejected" && (life.status !== "fulfilled" || !life.value.length) && !fallback.length) throw outcome.reason;
    const result = outcome.status === "fulfilled" ? outcome.value : { degradedReason: "model_error", items: [] };
    const response = missed && "missedAnswer" in result ? missedAnswer.safeParse(result.missedAnswer).data : undefined;
    const answer = missed && response ? confirmedMissed(missed, response, lines) : undefined;
    const feedback = answer?.rule;
    const proposedTime = missed && response ? preferredTime({ callKind: missed.kind, preferredMinutes: response.preferredMinutes }) : null;
    const protectedText = (text: string | null) => !!text && (privatePlanningContext(text) || (!!question && !suitableMemory(text)));
    const missedNote = (text: string) => !!question && repeatsMissed(text, lines, answer);
    const restNotes = noted.filter(isRestNote);
    const isRest = (item: Extracted) => item.restMinutes !== null || isRestNote(item)
      || (item.notedIndex !== null && isRestNote(noted[item.notedIndex]));
    const oneOffs = result.items.filter((item) => item.oneOff);
    const dated = lines.filter(mentionsDatedTime).map(compact).filter((line) => line.startsWith("本人:"));
    const privateNames = oneOffs.flatMap((item) => [item.title, noted[item.notedIndex ?? -1]?.title ?? ""])
      .map((name) => compact(name).toLowerCase()).filter(Boolean);
    const privateText = (value: string | null) => protectedText(value)
      || (value && privateNames.some((name) => compact(value).toLowerCase().includes(name)));
    const unlinkedPlan = (row: ReviewRow) => !row.detail.taskId && (row.item_group === "plan" || "degradedReason" in result)
      && dated.some((line) => line.includes(compact(row.title)));
    const reasons = result.items.filter((item) => item.reasonLine !== null);
    const reasonTitles = new Set(reasons.flatMap(item => [item.title, noted[item.notedIndex ?? -1]?.title ?? ""])
      .map(title => compact(title).toLowerCase()).filter(Boolean));
    const repeatsReason = (title: string) => reasonTitles.has(compact(title).toLowerCase());
    const speech = lines.map(compact).filter(line => line.startsWith("本人:")).join("\n");
    const counts = spokenCounts(speech);
    const checkEstimates = mentionsWorkEstimate(speech);
    let correctedTask = false;
    const regular = result.items.filter((item) => !item.placementRule && !item.oneOff && item.reasonLine === null
      && !progress?.repeats(item)
      && !(item.group === "memory" && (repeatsReason(item.title) || missedNote(item.title)))
      && !(missed && item.callRule?.kind === missed.kind && item.callRule.minutes === proposedTime)
      && !privateText(item.title) && !privateText(item.category) && !privateText(item.goal))
      .map(item => {
        if (item.group !== "task" || item.taskId) return checkEstimates ? { ...item, ...counts(item) } : item;
        const task = taskFromSpeech(item, speech, checkEstimates, counts);
        correctedTask ||= task.kind !== item.kind || task.quantity !== item.quantity || task.goal !== item.goal;
        return { ...item, ...task };
      });
    const placements = result.items.flatMap((item) => item.reasonLine === null && !item.oneOff && item.placementRule && item.group === "memory" && item.lasting
      && !item.callRule && !item.weight && item.restMinutes === null && !item.taskId && !item.startAt && !item.dueAt
      && item.actionCount === null && !item.kind && !item.quantity && !item.goal
      ? [item.placementRule] : []);
    const placementItems = localPlacements(callId, placements, lines);
    const restItems = regular.filter(isRest);
    const existing = uniqueByTitle(open);
    const candidates = lastRuleOnly(lastWeightOnly(regular.filter((item) => !isRest(item)).map((item) => {
      const row = rowOf(item, c.env.TIME_ZONE, weights);
      const note = noted[item.notedIndex ?? -1];
      if (note && note.group !== "memory" && row.item_group !== "memory" && !privateText(note.title)) {
        if (!row.detail.taskId && !existing.has(titleKey(row.title)) && existing.has(titleKey(note.title))) row.title = note.title;
        fillMissingTimes(row.detail, reviewTimes(note, c.env.TIME_ZONE));
      }
      return { call_id: callId, ...row };
    })))
      .filter((row) => row.title.length > 0 && !confirmedKeys.has(itemKey(row.item_group, row.title)));
    const rowKeys = new Set(candidates.map((row) => itemKey(row.item_group, row.title)));
    const coveredNotes = new Set(result.items.flatMap((item) => (item.notedIndex === null ? [] : [item.notedIndex])));
    // 番号を付けずに title だけ言い換えた同じ内容は見分けられず、メモと2行になって残る。
    const renamed = result.items.filter((item) => item.group === "memory" && (item.weight || item.callRule || item.placementRule));
    const ruleTitles = new Set([...renamed, ...candidates.filter(row => row.detail.callRule || row.detail.weight)]
      .map(item => titleKey(item.title)));
    const modelTitles = new Set([...candidates, ...renamed, ...restItems, ...reasons].map((item) => titleKey(item.title)));
    const unbound = candidates.filter(row => row.item_group === "plan" && !row.detail.taskId);
    const timeNotes: NotedItem[] = [];
    for (const [index, item] of noted.entries()) {
      if (coveredNotes.has(index) || isRestNote(item) || privateText(item.title) || (item.group === "memory" && missedNote(item.title))) continue;
      const title = titleKey(item.title);
      const newTask = item.group === "task" && !existing.has(title) && !rowKeys.has(itemKey("task", item.title))
        && unbound.some(row => titleKey(row.title) === title && (row.detail.startAt || row.detail.dueAt || row.detail.invalidDue || item.dueAt || item.startAt));
      if (modelTitles.has(title) && !newTask) {
        if (item.group !== "memory" && (item.dueAt || item.startAt)) timeNotes.push(item);
        continue;
      }
      if (item.group === "task" && existing.has(title) && "summary" in result && !item.startAt && !item.dueAt) continue;
      const key = itemKey(item.group, item.title);
      if (rowKeys.has(key)) continue;
      candidates.push({
        call_id: callId, item_group: item.group, title: item.title,
        detail: itemDetail.parse(item.group === "memory" ? {} : reviewTimes(item, c.env.TIME_ZONE)),
      });
      rowKeys.add(key);
    }
    const linked = linkTaskChanges(candidates, open, existing);
    const linkedByTitle = uniqueByTitle(linked.filter(row => row.item_group !== "memory"));
    for (const note of timeNotes) {
      const key = titleKey(note.title);
      const match = linkedByTitle.get(key);
      const times = reviewTimes(note, c.env.TIME_ZONE);
      if (match && (!match.detail.taskId || existing.get(key) !== null)) {
        fillMissingTimes(match.detail, times);
      } else if (note.dueAt && linkedByTitle.has(key) && !linked.some(row => titleKey(row.title) === key && row.detail.dueAt)) {
        linked.push({ call_id: callId, item_group: "plan", title: note.title, detail: itemDetail.parse(times) });
      }
    }
    const titles = linked.filter(row => row.item_group !== "memory").map(row => row.title);
    const decision = caller && taskSpeech(caller.replies, titles, localDate(at, c.env.TIME_ZONE), c.env.TIME_ZONE);
    let revised = caller?.revised ?? false;
    const rows: typeof linked = [...plans];
    for (const row of linked) {
      if (checkedCall && row.item_group === "plan") {
        if (!recover || !decision || !row.detail.taskId || plans.some(plan => plan.detail.taskId === row.detail.taskId)) continue;
        row.detail.needsConfirmation = true;
      }
      if (confirmedKeys.has(itemKey(row.item_group, row.title))) continue;
      const spoken = linkedByTitle.get(titleKey(row.title)) && decision?.(row.title);
      if (row.item_group !== "memory" && spoken?.cancelled) {
        revised = true;
        continue;
      }
      if (decision && (row.item_group === "task" || row.detail.taskId)) {
        const { startAt, dueAt } = row.detail;
        const task = row.detail.taskId ? open.find(task => task.id === row.detail.taskId) : undefined;
        row.detail.startAt = confirmedTime(startAt, spoken?.startAt, c.env.TIME_ZONE, "startAt", task?.planned_at);
        row.detail.dueAt = confirmedTime(dueAt, spoken?.dueAt, c.env.TIME_ZONE, "dueAt", task?.due_at);
        if (startAt !== row.detail.startAt || dueAt !== row.detail.dueAt) {
          revised = true;
          if (row.item_group === "plan" && !row.detail.startAt && !row.detail.dueAt && !row.detail.invalidDue && !row.detail.actionCount) continue;
        }
      }
      if (unlinkedPlan(row)) {
        const { dueAt, invalidDue } = row.detail;
        if (row.item_group !== "plan" || !(dueAt || invalidDue)) continue;
        if (!existing.has(titleKey(row.title))) row.title = "締切の変更";
        row.detail = itemDetail.parse({ dueAt, invalidDue });
      }
      rows.push(row);
    }
    if (checkpoint) rows.push(checkpoint);
    const summaryFromApproval = checkedCall || !!checkpoint || revised || !!question || checkEstimates || correctedTask
      || regular.length !== result.items.length || lines.some(mentionsPlacement) || dated.length > 0
      || rows.some(row => row.detail.invalidDue || (row.item_group === "plan" && !row.detail.taskId && row.detail.dueAt))
      || ("summary" in result && !suitableMemory(result.summary))
      || noted.some((item) => item.group === "memory" && mentionsPlacement(item.title))
      || restItems.length > 0 || restNotes.length > 0 || ("summary" in result && result.summary.includes("休息"));
    if (summaryFromApproval) {
      for (const row of rows) if (row.item_group !== "memory") row.detail.summaryFromApproval = true;
    }
    const proposals = life.status === "fulfilled" ? life.value.filter((p) =>
      !privateText(p.title) && (p.memoryChange.action === "remove" || (!progress?.repeats(p) && memoryCandidate(p.title) && !ruleTitles.has(titleKey(p.title))))
      && !repeatsPlacement(p.memoryChange, placementItems) && !repeatsReason(p.title) && !missedNote(p.title)
      && !confirmedKeys.has(itemKey("memory", p.title))) : [];
    const extracted = new Map(regular.filter(item => item.group === "memory").map(item => [memoryKey(item.title), item.memory]));
    const ordinary = rows.flatMap(row => {
      if (row.item_group !== "memory" || !row.detail.lasting || row.detail.callRule || row.detail.weight || !suitableMemory(row.title)) return [];
      const memory = extracted.get(memoryKey(row.title));
      if (memory ? !memoryCandidate(row.title) : mentionsPlacement(row.title)) return [];
      return [{ title: row.title, memory }];
    });
    const { reviews, context } = await reviewCallMemories(c.env, {
      ordinary: [...ordinary, ...fallback], proposals, known, neighbors, observedAt: started.started_at,
      transcript: memoryTranscript, consent, supportsChanges,
    });
    if (context.length) {
      const capture = await captureFor(db, "call", `call:${callId}`);
      await capture.save(context);
    }
    const review = rows.filter(row => {
      if (row.item_group !== "memory" || row.detail.callRule || row.detail.weight) return true;
      const key = memoryKey(row.title);
      const item = reviews.get(key);
      if (item?.memoryChange || item?.task) return false;
      if (!row.detail.lasting) return !item && !mentionsPlacement(row.title) && suitableMemory(row.title)
        && !savedTexts.has(key);
      if (!item) return false;
      row.detail.memoryInfo = item.memoryInfo;
      reviews.delete(key);
      return true;
    });
    if (feedback) {
      const proposal = missedRule.parse({
        ...feedback,
        ...(feedback.callKind === "evening" && feedback.preferredMinutes !== null && c.req.query("supportsEveningShifts") === "true"
          ? { adjustsTime: true } : {}),
      });
      review.push({ call_id: callId, item_group: "memory", title: ruleTitle(proposal), detail: itemDetail.parse({ callRule: proposal }) });
    }
    if (evening) {
      const reason = reasons.find((item) => {
        const line = compact(lines[item.reasonLine ?? -1] ?? "");
        return item.group === "memory" && !item.callRule && !item.weight && !item.oneOff && !item.placementRule && !isRest(item)
          && /^本人:.+/u.test(line) && suitableMemory(line) && !mentionsDatedTime(line)
          && item.title.trim() && !/[\p{Cc}\p{Cs}]|(?:本人|相手)[:：]/u.test(item.title)
          && !privateText(item.title) && !missedNote(item.title) && suitableMemory(item.title) && !mentionsPlacement(item.title)
          && !confirmedKeys.has(itemKey("memory", item.title)) && !known.memories.some(m => titleKey(m.body) === titleKey(item.title));
      });
      if (reason) review.push({ call_id: callId, item_group: "memory", title: reason.title.trim().slice(0, 200), detail: itemDetail.parse({ lasting: false }) });
    }
    const answeredTask = asked && open.find(task => task.id === asked.task_id);
    const decided = answeredTask && "questionAnswer" in result ? confirmedAnswer(asked, result.questionAnswer, lines) : undefined;
    if (answeredTask && decided) {
      review.push({ call_id: callId, item_group: "plan", title: `${asked.question} → ${decided}`.slice(0, 200),
        detail: itemDetail.parse({ taskId: answeredTask.id, taskTitle: answeredTask.title, questionAnswer: { id: asked.id, answer: decided } }) });
    }
    for (const { title, memoryChange, memoryInfo, task } of reviews.values()) {
      if (task && review.some(row => row.item_group === "task" && memoryKey(row.title) === memoryKey(title))) continue;
      review.push({ call_id: callId, item_group: task ? "task" : "memory", title,
        detail: itemDetail.parse(task ? {} : { memoryChange, memoryInfo, lasting: true }) });
    }
    const { call, items } = await saveReview(db, started, input.conversationId, review, "summary" in result || plans.length ? {
      ...(question ? { missed_call: null } : {}),
      summary: summaryFromApproval || !("summary" in result) ? "" : result.summary.slice(0, 400),
    } : undefined);
    if (call.ended_at) await closeBrain();
    if (input.supportsPlacementRules) items.push(...placementItems);
    if (input.supportsOneOffPlans) {
      const candidates = oneOffs.flatMap((item) => item.reasonLine === null && item.oneOff && item.group === "plan" && item.startAt && !item.taskId
        && !item.placementRule && !item.callRule && !item.weight && !isRest(item) && !item.dueAt && !item.lasting
        && item.actionCount === null && !item.kind && !item.quantity && !item.goal && !item.category
        ? [{ ...item.oneOff, title: item.title, startAt: item.startAt }] : []);
      items.push(...localOneOffs(callId, candidates, lines, started.started_at, c.env.TIME_ZONE, open.map((task) => task.title)));
    }
    if (input.supportsLocalPlans && started.kind === "morning") {
      const rest = restItems.filter((item) => item.group === "plan").at(-1);
      const useNote = rest !== undefined || !input.transcript.trim() || "degradedReason" in result;
      const note = useNote ? restNotes.filter((item) => item.group === "plan").at(-1) : undefined;
      const local = localRest(callId, rest, note, c.env.TIME_ZONE);
      if (local) items.push(local);
    }
    const degraded = "degradedReason" in result ? { degraded: true, degradedReason: result.degradedReason } : {};
    // transcript は配布済みの版が読む項目なので空で残す。中身は返さない。
    return c.json({ call, items, transcript: "", quietPlanDate, ...degraded });
  })
  .post("/calls/:id/apply", zValidator("param", id), zValidator("json", z.object({
    acceptedIds: z.uuid().toLowerCase().array().max(MAX_NOTED_ITEMS + MAX_EXTRACTED_ITEMS + MAX_MEMORY_CHANGES + 2),
  })), async (c) => {
    const db = c.var.db;
    const callId = c.req.valid("param").id;
    const ids = [...new Set(c.req.valid("json").acceptedIds)];
    const wanted = new Set(ids);
    const items = await db.select("fm_call_items", `select=*&call_id=eq.${callId}`, callItemRow);
    if (items.some((i) => incompatibleReview(c.req, i))) {
      throw new HttpError(409, "call_items_changed");
    }
    const voiceItem = items.find(item => wanted.has(item.id) && item.item_group === "plan" && item.detail.dayAnswer);
    const voice = answerRecord.safeParse(voiceItem?.detail.dayAnswer).data;
    const feedback = items.flatMap((item) => {
      if (!wanted.has(item.id) || item.item_group !== "memory") return [];
      const rule = missedRule.safeParse(item.detail.callRule);
      if (!rule.success) return [];
      if (item.accepted === false) throw new HttpError(409, "call_items_changed");
      return [rule.data];
    });
    const profile = feedback.some((rule) => rule.preferredMinutes !== null)
      ? await loadProfile(db, c.var.user.userId) : undefined;
    const changes = applyChanges(items.filter((item) => wanted.has(item.id) && item.accepted !== true), Date.now());
    const applied = await db.rpc("fm_apply_call_review", {
      p_call_id: callId,
      p_item_ids: ids,
      ...changes.args,
      p_category_colors: CATEGORY_COLORS,
      p_end_call: true,
    }, z.number().int().nullable());
    if (applied === null) throw new HttpError(409, "call_items_changed");
    if (voice && voiceItem?.accepted === null) await schedulerFor(c.env, c.var.user.userId).setQuestion(0, Date.now());
    const accepted = voice?.effect.context?.accept ? voice.effect.context.id : undefined;
    const structured = voice && accepted ? await replayTime(db, voice.id, "accept", voice.hash) : undefined;
    if (applied === ids.length) {
      for (const rule of feedback) await schedulerFor(c.env, c.var.user.userId).applyMissed(rule, profile && {
        wakeMinutes: profile.wake_minutes, eveningMinutes: profile.evening_call_minutes,
      });
    }
    // 反映は済んでいる。合意した時刻の電話を置けなくても、アプリが次に着信の規則を送るときに置き直す。
    const answers = items.flatMap(item => wanted.has(item.id) && item.item_group === "plan"
      ? questionAnswer.safeParse(item.detail.questionAnswer).data ?? [] : []);
    const [{ decomposed, failed }, answered] = await Promise.all([
      planCreated(db, c.env, changes.created),
      applyAnswers(db, c.env, answers),
      syncAgreedStarts(db, c.env, c.var.user.userId).catch(() => undefined),
    ]);
    const questionIds = answered ? answers.map(answer => answer.id) : [];
    if (voiceItem?.accepted === null && voice?.effect.question) questionIds.push(voice.effect.question.id);
    if (questionIds.length) await captureNotes(db, c.env, { source: "answer", ids: questionIds });
    if (applied > 0) indexAfterSave(c);
    if (applied > 0 && items.some((item) => item.detail.summaryFromApproval === true)) {
      await summarizeApprovedTasks(db, callId, c.env.TIME_ZONE);
    }
    const total = answered + (voice ? 1 : 0);
    return c.json({ applied, decomposed, decomposeFailed: failed, ...(total ? { answered: total } : {}),
      ...(structured ? { contextId: accepted, structured } : {}) });
  })
  .get("/calls", async (c) => {
    const recent = await c.var.db.select("fm_calls", "select=*&order=started_at.desc&limit=20", callRow);
    return c.json({ calls: recent });
  })
  .get("/calls/pending", async (c) => {
    // 確認画面を閉じた・アプリが落ちた・通話が外から切れたときに、まだ確かめていない項目をあとから出す。
    const since = new Date(Date.now() - PENDING_DAYS * DAY_MS).toISOString();
    const db = c.var.db;
    const items = await db.select("fm_call_items", `select=*&accepted=is.null&created_at=gt.${since}&order=created_at.asc&limit=60`, callItemRow);
    const incompatible = new Set(items.filter((i) => incompatibleReview(c.req, i)).map((i) => i.call_id));
    const callIds = [...new Set(items.map((item) => item.call_id))].filter((id) => !incompatible.has(id));
    const rows = callIds.length > 0 ? await db.select("fm_calls", `select=*&id=in.(${callIds.join(",")})&order=started_at.desc`, callRow) : [];
    return c.json({ calls: rows.map((call) => ({ call, items: items.filter((item) => item.call_id === call.id) })) });
  })
  .route("/capture", capture);
