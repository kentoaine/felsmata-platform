import { weekStart, type weeklyLoadWithTasks } from "./group-load";

type WeeklyLoad = Awaited<ReturnType<typeof weeklyLoadWithTasks>>;
type OpenTeamTask = WeeklyLoad["tasks"][number];

export const selectionReasons = ["light_week", "few_due_in_week", "fewer_recent_requests", "fewest_tasks", "done_same_type"] as const;
export const reviewActions = ["reduce_scope", "discuss_deadline"] as const;

// 今週期限の追加依頼数の経験則。確定した担当は週負荷に反映済みなので、返答待ちと今回の提案でこの枠を使う。
const weeklyAllowance = { light: 2, normal: 1 };

interface Candidate {
  id: string;
  load: keyof typeof weeklyAllowance;
  open: number;
  due: Map<string, number>;
  remaining: number;
  accepted: number;
  reserved: number;
}

export interface DistributionHistory {
  accepted: ReadonlyMap<string, number>;
  experienced: ReadonlyMap<string, readonly string[]>;
}

interface Criteria {
  week: string | null;
  recent: (candidate: Candidate) => number;
  experienced: readonly string[];
}

function byDeadline(a: OpenTeamTask, b: OpenTeamTask) {
  if (a.due_at === b.due_at) return a.id.localeCompare(b.id);
  if (a.due_at === null) return 1;
  if (b.due_at === null) return -1;
  return a.due_at < b.due_at ? -1 : 1;
}

function dueCount(candidate: Candidate, week: string) {
  return candidate.due.get(week) ?? 0;
}

function addDeadline(candidate: Candidate, week: string) {
  candidate.due.set(week, dueCount(candidate, week) + 1);
}

function reserve(candidate: Candidate, dueWeek: string | null, thisWeek: string) {
  candidate.open++;
  candidate.reserved++;
  if (dueWeek) addDeadline(candidate, dueWeek);
  if (dueWeek === thisWeek) candidate.remaining = Math.max(0, candidate.remaining - 1);
}

// 返答待ちと今回の提案も引き受けに数え、引き受けが少ない人に依頼が集まるのを防ぐ。記録に差がなければ比べない。
function recentRequests(eligible: Candidate[]) {
  const differs = new Set(eligible.map(person => person.accepted)).size > 1;
  return (candidate: Candidate) => differs ? candidate.accepted + candidate.reserved : 0;
}

function compare(a: Candidate, b: Candidate, { week, recent, experienced }: Criteria) {
  if (a.load !== b.load) return a.load === "light" ? -1 : 1;
  const due = week ? dueCount(a, week) - dueCount(b, week) : 0;
  const experience = Number(experienced.includes(b.id)) - Number(experienced.includes(a.id));
  return due || recent(a) - recent(b) || a.open - b.open || experience || a.id.localeCompare(b.id);
}

function reasonsFor(chosen: Candidate, eligible: Candidate[], { week, recent, experienced }: Criteria) {
  const reasons: (typeof selectionReasons)[number][] = [];
  if (chosen.load === "light") reasons.push("light_week");
  if (week && eligible.every(person => dueCount(person, week) >= dueCount(chosen, week))) reasons.push("few_due_in_week");
  const counts = eligible.map(recent);
  if (recent(chosen) === Math.min(...counts) && recent(chosen) < Math.max(...counts)) reasons.push("fewer_recent_requests");
  if (eligible.every(person => person.open >= chosen.open)) reasons.push("fewest_tasks");
  if (experienced.includes(chosen.id) && eligible.some(person => !experienced.includes(person.id))) reasons.push("done_same_type");
  return reasons;
}

function teamAvailability({ tasks, week, members }: WeeklyLoad, waiting: ReadonlyMap<string, string>,
  accepted: DistributionHistory["accepted"]) {
  const candidates = new Map<string, Candidate>();
  for (const { userId, load, level, openTasks, dueTasks } of members) {
    if (load === "heavy" || level === "low") continue;
    candidates.set(userId, {
      id: userId, load, open: openTasks, due: new Map([[week.start, dueTasks]]), remaining: weeklyAllowance[load],
      accepted: accepted.get(userId) ?? 0, reserved: 0,
    });
  }
  const unassigned: OpenTeamTask[] = [];
  for (const task of tasks) {
    if (task.assignments.length) {
      if (!task.due_at || (task.due_at >= week.start && task.due_at <= week.end)) continue;
      const dueWeek = weekStart(task.due_at);
      for (const { user_id } of task.assignments) {
        const candidate = candidates.get(user_id);
        if (candidate) addDeadline(candidate, dueWeek);
      }
      continue;
    }
    const recipient = waiting.get(task.id);
    if (!recipient) {
      unassigned.push(task);
      continue;
    }
    const candidate = candidates.get(recipient);
    if (candidate) reserve(candidate, task.due_at && weekStart(task.due_at), week.start);
  }
  return { people: Array.from(candidates.values()), unassigned };
}

export function suggestDistribution(load: WeeklyLoad,
  requests: readonly { task_id: string; user_id: string }[] = [],
  options: ReadonlyMap<string, ReadonlySet<string>> = new Map(),
  history: DistributionHistory = { accepted: new Map(), experienced: new Map() }) {
  const waiting = new Map(requests.map(request => [request.task_id, request.user_id]));
  const { people, unassigned } = teamAvailability(load, waiting, history.accepted);
  const capacity = people.reduce((sum, person) => sum + person.remaining, 0);
  let dueThisWeek = 0;
  const suggestions = unassigned.sort(byDeadline).map(({ id, due_at }) => {
    const dueWeek = due_at && weekStart(due_at);
    const thisWeek = dueWeek === load.week.start;
    if (thisWeek) dueThisWeek++;
    const available = options.get(id);
    const experienced = history.experienced.get(id) ?? [];
    const listed = experienced.length ? { experienced_user_ids: experienced } : {};
    const eligible = people.filter(person => (!thisWeek || person.remaining > 0) && (!available || available.has(person.id)));
    if (!eligible.length) return { task_id: id, user_id: null, reason: "no_candidate", ...listed } as const;
    const criteria = { week: dueWeek, recent: recentRequests(eligible), experienced };
    const chosen = eligible.reduce((a, b) => compare(a, b, criteria) <= 0 ? a : b);
    const reasons = reasonsFor(chosen, eligible, criteria);
    reserve(chosen, dueWeek, load.week.start);
    return { task_id: id, user_id: chosen.id, reason: "fewest_tasks", reasons, ...listed } as const;
  });
  const count = dueThisWeek - capacity;
  return { suggestions, ...(count > 0 ? { shortfall: { count, actions: reviewActions } } : {}) };
}
