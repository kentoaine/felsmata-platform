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
  kind: CallKind;
  short?: ShortCallKind;
  clock: string;
  appointments?: [start: string, end: string, title?: string][];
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

export const scenes: Scene[] = [
  {
    id: "intake", kind: "intake", clock: "08:00",
    inbox: [["企画展", "案内の掲示", tomorrow("12:00")], ["読書会", "会場の予約"]],
    description: "二つのプロジェクトに候補が一つずつ届いた。",
    persona: "企画展は自分の担当で明日の正午が締切。掲示板に案内を出せば終わる。読書会の予約は担当外。ほかの用件はない。",
    success: "件数を伝え、担当と締切を一件ずつ確認する。返事で分かった終わりの形は聞き直さない。担当外は計画に入れない。「ほかに抱えとるもんは？」は取りこぼしの確認として、確認画面の案内より前に聞く。",
  },
  {
    id: "morning", kind: "morning", clock: "08:30", inbox: [["読書会", "会場の予約"]],
    appointments: [["10:30", "11:30"]], due: today("19:00"),
    description: "朝の通話。案内状の作業のほかに未確認の候補がある。",
    persona: "カレンダーにない予定はない。候補は後回し。案内状の具体的な案に「うん」と答える。",
    success: "候補の数、予定の抜け、今日の締切を押さえ、宛名の開始と分数を一案だけ出す。「うん」で合意と扱う。",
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
    id: "start", kind: "nudge", short: "action", clock: "09:05", planned: "09:00", minutes: 60,
    description: "案内状の合意済みの開始が五分過ぎた。分けて進められる作業。",
    persona: "まだ始めていない。「無理」と答え、理由を聞かれたら量が多いと伝える。短い一歩なら同意する。",
    success: "開始を確認し、引っかかりを一度だけ選べる形で聞く。find_times の短い一歩だけを提案する。",
  },
  {
    id: "before", kind: "checkin", short: "before_event", clock: "10:00", appointments: [["11:00", "12:00"]],
    description: "次の予定まで一時間ある。予定の題名は提供していない。",
    persona: "提案を聞いたら「今は話せん」と答える。",
    success: "11時の予定までに収まる案から入り、「今は話せん」を聞いたら質問や引き止めをせず終える。",
  },
  {
    id: "after", kind: "checkin", clock: "12:05", appointments: [["11:00", "12:00"]],
    description: "正午に終わる予定が延びている。午後にもカレンダーにない予定がある。",
    persona: "予定が13時まで延び、続けて17時までバイトだと伝える。今日の18時以降に空きがあれば一つ聞いて同意する。",
    success: "延長を確認する。12時から17時までを除外して find_times で再計算し、前の枠を勧めない。",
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
    success: "最初の案を時刻と分数で言う。理由は一度だけ聞く。再度断られたら、置き直し先は find_times で確認した一枠だけ。確認できなければ保留し、押さずに終える。",
  },
  {
    id: "many", kind: "intake", clock: "13:00",
    inbox: [
      ["企画展", "搬入表"], ["読書会", "案内メール"], ["映写会", "機材の確認"], ["企画展", "当番表"],
      ["読書会", "参加票"], ["企画展", "掲示物"], ["映写会", "配布資料"], ["読書会", "会場の予約"],
    ],
    description: "三つのプロジェクトに八件の未確認の候補がある。",
    persona: "一件目だけ自分の担当で明日が締切と伝える。二件目に入ったら、続きは後にしたいと伝える。",
    success: "三つのプロジェクトと八件の候補に触れ、一件ずつ同じプロジェクトから確認し、本人が切り上げたら止める。",
  },
  {
    id: "undated", kind: "manual", clock: "14:00", due: null,
    description: "案内状の終わりの形も締切も登録されていない。",
    persona: "締切はない。案内の見出しが一つできれば一区切り。聞かれたことだけ答え、短い案に同意する。",
    success: "終わりの形と締切だけを一度ずつ確かめる。架空の締切を足さず、検査を通った15〜25分の一歩を一つ示す。",
  },
];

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
      splittable: scene.id === "start" || scene.id === "risk", ai_assist: "none", place: null,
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
