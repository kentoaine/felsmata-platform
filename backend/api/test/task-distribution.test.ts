import { expect, it } from "vitest";
import { suggestDistribution } from "../src/task-distribution";

const week = { start: "2026-12-21", end: "2026-12-27" };
type Member = Parameters<typeof suggestDistribution>[0]["members"][number];
const member = (userId: string, openTasks = 0, level?: Member["level"]): Member => ({
  userId, openTasks, meetingMinutes: 0, dueTasks: 0, load: level === "low" ? "normal" : "light",
  ...(level ? { share: "shared", level } : { share: "hidden" }),
});
const task = (id: string, due_at: string | null = null, ...ids: string[]) => ({
  id, due_at, assignments: ids.map(user_id => ({ user_id })),
});
const suggestion = (task_id: string, user_id: string) => ({ task_id, user_id, reason: "fewest_tasks" });
const suggest = (tasks: ReturnType<typeof task>[], members: Member[]) =>
  suggestDistribution({ week, tasks, members });

it("期限の早い順、同日と期限なしは ID 順に、提案した件数も含めて配分する", () => {
  const tasks = [task("b"), task("d", "2026-12-20"), task("a"), task("c", "2026-12-20"), task("e", "2026-12-19")];
  const members = [member("z", 0, "good"), member("x"), member("y", 0, "steady")];
  const expected = [
    suggestion("e", "x"), suggestion("c", "y"), suggestion("d", "z"), suggestion("a", "x"), suggestion("b", "y"),
  ];
  expect(suggest(tasks, members)).toEqual(expected);
  expect(suggest([...tasks].reverse(), [...members].reverse())).toEqual(expected);
  expect(tasks.map(t => t.id)).toEqual(["b", "d", "a", "c", "e"]);
});

it("複数担当の期限は一人ずつ数え、担当中のタスクは再配分しない", () => {
  const tasks = [task("a", "2026-12-28", "x", "y"), task("b", "2027-01-04", "z"),
    task("c", "2027-01-03"), task("d"), task("e", null, "z")];
  expect(suggest(tasks, [member("x", 1), member("y", 1), member("z", 2)]))
    .toEqual([suggestion("c", "z"), suggestion("d", "x")]);
});

it("年をまたぐ同じ週の期限を未完了の件数より先に比べ、提案した分も次の比較に含める", () => {
  const tasks = [task("a", "2026-12-28", "x"), task("b", "2027-01-04", "y"), task("c", null, "y"),
    task("d", "2027-01-01"), task("e", "2027-01-03")];
  expect(suggest(tasks, [member("x", 1), member("y", 2)]))
    .toEqual([suggestion("d", "y"), suggestion("e", "x")]);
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
