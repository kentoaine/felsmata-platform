import type { PlacementCapacity } from "./condition-placement.js";
import type { LifeDefense } from "./defense.js";
import type { DelayedTaskProposal, ThroughputEstimate } from "./planning-history.js";
import type { ProtectionPolicy } from "./protection.js";
import type { TaskKind } from "./task-kinds.js";

// 生活リズムのエンジンの入出力。時刻はすべて ISO 8601（オフセット付き）の文字列でやり取りし、
// 内部ではエポックミリ秒で計算する。

export type Chronotype = "early" | "intermediate" | "late";

/** 予定の分類。授業や研究室のコアタイムなど、動かせない予定は fixed: true。 */
export type EventCategory = "class" | "lab" | "work" | "commute" | "personal" | "meal" | "free" | "unknown";

export interface CalendarEvent {
  id: string;
  calendarUID?: string;
  originalStart?: string;
  seriesId?: string;
  /** Confirmed venue and inbound travel time, when the calendar supplies them. */
  location?: string;
  travelBeforeMinutes?: number;
  title: string;
  start: string;
  end: string;
  allDay?: boolean;
  category: EventCategory;
  /** 授業・コアタイム・バイトなど、時刻を動かせない予定。 */
  fixed: boolean;
}

export interface SleepRecord {
  /** 起床した日（ローカル日付、YYYY-MM-DD）。 */
  date: string;
  start: string;
  end: string;
  /** 実際に眠っていた分数。ウェアラブルがなければ start〜end の差。 */
  asleepMinutes?: number;
  source: "wearable" | "call";
}

export interface TaskItem {
  id: string;
  title: string;
  dueAt?: string;
  /** 締切順と予定の確認範囲を変えずに、作業を置く期限だけを早める。 */
  workUntil?: string;
  /** 未完了の行動の個数。 */
  remainingActions: number;
  provisional?: boolean;
  planningGaps?: { confirmCount?: boolean; missingQuantityFor?: TaskKind; breakdown: boolean };
  /** 1 is the highest priority; used to break equal deadlines. */
  priority?: number;
  load?: number;
  /** Outstanding prerequisite IDs. The owner adapter removes verified completions. */
  prerequisiteTaskIds?: string[];
  waitingOnOthers?: boolean;
  importance?: 1 | 2 | 3;
  urgency?: 1 | 2 | 3;
  splittable?: boolean;
  deadlineFlexible?: boolean;
  firstStep?: string;
  status?: "planned" | "open" | "active";
  location?: string;
  equipment?: string[];
  projectId?: string;
}

export interface MealStatus {
  eaten: boolean;
  at?: string;
}

export type MealClockMinutes = Partial<Record<"breakfast" | "lunch" | "dinner", number>>;

export interface Profile {
  /** 目標睡眠時間（分）。7時間（420分）を下回らない。 */
  sleepNeedMinutes: number;
  /** 初回通話で本人が確認した目標か。未確認なら計画値は仮置き。 */
  sleepGoalConfirmed?: boolean;
  /** 本人の就寝希望（ローカル分）。必要睡眠と両立しない場合は相談する。 */
  preferredBedtimeMinute?: number;
  chronotype: Chronotype | null;
  /** 起きてから最初の固定予定までに要る支度と移動（分）。 */
  prepMinutes: number;
  /** 寝つきの余裕（分）。 */
  sleepLatencyMinutes: number;
  /** 寝る準備を始めてから就寝までの時間（分）。 */
  windDownMinutes: number;
  /** 起床時刻をいつもの時刻からずらしてよい幅（分）。 */
  wakeDriftMinutes: number;
  /** 昼寝を勧めてよい時間帯の終わり（ローカル、0時からの分）。 */
  napLatestStartMinute: number;
  /** 固定予定がない日の起床の目安（ローカル、0時からの分）。 */
  defaultWakeMinute: number;
  /** 本人が明示した起床時刻。過去の中央値や許容ずれより優先する。 */
  fixedWakeMinute?: number;
}

export interface RhythmInput {
  /** 計画を作る日（ローカル日付、YYYY-MM-DD）。 */
  date: string;
  timeZone: string;
  now: string;
  profile: Profile;
  reserveMorningPrep?: boolean;
  /** 今日と明日の予定。 */
  events: CalendarEvent[];
  noTaskIntervals?: { start: string; end: string }[];
  /** 新しい順でなくてよい。最大14日分を想定。 */
  sleep: SleepRecord[];
  offerRest?: boolean;
  /** 昨夜の就寝だけを本人が答えた場合の日時。睡眠時間や起床時刻は推定しない。 */
  reportedBedtime?: string;
  /** 本人が日付を指定した起床予定。通常の起床設定や実測睡眠とは別。 */
  wakeOverrides?: Array<{ date: string; wakeMinute: number }>;
  tasks: TaskItem[];
  /** Only these dated windows establish the availability of required resources. */
  resources?: { start: string; end: string; location?: string; equipment?: string[] }[];
  /** Previously proposed work is a preference, never a reservation. */
  previousWork?: { taskId: string; start: string; end: string }[];
  /** Known horizon is exclusive. Future windows have already excluded fixed and protected time. */
  futureAvailability?: {
    knownThrough: string;
    intervals: { start: string; end: string }[];
    reserved?: { taskId: string; start: string; end: string }[];
    excluded?: { taskId: string; start: string; end: string }[];
  };
  todayCapacity?: PlacementCapacity;
  futureCapacity?: PlacementCapacity;
  /** 同期時刻だけで睡眠の鮮度は判断しない。睡眠自身の終了日時も確認する。 */
  healthObservedAt?: string;
  /** 出典を確認できた当日の途中集計。古い値から達成/未達を決めない。 */
  activity?: { status: DataFreshness; goalStatus: "met" | "in_progress" | "unknown" };
  weather?: {
    observedAt: string;
    /** 天気を取得した地点の観測時刻。旧payloadで欠落した場合は現在地未確認。 */
    locationObservedAt?: string;
    temperatureC?: number;
    humidity?: number;
    pressureHpa?: number;
    weatherCode?: number;
  };
  meals: { breakfast?: MealStatus; lunch?: MealStatus; dinner?: MealStatus };
  mealClockMinutes?: MealClockMinutes;
  /** 本人がこの計画の日だけ変更した提案。実績・恒久的なプロフィールとは別。 */
  adjustments?: PlanAdjustment[];
  protection?: ProtectionPolicy;
}

export type ActionKind =
  | "wake" | "breakfast" | "lunch" | "dinner" | "nap" | "task" | "walk" | "windDown" | "sleep"
  | "bath" | "charge" | "reattach";

export interface PlanAdjustment {
  targetId: string;
  kind: ActionKind;
  taskId?: string;
  originalStart: string;
  originalEnd?: string;
  action: "move" | "cancel";
  start?: string;
  end?: string;
}

/** 公開後の提案の識別子。エンジン内で生成せず、所有者別のレジストリが発行する。 */
export interface PlanTarget {
  id: string;
  revision: string;
  kind: ActionKind;
  taskId?: string;
  originalStart: string;
  originalEnd?: string;
  start: string;
  end?: string;
  status: "active" | "cancelled" | "retired";
  adjustmentId?: string;
  title?: string;
}

/** 計画の根拠に使った文献。 */
export type EvidenceKey =
  | "watson2015" | "vanDongen2003" | "belenky2003" | "phillips2017" | "windred2024"
  | "haghayegh2019" | "stutz2019" | "craven2022"
  | "brooksLack2006" | "drake2013" | "chang2015" | "youngstedt2019" | "wehrens2017" | "smarrSchirmer2018"
  | "gu2020" | "duan2021" | "plews2013" | "saw2016" | "banks2010" | "lowe2017" | "vanDongen2004"
  | "buchheit2014" | "altini2021" | "cohen2010" | "limDinges2010" | "hirshkowitz2015"
  | "hilditchMcHill2019" | "monk2005" | "albulescu2022";

export type SlotChoice = "nap" | "task" | "walk";

export interface SlotCandidate {
  choice: SlotChoice;
  start: string;
  end: string;
  title: string;
  reason: string;
  taskId?: string;
  evidence: EvidenceKey[];
  /** ルールでの優先度。AI が選ばなかったときはこれが高いものを使う。 */
  score: number;
}

export interface FreeSlot {
  id: string;
  targetId?: string;
  start: string;
  end: string;
  candidates: SlotCandidate[];
  /** 選ばれた候補。候補がなければ null。 */
  chosen: SlotCandidate | null;
  chosenBy: "ai" | "rule" | null;
}

export interface Anchor {
  kind: ActionKind;
  targetId?: string;
  at: string;
  title: string;
  evidence: EvidenceKey[];
}

export interface NowAction {
  kind: ActionKind;
  /** Stable task identity; never resolved from its display title. */
  taskId?: string;
  title: string;
  reason: string;
  start?: string;
  end?: string;
  evidence: EvidenceKey[];
}

export interface RhythmPlan {
  delayedTaskProposals?: DelayedTaskProposal[];
  throughput?: ThroughputEstimate;
  /** Proposed work by deadline. Dates beyond the known calendar horizon are never booked. */
  deadlineAllocations?: DeadlineAllocation[];
  /** 空き時間ごとの選択(昼寝など)より前の配分。今日の予算を置く側が、選択に左右されずに読める。 */
  plannedAllocations?: DeadlineAllocation[];
  /** The latest rebuild of this local day that moved deadline work. */
  deadlineChanges?: PlanChange[];
  snapshotId?: string;
  targets?: PlanTarget[];
  date: string;
  timeZone: string;
  generatedAt: string;
  /** 翌朝の起床の目安。 */
  wakeTomorrow: string;
  /** 何時までには寝るか。 */
  latestBedtime: string;
  windDown: string;
  caffeineCutoff: string;
  anchors: Anchor[];
  slots: FreeSlot[];
  now: NowAction | null;
  /** 昨夜の睡眠が目標より何分短かったか（短くなければ 0）。 */
  sleepDebtMinutes: number;
  questions?: PlanningQuestion[];
  contextFreshness?: { sleep: DataFreshness; weather: DataFreshness };
  sleepPlanning?: SleepPlanning;
  lifeDefense?: LifeDefense;
}

export interface PlanChange {
  taskId: string;
  kind: "added" | "removed" | "more_today" | "less_today" | "moved";
  todayBefore: number;
  todayAfter: number;
  /** The allocator's own explanation of the new placement. Null when the task left the plan. */
  reason: string | null;
}

export interface DeadlineAllocation {
  taskId: string;
  dueAt: string;
  remainingActions: number;
  todayActions: number;
  days: { date: string; actionCount: number }[];
  unplacedActions: number;
  horizonComplete: boolean;
  provisional?: boolean;
  reason: string;
  /** Other tasks with automatically assigned work before this deadline. Omitted for incomplete/provisional forecasts. */
  competingWork?: { taskId: string; actionCount: number }[];
}

/** 観察傾向は必要睡眠量や診断ではない。14日・最低3夜は製品上の観察窓。 */
export interface SleepPlanning {
  goalMinutes: number;
  goalConfirmed: boolean;
  baseline: { windowDays: 14; observedNights: number; missingNights: number;
    bedtimeMinute: number | null; wakeMinute: number | null; sleepMinutes: number | null };
  wakeSource: "confirmed" | "history" | "default" | "schedule";
  bedtimeAdvanceMinutes: number | null;
  preferredBedtimeConflict: boolean;
  conflictingEventIds: string[];
  needsReplanning: boolean;
}

export type DataFreshness = "fresh" | "stale" | "missing";
export interface TaskQuestion {
  topic: "task";
  taskId: string;
  dueAt?: string;
  gap: "count" | "quantity" | "deadline" | "breakdown";
  question: string;
}

export type PlanningQuestion = TaskQuestion | {
  topic: "calendar" | "sleep" | "weather" | "bathing" | "meals" | "activity";
  mealSlots?: ("breakfast" | "lunch" | "dinner")[];
  question: string;
};

/** 空き時間ごとに候補から1つを選ぶ。AI でもルールでもよい。 */
export interface SlotChooser {
  choose(input: ChooserInput): Promise<ChooserDecision[]>;
}

export interface ChooserInput {
  now: string;
  sleepDebtMinutes: number;
  slots: { id: string; start: string; end: string; candidates: { choice: SlotChoice; title: string; reason: string }[] }[];
}

export interface ChooserDecision {
  slotId: string;
  choice: SlotChoice;
}
