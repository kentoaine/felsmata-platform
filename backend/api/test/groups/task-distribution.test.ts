import { expect, it } from "vitest";
import { suggestDistribution } from "../../src/groups/task-distribution";

const week = { start: "2026-12-21", end: "2026-12-27" };
type Member = Parameters<typeof suggestDistribution>[0]["members"][number];
const member = (userId: string, openTasks = 0, level?: Member["level"]): Member => ({
  userId, openTasks, meetingMinutes: 0, dueTasks: 0, load: level === "low" ? "normal" : "light",
  ...(level ? { share: "shared", level } : { share: "hidden" }),
});
const task = (id: string, due_at: string | null = null, ...ids: string[]) => ({
  id, due_at, assignments: ids.map(user_id => ({ user_id })),
});
const lightDue = ["light_week", "few_due_in_week", "fewest_tasks"];
const suggestion = (task_id: string, user_id: string, reasons = ["light_week", "fewest_tasks"]) =>
  ({ task_id, user_id, reason: "fewest_tasks", reasons });
const suggest = (tasks: ReturnType<typeof task>[], members: Member[]) =>
  suggestDistribution({ week, tasks, members }).suggestions;

it("期限の早い順、同日と期限なしは ID 順に、提案した件数も含めて配分する", () => {
  const tasks = [task("b"), task("d", "2026-12-20"), task("a"), task("c", "2026-12-20"), task("e", "2026-12-19")];
  const members = [member("z", 0, "good"), member("x"), member("y", 0, "steady")];
  const expected = [
    suggestion("e", "x", lightDue), suggestion("c", "y", lightDue), suggestion("d", "z", lightDue),
    suggestion("a", "x"), suggestion("b", "y"),
  ];
  expect(suggest(tasks, members)).toEqual(expected);
  expect(suggest([...tasks].reverse(), [...members].reverse())).toEqual(expected);
  expect(tasks.map(t => t.id)).toEqual(["b", "d", "a", "c", "e"]);
});

it("複数担当の期限は一人ずつ数え、担当中のタスクは再配分しない", () => {
  const tasks = [task("a", "2026-12-28", "x", "y"), task("b", "2027-01-04", "z"),
    task("c", "2027-01-03"), task("d"), task("e", null, "z")];
  expect(suggest(tasks, [member("x", 1), member("y", 1), member("z", 2)]))
    .toEqual([suggestion("c", "z", ["light_week", "few_due_in_week"]), suggestion("d", "x")]);
});

it("年をまたぐ同じ週の期限を未完了の件数より先に比べ、提案した分も次の比較に含める", () => {
  const tasks = [task("a", "2026-12-28", "x"), task("b", "2027-01-04", "y"), task("c", null, "y"),
    task("d", "2027-01-01"), task("e", "2027-01-03")];
  expect(suggest(tasks, [member("x", 1), member("y", 2)]))
    .toEqual([suggestion("d", "y", ["light_week", "few_due_in_week"]), suggestion("e", "x", lightDue)]);
});

it("余裕あり2件とふつう1件の枠を超えた分は未割当とし、翌週と期限なしに今週の上限をかけない", () => {
  const members = [member("x"), { ...member("y"), meetingMinutes: 180, load: "normal" as const }];
  const tasks = [task("a", week.start), task("b", "2026-12-22"), task("c", "2026-12-23"), task("d", week.end),
    task("e", "2026-12-28"), task("f")];
  const fitting = [suggestion("a", "x", lightDue), suggestion("b", "x", ["light_week"]),
    suggestion("c", "y", ["few_due_in_week", "fewest_tasks"])];
  expect(suggestDistribution({ week, members, tasks: tasks.slice(0, 3) })).toEqual({ suggestions: fitting });
  expect(suggestDistribution({ week, members, tasks })).toEqual({
    suggestions: [...fitting, { task_id: "d", user_id: null, reason: "no_candidate" },
      suggestion("e", "x", ["light_week", "few_due_in_week"]), suggestion("f", "x", ["light_week"])],
    shortfall: { count: 1, actions: ["reduce_scope", "discuss_deadline"] },
  });
});

it("返答待ちの今週期限だけが枠を使い、再提案や二重計上をしない", () => {
  const tasks = [task("a", week.start), task("b", "2026-12-28"), task("c", week.start), task("d", week.end)];
  const requests = [{ task_id: "a", user_id: "x" }, { task_id: "b", user_id: "x" }];
  expect(suggestDistribution({ week, tasks, members: [member("x")] }, requests)).toEqual({
    suggestions: [suggestion("c", "x", lightDue), { task_id: "d", user_id: null, reason: "no_candidate" }],
    shortfall: { count: 1, actions: ["reduce_scope", "discuss_deadline"] },
  });
});

it("特定の依頼を全員が見送っただけならチーム全体の不足としない", () => {
  const load = { week, tasks: [task("a", week.end)], members: [member("x")] };
  expect(suggestDistribution(load, [], new Map([["a", new Set<string>()]]))).toEqual({
    suggestions: [{ task_id: "a", user_id: null, reason: "no_candidate" }],
  });
});

it("未共有の人は担当数だけで扱い、総合が low の人には積まない", () => {
  const tasks = [task("a", null, "y"), task("b"), task("c")];
  expect(suggest(tasks, [member("x", 0, "low"), member("y", 1)]))
    .toEqual([suggestion("b", "y"), suggestion("c", "y")]);
});

it("全員 low なら既存の担当を保ち、未割当の行だけを理由や段階を明かさず期限順に返す", () => {
  const tasks = [task("a", null, "x"), task("b"), task("c", "2026-12-19")];
  expect(suggest(tasks, [member("x", 1, "low"), member("y", 0, "low")])).toEqual([
    { task_id: "c", user_id: null, reason: "no_candidate" },
    { task_id: "b", user_id: null, reason: "no_candidate" },
  ]);
});

it("候補なしと対象タスクなしを区別する", () => {
  expect(suggest([task("a")], [])).toEqual([{ task_id: "a", user_id: null, reason: "no_candidate" }]);
  expect(suggest([], [member("x")])).toEqual([]);
  expect(suggest([task("a", null, "x")], [member("x", 1)])).toEqual([]);
});

const normal = (userId: string, openTasks = 0): Member => ({ ...member(userId, openTasks), meetingMinutes: 180, load: "normal" });
const history = (accepted: Record<string, number>, experienced: Record<string, string[]> = {}) =>
  ({ accepted: new Map(Object.entries(accepted)), experienced: new Map(Object.entries(experienced)) });
function suggestWith(record: ReturnType<typeof history>, members: Member[], tasks = [task("a")],
  requests: { task_id: string; user_id: string }[] = []) {
  return suggestDistribution({ week, tasks, members }, requests, undefined, record).suggestions;
}

it("負荷が同じなら、持っているタスクの数より先に、直近の引き受けが少ない人を選ぶ", () => {
  expect(suggestWith(history({ x: 2, y: 1 }), [member("x"), member("y", 3)]))
    .toEqual([suggestion("a", "y", ["light_week", "fewer_recent_requests"])]);
  expect(suggestWith(history({ x: 1 }), [member("x"), member("y")]))
    .toEqual([suggestion("a", "y", ["light_week", "fewer_recent_requests", "fewest_tasks"])]);
});

it("今週が軽い人と、締切の週に締切が少ない人は、引き受けが多くても先に選ぶ", () => {
  expect(suggestWith(history({ x: 9 }), [member("x"), normal("y")]))
    .toEqual([suggestion("a", "x", ["light_week", "fewest_tasks"])]);
  const tasks = [task("a", "2026-12-28"), task("b", "2026-12-29", "y")];
  expect(suggestWith(history({ x: 9 }), [member("x", 2), member("y", 1)], tasks))
    .toEqual([suggestion("a", "x", ["light_week", "few_due_in_week"])]);
});

it("引き受けが少ない人にも提案と返答待ちを数え、一人に集めない", () => {
  const tasks = ["a", "b", "c", "d"].map(id => task(id));
  const fair = ["light_week", "fewer_recent_requests", "fewest_tasks"];
  expect(suggestWith(history({ y: 1 }), [member("x"), member("y")], tasks))
    .toEqual([suggestion("a", "x", fair), suggestion("b", "y"), suggestion("c", "x", fair), suggestion("d", "y")]);
  expect(suggestWith(history({ y: 1 }), [normal("x"), normal("y", 5)], tasks.slice(0, 3),
    [{ task_id: "a", user_id: "x" }, { task_id: "b", user_id: "x" }]))
    .toEqual([suggestion("c", "y", ["fewer_recent_requests"])]);
});

it("経験は持っているタスクが同じときだけ順番に効き、経験のある人の一覧は選ばれない人も含めて返す", () => {
  const record = history({}, { a: ["y", "z"] });
  const listed = { experienced_user_ids: ["y", "z"] };
  expect(suggestWith(record, [member("x"), member("y"), member("z", 0, "low")]))
    .toEqual([{ ...suggestion("a", "y", ["light_week", "fewest_tasks", "done_same_type"]), ...listed }]);
  expect(suggestWith(record, [member("x"), member("y", 1), member("z", 0, "low")]))
    .toEqual([{ ...suggestion("a", "x"), ...listed }]);
  expect(suggestWith(record, [member("z", 0, "low")]))
    .toEqual([{ task_id: "a", user_id: null, reason: "no_candidate", ...listed }]);
});

it("引き受けの件数も経験も全員が同じなら、新しい理由を出さず順番も変えない", () => {
  const members = [member("x"), member("y", 2)];
  const tasks = [task("a"), task("b"), task("c")];
  const before = suggest(tasks, members);
  expect(suggestWith(history({ x: 3, y: 3 }), members, tasks)).toEqual(before);
  expect(suggestWith(history({ x: 3, y: 3 }, { a: ["x", "y"] }), members).map(row => "reasons" in row && row.reasons))
    .toEqual([["light_week", "fewest_tasks"]]);
  expect(suggestWith(history({ z: 5 }, { a: ["z"] }), [member("x"), member("z", 0, "low")]).map(row => "reasons" in row && row.reasons))
    .toEqual([["light_week", "fewest_tasks"]]);
});

it("引き受け・返答待ち・担当数がどう食い違っても、選んだ理由が一つは残る", () => {
  const counts = [0, 1, 2];
  for (const accepted of counts) for (const waiting of counts) for (const openTasks of counts) for (const due_at of [null, week.end]) {
    const pending = Array.from({ length: waiting }, (_, index) => task(`w${String(index)}`));
    const rows = suggestWith(history({ y: accepted }), [normal("x"), normal("y", openTasks)], [...pending, task("a", due_at), task("b")],
      pending.map(({ id }) => ({ task_id: id, user_id: "x" })));
    expect(rows.map(row => "reasons" in row && row.reasons.length > 0)).toEqual([true, true]);
  }
});
