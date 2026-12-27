import { expect, it } from "vitest";
import { actionWorks, loadEffortRatios } from "../../src/tasks/action-works";
import { buildDayPlan } from "../../src/planning/day-plan";
import { Db } from "../../src/db";
import { fakeNode } from "./fake-task-tree";
import { studentDay } from "../planning/student-day";
import { taskRow } from "./task-tree-api";

function actual(task_kind: string, estimated_minutes: number, minutes: number) {
  return { task_kind, estimated_minutes, actual_seconds: minutes * 60 };
}

function history(...rows: ReturnType<typeof actual>[]) {
  return loadEffortRatios(new Db("https://example.invalid", "", "", () => Promise.resolve(Response.json(rows))));
}

it("ゼミの短い確認と長い資料作りは、同じ種類でも近い規模の実績がそろうと別々に補正する", async () => {
  const task = taskRow({ kind: "seminar" });
  fakeNode(task, "図の出典を確認する", { minutes: 10, minutes_source: "llm" });
  fakeNode(task, "結果の図をまとめる", { minutes: 60, minutes_source: "table", progress_percent: 50 });
  fakeNode(task, "論文の手法を説明する", { minutes: 60, minutes_source: "stated", progress_percent: 50 });
  fakeNode(task, "要旨を書く", { minutes: 60, minutes_source: "observed" });
  const ratios = await history(...Array.from({ length: 3 }, () =>
    [actual("seminar", 10, 5), actual("coursework", 60, 30), actual("seminar", 60, 120)]).flat());
  const first = actionWorks(task, ratios);
  expect(first.map(w => w.minutes)).toEqual([8, 45, 30, 60]);
  expect(actionWorks(task, ratios)).toEqual(first);
});

it("同じ種類の直近の進み方を反映し、間にほかの種類が増えても変えない", async () => {
  const task = taskRow({ kind: "youtube" });
  fakeNode(task, "前半の字幕を整える", { minutes: 60, minutes_source: "table" });
  const fast = Array.from({ length: 6 }, () => actual("youtube", 60, 30));
  const slow = Array.from({ length: 6 }, () => actual("youtube", 60, 120));
  const unrelated = Array.from({ length: 30 }, () => actual("social_post", 60, 30));
  const recentFast = await history(...fast, ...slow);
  const recentSlow = await history(...slow, ...fast);
  expect(actionWorks(task, recentFast)[0]?.minutes).toBeLessThan(60);
  expect(actionWorks(task, recentSlow)[0]?.minutes).toBeGreaterThan(60);
  expect(actionWorks(task, await history(...unrelated, ...slow, ...fast))).toEqual(actionWorks(task, recentSlow));
  expect(actionWorks(task, await history(...unrelated))[0]?.minutes).toBe(60);
});

it("同程度の実績が1件しかないときは、その1件に決め打ちせず種類の補正を使う", async () => {
  const task = taskRow({ kind: "coursework" });
  fakeNode(task, "回答欄に理由を書く", { minutes: 20, minutes_source: "llm" });
  const ratios = await history(actual("coursework", 20, 10), actual("coursework", 5, 10));
  expect(actionWorks(task, ratios)[0]?.minutes).toBe(22);
});

it("同じ長めの行動でも、近い見積もりがある場合だけ採用し、既定の25分は規模の根拠にしない", async () => {
  const task = taskRow({ kind: "seminar" });
  fakeNode(task, "図の説明を直す", { minutes: 30, minutes_source: "table" });
  fakeNode(task, "輪講資料の本文を作る", { minutes: 120, minutes_source: "table" });
  fakeNode(task, "要点をまとめる");
  const ratios = await history(...Array.from({ length: 3 }, () =>
    [actual("seminar", 30, 15), actual("seminar", 120, 240)]).flat());
  expect([...ratios.keys()]).toEqual(["seminar"]);
  expect(actionWorks(task, ratios).map(w => w.minutes)).toEqual([23, 180, 29]);
});

it.each(["usual", "very_short"] as const)("休止と期限を保ったまま、同程度の字幕作業の補正後に本人の進捗を一度だけ引く %s", async rest => {
  const due_at = "2026-12-10T16:00:00+09:00";
  const task = taskRow({ title: "YouTube動画の字幕だけ直す", kind: "youtube", due_at });
  const remaining = fakeNode(task, "字幕を合わせる", { minutes: 40, minutes_source: "table", progress_percent: 25 });
  fakeNode(task, "誤字を直す", { minutes: 10, minutes_source: "llm", done_at: "2026-12-07T08:30:00+09:00" });
  const ratios = await history(...Array.from({ length: 3 }, () =>
    [actual("youtube", 45, 90), actual("youtube", 10, 5)]).flat());
  const input = { ...studentDay("09:00", rest), tasks: [task],
    declined: [{ actionId: remaining.id, until: "2026-12-08T04:00:00+09:00" }] };
  const before = await buildDayPlan(input);
  const after = await buildDayPlan({ ...input, ratios });
  expect(before.spread?.[0]?.remainingMinutes).toBe(30);
  expect(after.spread?.[0]).toMatchObject({ dueAt: due_at, remainingActions: 1, remainingMinutes: 45, todayActions: 0 });
  expect(after.decision.outlooks[0]?.remainingMinutes).toBe(45);
  expect(after.decision.blocks).toEqual([]);
  expect(after.pacing).toEqual(before.pacing);
});
