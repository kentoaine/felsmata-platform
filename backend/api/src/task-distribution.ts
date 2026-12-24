interface OpenTeamTask {
  id: string;
  due_at: string | null;
  assignments: readonly { user_id: string }[];
}

interface ActiveMember {
  user_id: string;
  level: "good" | "steady" | "low" | null;
}

function byDeadline(a: OpenTeamTask, b: OpenTeamTask) {
  if (a.due_at === b.due_at) return a.id.localeCompare(b.id);
  if (a.due_at === null) return 1;
  if (b.due_at === null) return -1;
  return a.due_at < b.due_at ? -1 : 1;
}

export function suggestDistribution(tasks: readonly OpenTeamTask[], members: readonly ActiveMember[],
  requests: readonly { task_id: string; user_id: string }[] = [],
  options: ReadonlyMap<string, ReadonlySet<string>> = new Map()) {
  const counts = new Map<string, number>();
  const waiting = new Map(requests.map(request => [request.task_id, request.user_id]));
  for (const task of tasks) {
    for (const { user_id } of task.assignments) counts.set(user_id, (counts.get(user_id) ?? 0) + 1);
    const recipient = waiting.get(task.id);
    if (!task.assignments.length && recipient) counts.set(recipient, (counts.get(recipient) ?? 0) + 1);
  }

  const candidates = members.filter(member => member.level !== "low").map(({ user_id }) => ({
    id: user_id, count: counts.get(user_id) ?? 0,
  }));
  const unassigned = tasks.filter(task => !task.assignments.length && !waiting.has(task.id)).sort(byDeadline);
  return unassigned.map(({ id }) => {
    const available = options.get(id);
    const eligible = available ? candidates.filter(candidate => available.has(candidate.id)) : candidates;
    if (!eligible.length) return { task_id: id, user_id: null, reason: "no_candidate" } as const;
    const chosen = eligible.reduce((a, b) => a.count < b.count || (a.count === b.count && a.id < b.id) ? a : b);
    chosen.count++;
    return { task_id: id, user_id: chosen.id, reason: "fewest_tasks" } as const;
  });
}
