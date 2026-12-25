import { expect, it } from "vitest";
import { suggestDistribution } from "../src/task-distribution";

const member = (user_id: string, level: "good" | "steady" | "low" | null = null) => ({ user_id, level });
const task = (id: string, due_at: string | null = null, ...ids: string[]) => ({
  id, due_at, assignments: ids.map(user_id => ({ user_id })),
});
const suggestion = (task_id: string, user_id: string) => ({ task_id, user_id, reason: "fewest_tasks" });

it("期限の早い順、同日と期限なしは ID 順に、提案した件数も含めて配分する", () => {
  const tasks = [task("b"), task("d", "2026-12-20"), task("a"), task("c", "2026-12-20"), task("e", "2026-12-19")];
  const members = [member("z", "good"), member("x"), member("y", "steady")];
  const expected = [
    suggestion("e", "x"), suggestion("c", "y"), suggestion("d", "z"), suggestion("a", "x"), suggestion("b", "y"),
  ];
  expect(suggestDistribution(tasks, members)).toEqual(expected);
  expect(suggestDistribution([...tasks].reverse(), [...members].reverse())).toEqual(expected);
  expect(tasks.map(t => t.id)).toEqual(["b", "d", "a", "c", "e"]);
});

it("複数担当のタスクはそれぞれの人に1件と数え、再配分しない", () => {
  const tasks = [task("a", null, "x", "y"), task("b", "2026-12-19", "x"), task("c"), task("d")];
  expect(suggestDistribution(tasks, [member("x"), member("y"), member("z")]))
    .toEqual([suggestion("c", "z"), suggestion("d", "y")]);
});

it("未共有の人は担当数だけで扱い、総合が low の人には積まない", () => {
  const tasks = [task("a", null, "y"), task("b"), task("c")];
  expect(suggestDistribution(tasks, [member("x", "low"), member("y")]))
    .toEqual([suggestion("b", "y"), suggestion("c", "y")]);
});

it("全員 low なら既存の担当を保ち、未割当の行だけを理由や段階を明かさず期限順に返す", () => {
  const tasks = [task("a", null, "x"), task("b"), task("c", "2026-12-19")];
  expect(suggestDistribution(tasks, [member("x", "low"), member("y", "low")])).toEqual([
    { task_id: "c", user_id: null, reason: "no_candidate" },
    { task_id: "b", user_id: null, reason: "no_candidate" },
  ]);
});

it("候補なしと対象タスクなしを区別する", () => {
  expect(suggestDistribution([task("a")], [])).toEqual([{ task_id: "a", user_id: null, reason: "no_candidate" }]);
  expect(suggestDistribution([], [member("x")])).toEqual([]);
  expect(suggestDistribution([task("a", null, "x")], [member("x")])).toEqual([]);
});
