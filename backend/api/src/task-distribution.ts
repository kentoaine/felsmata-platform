import { weekStart, type weeklyLoadWithTasks } from "./group-load";

type WeeklyLoad = Awaited<ReturnType<typeof weeklyLoadWithTasks>>;
type OpenTeamTask = WeeklyLoad["tasks"][number];

export const selectionReasons = ["light_week", "few_due_in_week", "fewest_tasks"] as const;
export const reviewActions = ["reduce_scope", "discuss_deadline"] as const;

// 今週期限の追加依頼数の経験則。確定した担当は週負荷に反映済みなので、返答待ちと今回の提案でこの枠を使う。
const weeklyAllowance = { light: 2, normal: 1 };

interface Candidate {
  id: string;
  load: keyof typeof weeklyAllowance;
  open: number;
  due: Map<string, number>;
  remaining: number;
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
  if (dueWeek) addDeadline(candidate, dueWeek);
  if (dueWeek === thisWeek) candidate.remaining = Math.max(0, candidate.remaining - 1);
}

function compare(a: Candidate, b: Candidate, week: string | null) {
  if (a.load !== b.load) return a.load === "light" ? -1 : 1;
  const due = week ? dueCount(a, week) - dueCount(b, week) : 0;
  return due || a.open - b.open || a.id.localeCompare(b.id);
}

function reasonsFor(chosen: Candidate, eligible: Candidate[], week: string | null) {
  const reasons: (typeof selectionReasons)[number][] = [];
  if (chosen.load === "light") reasons.push("light_week");
  if (week && eligible.every(person => dueCount(person, week) >= dueCount(chosen, week))) reasons.push("few_due_in_week");
  if (eligible.every(person => person.open >= chosen.open)) reasons.push("fewest_tasks");
  return reasons;
}

function teamAvailability({ tasks, week, members }: WeeklyLoad, waiting: ReadonlyMap<string, string>) {
  const candidates = new Map<string, Candidate>();
  for (const { userId, load, level, openTasks, dueTasks } of members) {
    if (load === "heavy" || level === "low") continue;
    candidates.set(userId, {
      id: userId, load, open: openTasks, due: new Map([[week.start, dueTasks]]), remaining: weeklyAllowance[load],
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
  options: ReadonlyMap<string, ReadonlySet<string>> = new Map()) {
  const waiting = new Map(requests.map(request => [request.task_id, request.user_id]));
  const { people, unassigned } = teamAvailability(load, waiting);
  const capacity = people.reduce((sum, person) => sum + person.remaining, 0);
  let dueThisWeek = 0;
  const suggestions = unassigned.sort(byDeadline).map(({ id, due_at }) => {
    const dueWeek = due_at && weekStart(due_at);
    const thisWeek = dueWeek === load.week.start;
    if (thisWeek) dueThisWeek++;
    const available = options.get(id);
    const eligible = people.filter(person => (!thisWeek || person.remaining > 0) && (!available || available.has(person.id)));
    if (!eligible.length) return { task_id: id, user_id: null, reason: "no_candidate" } as const;
    const chosen = eligible.reduce((a, b) => compare(a, b, dueWeek) <= 0 ? a : b);
    const reasons = reasonsFor(chosen, eligible, dueWeek);
    reserve(chosen, dueWeek, load.week.start);
    return { task_id: id, user_id: chosen.id, reason: "fewest_tasks", reasons } as const;
  });
  const count = dueThisWeek - capacity;
  return { suggestions, ...(count > 0 ? { shortfall: { count, actions: reviewActions } } : {}) };
}
