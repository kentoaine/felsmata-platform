import { TASK_KINDS, addDays, localDate, localIso, planDateFor } from "@felsmata/rhythm";
import { z } from "zod";
import { answerPrompt } from "../call-questions";
import { callRule } from "../call-rule-proposal";
import { WEIGHT_CHANGES, type CurrentWeight } from "../call-weight";
import { extractedMemory } from "../../memory/memory-call";
import { matchingInstructions, numberedMemories } from "../../memory/memory-matching";
import { missedAnswer } from "../missed-call";
import { callItemRow, type PlanningTask } from "../../models";
import { oneOffProposal } from "../../planning/one-off-plan";
import { placementProposal } from "../../planning/placement-rule";
import { missedLabel, type MissedCall } from "../scheduling/ring-history";
import { taskActions } from "../../tasks/task-actions";
import { taskKindsForExtraction, taskWeightsText } from "../../tasks/task-kind-text";
import { spokenWork, worksPrompt } from "./spoken-works";

export const MAX_EXTRACTED_ITEMS = 20;

const DATE_TIME_EXAMPLE = "2026-12-10T18:00:00+09:00";

export const notedItem = z.object({
  group: z.enum(["task", "plan", "memory"]),
  candidateId: z.uuid().optional(),
  title: z.string().trim().min(1).max(200),
  /** 通話中にキャラクターが拾った締切と始める時刻。題名に書かせず、欄で受け取る。 */
  dueAt: z.string().max(40).nullable().default(null),
  startAt: z.string().max(40).nullable().default(null),
});

export type NotedItem = z.infer<typeof notedItem>;

export const confirmedItem = callItemRow.pick({ item_group: true, title: true, accepted: true });

export const restMinutes = z.number().int().min(10).max(60);

export const extraction = z.object({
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

export type Extracted = z.infer<typeof extraction>["items"][number];

export const withMissedAnswer = extraction.extend({
  missedAnswer: missedAnswer.nullable().describe("通話の目標で聞いた前の電話に出られなかった理由を本人が話したときだけ。ほかはnull"),
});

export const spokenWorks = spokenWork.array().max(MAX_EXTRACTED_ITEMS).describe("作業ごとに、本人が話した終わりの形、手順、プロジェクト。無ければ []");

export function extractionPrompt(input: {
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
  works?: { candidates: { id: string; title: string }[]; projects: string[] };
}): string {
  const tasks = input.open.map(task => {
    const actions = taskActions(task);
    return JSON.stringify({ id: task.id, title: task.title, dueAt: task.due_at, goal: task.goal,
      remainingActions: actions.length, nextAction: actions[0]?.title ?? null });
  });
  return [
    "通話の記録から、本人があとで確認して反映するものを取り出す。",
    "本人の依頼と明言した事実だけを取り出す。沈黙・断り・撤回・言いかけは取り出さない。既知の内容や変更のない項目は出さない。",
    "相手だけが背景として話した本人の役割、所属、人、道具、予定の名前は、summary と memory に入れない。本人が自分の言葉で話したことだけを使う。",
    "相手が出した開始の案に本人が「うん」などと答えた合意は、案の記録と別に照合して残す。ここでは startAt に入れず、summary にも決定として書かない。本人の返事を否定や未定とも書かない。",
    "既存の作業の途中経過（例「原稿は半分書いた」）は別に確認するので、task、plan、memory、要約に重ねて入れない。本人が別に依頼した締切変更や新しい作業は残す。",
    "既存タスクは締切だけの変更でも plan 1件にまとめる。対象が1件に決まれば一覧の id を taskId に、題名を title にそのまま写す。変更後の締切は dueAt。既存の作業を task にも出さない。対象が不明なら推測で選ばず taskId を null にする。",
    "新しいやることは日時がなくても task 1件にまとめる。ゴールは goal、本人が指定した開始日時だけをその task 自身の startAt に入れる。taskId と oneOff は null。別の plan を作らない。",
    "task と plan の dueAt は本人が決めた締切だけ。開始の指定とは別に扱う。「明日やる」「午後にやりたい」は両方 null。「明日まで」は締切だけ。予定やメモから空き枠や締切を推測しない。割り当ての変更や連絡を実行したと書かない。",
    "同じ文で開始と締切を指定したら、同じ作業の startAt と dueAt に分ける。別の作業や予定の終了は使わない。訂正は最後に明言した内容だけ。時刻を断ったらその欄だけ null、作業を撤回したらメモに残っていても項目ごと除く。",
    "通話中のメモが新規の task とその締切・開始の plan に分かれていても同じ task にまとめ、notedIndex は task の番号にする。例「図版を作る。明日10時からやる」なら task「図版を作る」に明日10時の startAt。相手の提案への返事だけ、辞退、撤回、日付だけなら開始は null。",
    "その日だけの約束・外出・実験・やりたいことは、本人が開始を明言した場合だけplanにして、startAtとoneOffに根拠の行番号と終了日時（言っていなければnull）を入れる。午後だけなら12時開始。日を言わなければ、直前に相手が聞いた日、無ければ今日とする。「13時から17時はバイト」は今日の予定で、作業を始める時刻の話は予定にしない。題名は本人の発言から日時を除いた短い連続する語を使う。",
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
    ...(input.works ? worksPrompt(input.works.candidates, input.works.projects) : []),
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
