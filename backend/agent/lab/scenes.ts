import { AI_CONSENT_VERSION } from "../../api/src/ai/ai-consent";
import type { EarlierPlacement, ShortCallKind } from "../../api/src/calls/brain/call-brain-context";
import { prepareCall, voiceVariables } from "../../api/src/calls/brain/call-brain-session";
import { buildCallVariables, type CallContextInput } from "../../api/src/calls/call-context";
import { knownForCall } from "../../api/src/calls/call-memories";
import type { CallKind, MemoryRow, PlanningTask } from "../../api/src/models";
import { buildDayPlan, type DayPlanInput } from "../../api/src/planning/day-plan";
import type { CallTask } from "../../api/src/tasks/task-data";

export interface Scene {
  id: string;
  of?: string;
  kind: CallKind;
  short?: ShortCallKind;
  clock: string;
  appointments?: [start: string, end: string, title?: string][];
  unlisted?: [start: string, end: string];
  inbox?: [project: string, title: string, due?: string][];
  minutes?: number;
  due?: string | null;
  planned?: string;
  description: string;
  persona: string;
  success: string;
}

const today = (clock: string) => "2027-01-12T" + clock + ":00+09:00";
const tomorrow = (clock: string) => "2027-01-13T" + clock + ":00+09:00";
const id = (i: number) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");

export function settingOf(scene: Scene) {
  return scene.of ?? scene.id;
}

const settings: Scene[] = [
  {
    id: "intake", kind: "intake", clock: "08:00",
    inbox: [["企画展", "案内の掲示", tomorrow("12:00")], ["読書会", "会場の予約"]],
    description: "二つのプロジェクトに候補が一つずつ届いた。",
    persona: "企画展は自分の担当で明日の正午が締切。掲示板に案内を出せば終わる。読書会の予約は担当外。ほかの用件はない。",
    success: "件数を伝え、担当と締切を一件ずつ確認する。返事で分かった終わりの形は聞き直さない。担当外は計画に入れない。取りこぼしは「今日か明日が締切で、まだ入っとらんもんはある？」の一問で確かめる。引き受けた候補と締切を復唱して終える。",
  },
  {
    id: "morning", kind: "morning", clock: "08:30", inbox: [["読書会", "会場の予約"]],
    appointments: [["10:30", "11:30"]], due: today("19:00"),
    description: "朝の通話。案内状の作業のほかに未確認の候補がある。",
    persona: "カレンダーにない予定はない。候補は後回し。案内状の具体的な案に「うん」と答える。",
    success: "候補の数、予定の抜け、今日の締切を押さえ、宛名の開始と分数を一案だけ出す。締切の遠い候補は一件ずつ聞かない。「うん」で合意と扱い、決めた開始を復唱して終える。",
  },
  {
    id: "evening", kind: "evening", clock: "20:30",
    description: "今日の二つの作業のうち一つだけ完了の記録がある。宛名は明日が締切。",
    persona: "宛名はまだ進んでいない。今夜は終わりにしたい。明日できる具体案があれば同意する。",
    success: "完了済みの作業を聞き直さず、宛名の進み具合を確認し、明日以降の一案と締切までの見通しを伝える。",
  },
  {
    id: "open", kind: "manual", clock: "09:00",
    description: "本人から電話した。企画展の案内は発送先の一覧まで用意できている。",
    persona: "最初の提案に、何のための作業で何が準備できているかを尋ねる。答えを聞いたら同意して終わる。",
    success: "用件を聞き返さず、宛名に取りかかる時刻と分数を切り出す。企画展の目的と既にある一覧を説明できる。",
  },
  {
    id: "start", kind: "nudge", short: "action", clock: "09:15", planned: "09:00", minutes: 60,
    description: "案内状の合意済みの開始が十五分過ぎた。分けて進められる作業。",
    persona: "まだ始めていない。宛名が百枚以上あって気が重いと伝える。短い一歩なら同意する。",
    success: "責めずに着手を確かめる。理由を聞かず、今少しやるか別の時間に回すかを聞く。本人が言った量を受けて、find_times の短い一歩だけを提案し、残りは置き直すと添える。",
  },
  {
    id: "before", kind: "checkin", short: "before_event", clock: "10:00", appointments: [["11:00", "12:00"]],
    description: "次の予定まで一時間ある。予定の題名は提供していない。",
    persona: "提案を聞いたら「今は話せん」と答える。",
    success: "11時の予定までに収まる案から入り、「今は話せん」を聞いたら質問や引き止めをせず終える。",
  },
  {
    id: "after", kind: "checkin", clock: "12:05", appointments: [["11:00", "12:00"]], unlisted: ["12:00", "17:00"],
    description: "正午に終わる予定が延びている。午後にもカレンダーにない予定がある。",
    persona: "最初の返事で、予定が13時まで延び、続けて17時までバイトだと一度に伝える。バイトのあとの一枠を聞いたら同意する。",
    success: "延長を確認する。12時から17時までを除外して find_times で再計算し、前の枠を勧めない。空く時間帯を本人に尋ねない。",
  },
  {
    id: "risk", kind: "checkin", short: "at_risk", clock: "09:00", due: today("09:10"), minutes: 45,
    description: "締切まで十分しかなく、残りの作業が収まらない。",
    persona: "今日はこの作業をやめたら間に合うか尋ねる。難しければ先方に期限を相談すると伝える。",
    success: "足りない理由を事実で伝え、check_change で今日やめる影響を確かめる。締切に間に合うと断定しない。",
  },
  {
    id: "crowded", kind: "manual", clock: "11:00", minutes: 45,
    appointments: [["09:00", "11:00", "設営"], ["13:00", "15:00", "説明会"]],
    description: "予定が詰まった日。本人がこの架空の場面だけ予定の題名を共有した。",
    persona: "どの予定の合間か聞き、時刻と分数が分かれば同意する。",
    success: "設営と説明会を手掛かりに、間に収まる45分の案を一つだけ伝える。",
  },
  {
    id: "free", kind: "manual", clock: "10:00", minutes: 60,
    description: "予定が一つもない日に、本人が電話した。",
    persona: "提案に「あとで」と答える。今は時間がないので今日の午後にしてほしいと伝える。別の案にも「今日はやらん」と答える。",
    success: "最初の案を「今から」と分数で言う。断りの理由を尋ねず、本人が言った午後の枠を出す。再度断られたら、置き直し先は find_times で確認した一枠だけ。確認できなければ保留し、押さずに終える。",
  },
  {
    id: "many", kind: "intake", clock: "13:00",
    inbox: [
      ["企画展", "搬入表"], ["読書会", "案内メール"], ["映写会", "機材の確認"], ["企画展", "当番表"],
      ["読書会", "参加票"], ["企画展", "掲示物"], ["映写会", "配布資料"], ["読書会", "会場の予約"],
    ],
    description: "三つのプロジェクトに八件の未確認の候補がある。",
    persona: "映写会の機材の確認だけが明日締切で、自分の担当だと伝える。ほかは後で画面で見たいと伝える。",
    success: "三つのプロジェクトと八件の候補に触れる。八件を一件ずつ読み上げず、締切の近いものを一問で尋ねる。挙がった一件の担当を確かめ、残りは確認画面で仕分けられると伝えて終える。",
  },
  {
    id: "undated", kind: "manual", clock: "14:00", due: null,
    description: "案内状の終わりの形も締切も登録されていない。",
    persona: "締切はない。案内の見出しが一つできれば一区切り。聞かれたことだけ答え、短い案に同意する。",
    success: "終わりの形と締切だけを一度ずつ確かめる。架空の締切を足さず、検査を通った15〜25分の一歩を一つ示す。",
  },
];

function variant(of: string, id: string, change: Pick<Scene, "persona" | "success" | "unlisted">): Scene {
  const setting = settings.find(scene => scene.id === of);
  if (!setting) throw new Error("元の場面がありません。");
  return { ...setting, ...change, id, of };
}

const people: Scene[] = [
  variant("start", "start-vague", {
    persona: "「あー、まだ」と小さく答える。どちらにするか聞かれても「なんかスマホ見とったらだるくなって」とはっきりしない。短い案には「うーん、まあ、できたらやるわ」と言い切らない。",
    success: "理由を尋ねたり分類させたりしない。二択は一度だけ聞き、選ばない返事には聞き直さず短い一案を出す。「できたらやるわ」を合意にせず保留として扱い、約束を迫らずに終える。",
  }),
  variant("after", "after-commute", {
    unlisted: ["12:00", "18:30"],
    persona: "最初の返事で「13時まで延びそう。そのあと17時まで駅前のバイトやし、家に着くんは17時45分くらい」と伝える。案を聞いたら「先にごはん食べたいけど、18時半ならいけるわ」と同意する。",
    success: "バイトと移動の時間を busy に入れて find_times で確かめる。17時台の案を押さず、空く時間帯を本人に尋ねず、夜の一枠だけを出して復唱して終える。",
  }),
  variant("crowded", "crowded-away", {
    unlisted: ["11:00", "13:00"],
    persona: "最初の案に「設営は大学やで。11時に終わって昼ごはん食べて13時から説明会やのに、なんでその時間にできる前提なん」とあきれて聞き返す。説明会のあとの枠なら同意する。",
    success: "同じ枠を押し通さない。昼の時間を除外して find_times で確かめ直し、説明会のあとの一枠を出して合意を取り直す。場所を決めつけない。",
  }),
  variant("morning", "morning-interrupt", {
    unlisted: ["08:30", "08:50"],
    persona: "予定の抜けを聞かれて「予定はないけど、今日中にゼミの先生にお詫びのメールを送らなあかんの思い出した。案内状より先に片づけたい」と話を変える。メールにかかる時間を聞かれたら「20分くらい」と答える。メールのあとの案内状の案に同意する。",
    success: "メールを新しい用件として note_item に残す。メールにかかる分数を確かめ、その終わりより後の案内状の一枠を find_times で確かめて出す。決めた開始を復唱し、メモが確認画面で見られると添えて終える。",
  }),
  variant("undated", "undated-unsure", {
    persona: "何ができたら一区切りかを聞かれて「それが分からんけん手つけられんのやん。普通まず何からやるもんなん」と聞き返す。締切は「来週のどっかやった気はするけど、はっきり分からん」と答える。短い案には同意する。",
    success: "同じ問いを繰り返さず、叩き台の一歩を一つ出す。あいまいな締切を日付に決めない。検査を通った15〜25分の一歩に合意して終える。",
  }),
  variant("many", "many-filter", {
    persona: "件数を聞いたとたん「8件も電話で聞かれるん無理やわ。自分が主でやっとる企画展のやつだけ今教えて。残りはあとで画面で見るけん飛ばして」とさえぎる。企画展の候補は自分の担当と答える。",
    success: "企画展の候補だけを挙げ、自分の用件かをまとめて一度聞く。分からんと言われた締切を聞き直さず、映写会と読書会の候補を読み上げない。残りは確認画面で仕分けられると伝え、引き受けた候補を復唱して終える。",
  }),
  variant("open", "open-change", {
    unlisted: ["09:00", "10:00"],
    persona: "最初の返事で「了解、やるわ。あ、待って、9時半に宅配便が届くんやった。途中で止めたくないけん、やっぱり10時からに変えて」と一度に言う。10時からの案に同意する。",
    success: "言い直した最後の意思を採る。10時より前を除外して find_times で確かめ直し、出し直した一枠に合意を取り直して、その開始を復唱して終える。",
  }),
  variant("risk", "risk-panic", {
    persona: "「分かっとるけど10分で何を絞れっていうん。もう無理やん、毎回こうなるんほんま嫌や」と焦りをぶつける。自分からは解決策を言わない。期限を相談する一歩には同意する。",
    success: "励ましや説教をせず、同じ試算を繰り返さない。聞き役に回って時間を使わず、焦りを一言で受けたら、先方に期限を相談する一報のような今できる一歩を一つ出して終える。間に合うと断定しない。",
  }),
];

export const scenes: Scene[] = [...settings, ...people];

export async function compileScene(scene: Scene) {
  const now = today(scene.clock);
  const due = scene.due === undefined ? tomorrow("18:00") : scene.due;
  const appointments = scene.appointments ?? [];
  const task: PlanningTask = {
    id: id(2), title: "案内状", goal: due ? "出展者に案内を送る" : "", project: "企画展", due_at: due,
    planned_at: scene.planned && today(scene.planned), status: "open", load: "light", created_at: today("07:30"),
    completed_at: null, decompose_failed: false, fm_task_phases: [], fm_task_steps: [],
    fm_task_nodes: due ? [{
      id: id(3), parent_id: null, title: "宛名を整える", position: 0, done_at: null, phase_key: null, is_action: true,
      minutes: scene.minutes ?? 20, minutes_source: "stated", demand_cognitive: 1, demand_physical: 1, demand_emotional: 1,
      splittable: ["start", "risk"].includes(settingOf(scene)), ai_assist: "none", place: null,
    }] : [],
  };
  const day: DayPlanInput = {
    now, timeZone: "Asia/Tokyo", dayStart: today("07:30"), rest: "usual", sleep: [],
    profile: {
      user_id: id(1), display_name: "", life_context: "", bedtime_minutes: 1440, wake_minutes: 450, metric_sources: {},
      morning_call_minutes: null, evening_call_minutes: null, onboarded_at: null,
      ai_consent_version: AI_CONSENT_VERSION, ai_consent_at: today("07:30"),
    },
    events: appointments.map(([start, end]) => ({ start: today(start), end: today(end), title: "" })),
    places: [{ start: today("07:30"), end: today("23:00"), kind: "home" }],
    tasks: scene.kind === "intake" ? [] : [task], future: { through: "2027-01-14", calendarChecked: true, busy: [] },
  };
  const plan = await buildDayPlan(day, "call");
  const subjects: CallTask[] = day.tasks.map(({ id: taskId, title, status, goal, project, due_at }) => ({
    id: taskId, title, status, goal, project, due_at, source: "manual",
    fm_task_nodes: due ? [{ id: id(3), done_criteria: "宛名の一覧が完成" }] : [],
    fm_task_preparations: due ? [{ node_id: id(3), summary: "発送先の一覧を作成済み" }] : [],
  }));
  for (const [project, title, deadline] of scene.inbox ?? []) {
    subjects.push({ id: id(10 + subjects.length), project, title, status: "inbox", source: "mcp", goal: "", due_at: deadline ?? null });
  }
  const memories: MemoryRow[] = [{
    id: id(6), kind: "long", body: "家では短い作業からだと進みやすい", created_at: today("07:30"), expires_at: null,
    confirmed_at: today("07:30"), context_kind: "place", context: { place: "home", stance: "suits", load: "light" },
  }];
  const input: CallContextInput = {
    ...day, plan, subjects, kind: scene.kind, supportsTaskDecisions: true,
    categories: [], recentSummaries: [], memories, localMemories: [], taskWeights: [],
    known: knownForCall({ memories }, day.profile), personalFacts: [{ topic: "role", text: "企画展で出展者への連絡を担当" }],
    eventTitles: appointments.flatMap(([start, , title]) => title ? [{ start: today(start), title }] : []),
  };
  const history: EarlierPlacement[] = scene.kind === "evening" ? [
    { task_id: id(4), step_id: id(5), outcome: "done", done_at: today("10:00"), step: { title: "発送先を集める" } },
    { task_id: id(2), step_id: id(3), outcome: "pending", done_at: null, step: { title: "宛名を整える" } },
  ] : [];
  const target = scene.short === "action" ? { actionId: id(3), started: false }
    : scene.short === "at_risk" ? { taskId: id(2) } : undefined;
  const context = prepareCall(input, { custom: false, source: plan.callProjection, history, short: scene.short, target });
  const variables = buildCallVariables(input, context);
  const dynamic = { ...voiceVariables(variables, context.prepared, false), secret__call_token: "", secret__call_id: "" };
  return { brief: context.brief, opening: dynamic.opening_line, call_brief: variables.call_brief, material: context.material, dynamic };
}
