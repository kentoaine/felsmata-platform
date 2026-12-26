import { afterEach, expect, it, vi } from "vitest";
import { Db } from "../../src/db";
import { markLinkedTeamTasksDoing } from "../../src/groups/team-progress";
import { fakeScheduler } from "../calls/scheduling/fake-scheduler";
import { fakeDb, request, userId } from "./group-request";

const groupId = "00000000-0000-4000-8000-0000000000a1";
const teamTask = "00000000-0000-4000-8000-0000000000b1";
const linked = "00000000-0000-4000-8000-0000000000c1";
const fmTask = "00000000-0000-4000-8000-0000000000d1";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const paths = (db: ReturnType<typeof fakeDb>) => db.mock.calls.map(([url, init]) => `${init.method ?? "GET"} ${url.pathname.replace("/rest/v1/", "")}`);

it("自分に割り当てられた、終わっていないチームのタスクを、グループ名と計画に入れた個人タスクの ID つきで返す", async () => {
  const db = fakeDb([
    { id: teamTask, group_id: groupId, title: "発表の資料", status: "todo", due_at: "2026-12-15", group: { name: "研究室" }, links: [] },
    { id: linked, group_id: groupId, title: "議事録", status: "doing", due_at: null, group: { name: "研究室" }, links: [{ fm_task_id: fmTask }] },
  ]);
  const res = await request("GET", "/v1/groups/my-tasks");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ tasks: [
    { id: teamTask, group_id: groupId, title: "発表の資料", status: "todo", due_at: "2026-12-15", group_name: "研究室", fm_task_id: null },
    { id: linked, group_id: groupId, title: "議事録", status: "doing", due_at: null, group_name: "研究室", fm_task_id: fmTask },
  ] });
  const query = db.mock.calls[0]?.[0].searchParams;
  expect(query?.get("mine.user_id")).toBe(`eq.${userId}`);
  expect(query?.get("links.user_id")).toBe(`eq.${userId}`);
  expect(query?.get("scope")).toBe("eq.team");
  expect(query?.get("status")).toBe("neq.done");
  expect(query?.get("group.status")).toBe("eq.active");
});

it("つながったチームのタスクのうち、未着手のものだけを進行中にする", async () => {
  const calls: { method: string; path: string; query: URLSearchParams; body: unknown }[] = [];
  const db = new Db("https://db.example.invalid", "", "", (url, init) => {
    const { pathname, searchParams } = new URL(url);
    calls.push({ method: init.method ?? "GET", path: pathname, query: searchParams, body: init.body });
    return Promise.resolve(Response.json(pathname.endsWith("fm_group_task_links") ? [{ group_task_id: teamTask }] : [{ id: teamTask }]));
  });
  await markLinkedTeamTasksDoing(db, fmTask);
  expect(calls.map((call) => `${call.method} ${call.path}`)).toEqual(["GET /rest/v1/fm_group_task_links", "PATCH /rest/v1/fm_group_tasks"]);
  expect(calls[0]?.query.get("fm_task_id")).toBe(`eq.${fmTask}`);
  expect(calls[1]?.query.get("id")).toBe(`in.(${teamTask})`);
  expect(calls[1]?.query.get("status")).toBe("eq.todo");
  expect(calls[1]?.body).toBe(JSON.stringify({ status: "doing" }));
});

it("チームのタスクにつながっていなければ、何も書かない", async () => {
  const fetcher = vi.fn(() => Promise.resolve(Response.json([])));
  await markLinkedTeamTasksDoing(new Db("https://db.example.invalid", "", "", fetcher), fmTask);
  expect(fetcher).toHaveBeenCalledOnce();
});

it("つながったチームのタスクを読めなくても、集中の開始は記録できる", async () => {
  const db = fakeDb(new Map<string, unknown>([["rpc/fm_upsert_focus_session", [{ id: fmTask }]]]));
  db.mockImplementation((url: URL) => url.pathname.endsWith("fm_group_task_links")
    ? Response.json({ message: "down" }, { status: 503 })
    : Response.json([{ id: fmTask }]));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = await request("POST", "/v1/focus-sessions",
    { taskId: fmTask, plannedMinutes: 25, startedAt: new Date().toISOString(), completed: false },
    { bindings: fakeScheduler().bindings });
  expect(res.status).toBe(201);
  expect(paths(db)).toEqual(["POST rpc/fm_upsert_focus_session", "GET fm_group_task_links"]);
});
