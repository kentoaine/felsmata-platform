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

export function suggestDistribution(tasks: readonly OpenTeamTask[], members: readonly ActiveMember[]) {
  const counts = new Map<string, number>();
  for (const task of tasks) {
    for (const { user_id } of task.assignments) counts.set(user_id, (counts.get(user_id) ?? 0) + 1);
  }

  const available = members.filter(member => member.level !== "low");
  const candidates = (available.length ? available : members).map(({ user_id }) => ({
    id: user_id, count: counts.get(user_id) ?? 0,
  }));
  const unassigned = tasks.filter(task => !task.assignments.length).sort(byDeadline);
  return unassigned.map(({ id }) => {
    if (!candidates.length) return { task_id: id, user_id: null, reason: "no_candidate" } as const;
    const chosen = candidates.reduce((a, b) => a.count < b.count || (a.count === b.count && a.id < b.id) ? a : b);
    chosen.count++;
    return { task_id: id, user_id: chosen.id, reason: "fewest_tasks" } as const;
  });
}
