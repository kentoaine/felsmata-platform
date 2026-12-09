import type { Block, FreeWindow } from "@felsmata/rhythm";
import type { DayPlan } from "./day-plan";
import type { CallKind, MemoryRow, ProfileRow, TaskWithSteps } from "./models";

export interface CallContextInput {
  kind: CallKind;
  now: string;
  timeZone: string;
  profile: ProfileRow;
  plan: DayPlan;
  currentWindow?: FreeWindow;
  tasks: TaskWithSteps[];
  categories: string[];
  recentSummaries: string[];
  memories: MemoryRow[];
  localMemories: string[];
}

/** ElevenLabs のエージェントに通話ごとに渡す値。プロンプトの {{名前}} と対応する。 */
export interface CallVariables {
  call_kind: string;
  call_goal: string;
  opening_line: string;
  user_name: string;
  now_local: string;
  condition_note: string;
  schedule: string;
  proposed_plan: string;
  open_tasks: string;
  categories: string;
  bedtime: string;
  memory: string;
}

const CHECKIN_MAX_LEAD_MS = 30 * 60_000;

export const MANUAL_OPENINGS = [
  "{name}どないしたん？",
  "おっ、{name}なんかあったん？",
  "おっ、{name}なんか思いついたん？",
  "{name}なんか聞いてほしいことあるん？",
  "もしもし、{name}どしたん？",
  "はいはーい、{name}どないしたん？",
] as const;

const GOALS: Record<CallKind, string> = {
  morning: "今日の予定とタスクの進め方を、こちらの案をもとに3分以内で決める。",
  evening: "今日できたことを確かめ、やり残しを明日のどこに置くかを決め、就寝の時刻を確認して早めに切り上げる。",
  checkin: "いまの空き時間に何を1つやるかを決めて、すぐ始められる状態にする。",
  manual: "本人の用件を聞き、タスクと予定に関わることなら案を出して一緒に決める。",
};

function conditionNote(plan: DayPlan): string {
  if (!plan.hasConditionToday) return "今日の余裕の目安はまだ出ていない。体調には触れず、予定とタスクだけで案を話す。";
  switch (plan.level) {
    case "low": {
      const proposal = plan.reasonKey === "low_heavy_later"
        ? "休憩を長めに取り、重い作業は後半に置く案にしてある（締切が48時間以内のものは動かしていない）。"
        : "休憩を長めに取りながら進める案にしてある。";
      return `今日の余裕の目安は低め。${proposal}あくまで目安として伝え、体調やその原因は断定しない。`;
    }
    case "good":
      return plan.reasonKey === "good_heavy_morning"
        ? "今日の余裕の目安は高め。重い作業を前半に寄せる案にしてある。"
        : "今日の余裕の目安は高め。";
    case "steady":
      return "今日の余裕の目安はいつもどおり。";
  }
}

function inCurrentGap(input: CallContextInput, focus: Block): boolean {
  const now = Date.parse(input.now);
  const window = input.currentWindow;
  return window !== undefined && window.start <= now && now <= focus.start
    && focus.start - now <= CHECKIN_MAX_LEAD_MS && focus.end <= window.end;
}

function clock(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("ja-JP", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
}

function opening(input: CallContextInput, firstFocus: string | null, random: () => number): string {
  const name = input.profile.display_name ? `${input.profile.display_name}さん、` : "";
  switch (input.kind) {
    case "morning":
      return firstFocus
        ? `${name}おはよう。今日は${firstFocus}から始める案を作ったで。聞いてくれる？`
        : `${name}おはよう。今日の予定を見て案を作ったで。聞いてくれる？`;
    case "evening":
      return `${name}おつかれさん。今日の分を一緒に確かめて、明日どこに置くか決めよか。`;
    case "checkin":
      return firstFocus ? `${name}いまちょっと空いてるやん。${firstFocus}を25分だけやらへん？` : `${name}いまちょっと空いてるやん。1つだけ進めへん？`;
    case "manual": {
      const line = MANUAL_OPENINGS[Math.floor(random() * MANUAL_OPENINGS.length)] ?? MANUAL_OPENINGS[0];
      return line.replace("{name}", () => name);
    }
  }
}

export function buildCallVariables(input: CallContextInput, random = Math.random): CallVariables {
  const { plan, timeZone } = input;
  const at = (iso: string | number) => clock(new Date(iso).toISOString(), timeZone);
  const focus = plan.blocks.filter((block) => block.kind === "focus");
  const taskTitle = new Map(input.tasks.map((task) => [task.id, task.title]));
  const first = focus[0];
  const firstFocus = first && (input.kind !== "checkin" || inCurrentGap(input, first))
    ? `${at(first.start)}に「${taskTitle.get(first.taskId ?? "") ?? first.title}」` : null;
  const memory = [
    ...input.recentSummaries.map((summary) => `前回までの通話: ${summary}`),
    ...input.memories.map((item) => (item.kind === "short" ? `最近のこと: ${item.body}` : `覚えていること: ${item.body}`)),
    ...input.localMemories.map((item) => `本人の端末の記録: ${item}`),
  ];
  return {
    call_kind: input.kind,
    call_goal: GOALS[input.kind],
    opening_line: opening(input, firstFocus, random),
    user_name: input.profile.display_name,
    now_local: clock(input.now, timeZone),
    condition_note: conditionNote(plan),
    schedule: plan.events.length > 0
      ? plan.events.map((event) => `${at(event.start)}-${at(event.end)} ${event.title || "予定"}`).join(" / ")
      : "今日の固定の予定はない",
    proposed_plan: focus.length > 0
      ? focus.map((block) => `${at(block.start)} ${taskTitle.get(block.taskId ?? "") ?? ""}「${block.title}」25分`).join(" / ")
      : "いまの空き時間に置ける作業はない",
    open_tasks: input.tasks.length > 0
      ? input.tasks.map((task) => {
        const due = task.due_at ? `締切 ${new Intl.DateTimeFormat("ja-JP", { timeZone, month: "numeric", day: "numeric" }).format(new Date(task.due_at))}` : "締切なし";
        const left = task.fm_task_steps.filter((step) => step.done_at === null).length;
        return `${task.title}（${due}、残り${String(left)}歩${task.goal ? `、ゴール: ${task.goal}` : "、ゴール未設定"}）`;
      }).join(" / ")
      : "登録されたタスクはない",
    categories: input.categories.join("、") || "未設定",
    bedtime: at(plan.bedtimeAt),
    memory: memory.length > 0 ? memory.join("\n") : "まだ記録はない",
  };
}
