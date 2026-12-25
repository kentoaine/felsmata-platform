import { weekStart, type weeklyLoadWithTasks } from "./group-load";

type WeeklyLoad = Awaited<ReturnType<typeof weeklyLoadWithTasks>>;
type OpenTeamTask = WeeklyLoad["tasks"][number];

interface Candidate {
  id: string;
  load: "light" | "normal";
  open: number;
  due: Map<string, number>;
}

function byDeadline(a: OpenTeamTask, b: OpenTeamTask) {
  if (a.due_at === b.due_at) return a.id.localeCompare(b.id);
  if (a.due_at === null) return 1;
  if (b.due_at === null) return -1;
  return a.due_at < b.due_at ? -1 : 1;
}

function countDeadline(candidate: Candidate, week: string) {
  candidate.due.set(week, (candidate.due.get(week) ?? 0) + 1);
}

function compare(a: Candidate, b: Candidate, week: string | null) {
  if (a.load !== b.load) return a.load === "light" ? -1 : 1;
  const due = week ? (a.due.get(week) ?? 0) - (b.due.get(week) ?? 0) : 0;
  return due || a.open - b.open || a.id.localeCompare(b.id);
}

export function suggestDistribution({ tasks, week, members }: WeeklyLoad,
  requests: readonly { task_id: string; user_id: string }[] = [],
  options: ReadonlyMap<string, ReadonlySet<string>> = new Map()) {
  const candidates = new Map<string, Candidate>();
  for (const { userId, load, level, openTasks, dueTasks } of members) {
    if (load === "heavy" || level === "low") continue;
    candidates.set(userId, { id: userId, load, open: openTasks, due: new Map([[week.start, dueTasks]]) });
  }
  const waiting = new Map(requests.map(request => [request.task_id, request.user_id]));
  const unassigned: OpenTeamTask[] = [];
  for (const task of tasks) {
    if (task.assignments.length) {
      if (!task.due_at || (task.due_at >= week.start && task.due_at <= week.end)) continue;
      const dueWeek = weekStart(task.due_at);
      for (const { user_id } of task.assignments) {
        const candidate = candidates.get(user_id);
        if (candidate) countDeadline(candidate, dueWeek);
      }
      continue;
    }
    const recipient = waiting.get(task.id);
    if (!recipient) {
      unassigned.push(task);
      continue;
    }
    const candidate = candidates.get(recipient);
    if (candidate) {
      candidate.open++;
      if (task.due_at) countDeadline(candidate, weekStart(task.due_at));
    }
  }

  const people = Array.from(candidates.values());
  return unassigned.sort(byDeadline).map(({ id, due_at }) => {
    const available = options.get(id);
    const eligible = available ? people.filter(candidate => available.has(candidate.id)) : people;
    if (!eligible.length) return { task_id: id, user_id: null, reason: "no_candidate" } as const;
    const dueWeek = due_at && weekStart(due_at);
    const chosen = eligible.reduce((a, b) => compare(a, b, dueWeek) <= 0 ? a : b);
    chosen.open++;
    if (dueWeek) countDeadline(chosen, dueWeek);
    return { task_id: id, user_id: chosen.id, reason: "fewest_tasks" } as const;
  });
}
