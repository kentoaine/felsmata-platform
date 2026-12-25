import { afterEach, assert, beforeEach, expect, it, vi } from "vitest";
import { app } from "../src/index";
import { env, fakeDb, request, userId } from "./group-request";

const groupId = crypto.randomUUID();
const another = crypto.randomUUID();
const waiting = crypto.randomUUID();
const base = `/v1/groups/${groupId}`;
const path = base + "/load";
const decline = base + "/decline-suggestions";
const now = Date.parse("2026-12-25T09:00:00+09:00");
const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const empty = { level: null, sleep_band: null, schedule_band: null, updated_at: null };
const hidden = { user_id: another, state: "hidden", ...empty };
const shared = { user_id: userId, state: "shared", level: "low", sleep_band: "high", schedule_band: "mid", updated_at: iso(0) };
const member = { user_id: userId, attendance: null };
const peer = { user_id: another, attendance: "attending" };
const group = [member, peer, { user_id: waiting, attendance: null }];
const due = (day: string | null, user = userId) => ({ id: crypto.randomUUID(), due_at: day, assignments: [{ user_id: user }] });
function meeting(minutes: number, start = 30, participants: unknown[] = [member]) {
  return { id: crypto.randomUUID(), title: "資料の確認", start_at: iso(start), end_at: iso(start + minutes), participants };
}

function prepare(members: unknown[], meetings: unknown[], tasks: unknown[], profiles: unknown[] = []) {
  return fakeDb(new Map<string, unknown>([
    ["rpc/fm_group_condition_shares", members], ["fm_group_meetings", meetings],
    ["fm_group_tasks", tasks], ["fm_profiles", profiles],
  ]));
}
beforeEach(() => { vi.spyOn(Date, "now").mockReturnValue(now); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("月曜から日曜の週内に重なる分と未完了の担当だけを集計し、待機・非公開の人には段階を付けない", async () => {
  const db = prepare([shared, hidden, { ...hidden, state: "waiting", user_id: waiting }], [
    meeting(60, -(4 * 24 + 9) * 60 - 20, [member, peer]),
    meeting(120, (2 * 24 + 14) * 60, [member, { ...peer, attendance: "async" }]),
    meeting(200, 120, [{ ...member, attendance: "declined" }, peer]),
  ], [due("2026-12-21"), due("2026-12-27"), due("2026-12-20"), due("2026-12-28"), due(null, another),
    { ...due("2026-12-21"), assignments: [] }]);
  const result = await request("GET", path + "?week=2026-12-27");
  expect(result.status).toBe(200);
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(await result.json()).toEqual({
    week: { start: "2026-12-21", end: "2026-12-27" },
    members: [
      { userId, meetingMinutes: 100, dueTasks: 2, openTasks: 4, share: "shared", level: "low", load: "heavy" },
      { userId: another, meetingMinutes: 240, dueTasks: 0, openTasks: 1, share: "hidden", load: "normal" },
      { userId: waiting, meetingMinutes: 0, dueTasks: 0, openTasks: 0, share: "waiting", load: "light" },
    ],
  });
  const query = (table: string) => Object.fromEntries(db.mock.calls.find(([url]) => url.pathname.endsWith("/" + table))?.[0].searchParams ?? []);
  expect(query("fm_group_tasks")).toMatchObject({ group_id: "eq." + groupId, scope: "eq.team", status: "in.(todo,doing)" });
  expect(query("fm_group_meetings")).toMatchObject({
    group_id: "eq." + groupId, end_at: "gt.2026-12-20T15:00:00.000Z", start_at: "lt.2026-12-27T15:00:00.000Z",
  });
  expect(db.mock.calls.map(([url]) => url.href).join(" ")).not.toMatch(/fm_condition_daily|fm_profiles|title|fm_tasks|meeting_url/u);
});

it.each([
  ["good", 179, 0, "light"], ["steady", 180, 0, "normal"], ["good", 599, 2, "normal"],
  ["steady", 600, 0, "heavy"], ["good", 0, 3, "heavy"], ["low", 0, 0, "normal"],
  ["low", 299, 0, "normal"], ["low", 300, 0, "heavy"], ["low", 0, 1, "heavy"],
])("%s で会議 %i 分、今週の期限 %i 件なら %s", async (level, minutes, count, load) => {
  prepare([{ ...shared, level }], minutes ? [meeting(minutes)] : [],
    Array.from({ length: count }, () => due("2026-12-25")));
  expect(await (await request("GET", path)).json()).toEqual({
    week: { start: "2026-12-21", end: "2026-12-27" },
    members: [{ userId, meetingMinutes: minutes, dueTasks: count, openTasks: count, share: "shared", level, load }],
  });
});

it("未認証、日付の誤り、本人を差し替える指定を拒み、所属外では他の情報を読まない", async () => {
  const db = fakeDb([], 403);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const target of [path, decline]) {
    expect((await app.request(target, {}, env)).status).toBe(401);
    expect((await request("GET", target + "?userId=" + another)).status).toBe(400);
  }
  expect((await request("GET", path + "?week=2026-02-30")).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
  for (const target of [path, decline]) expect((await request("GET", target)).status).toBe(403);
  expect(db.mock.calls.map(([url]) => url.pathname)).toEqual(Array(2).fill("/rest/v1/rpc/fm_group_condition_shares"));
});

it("共有対象外の項目や非公開の段階、不完全な在籍者一覧で判定しない", async () => {
  for (const members of [[{ ...shared, extra: true }], [{ ...hidden, level: "low" }], Array(1000).fill(hidden)]) {
    const db = prepare(members, [], []);
    expect((await request("GET", path)).status).toBe(502);
    expect(db).toHaveBeenCalledOnce();
  }
});

it("他のメンバーだけが詰まっている場合は、本人の辞退候補を出さない", async () => {
  const db = prepare([shared, hidden], [meeting(600, 60, [peer]), meeting(30)], []);
  expect(await (await request("GET", decline)).json()).toEqual([]);
  expect(db.mock.calls.some(([url]) => url.pathname.endsWith("/fm_profiles"))).toBe(false);
});

it("詰まり気味の本人に、開始前7日以内で辞退も非同期回答もしていない会議を長い順、同点は時刻とID順に返す", async () => {
  const long = meeting(60, 600, group);
  const short = meeting(30, 120, group);
  const pair = meeting(30, 300, [peer, member]);
  const next = meeting(30, 6 * 1440, group);
  const meetings = [next, pair, short, long, meeting(90, -1), meeting(90, 7 * 1440 + 1), meeting(90, 10, [peer]),
    ...["async", "declined"].map(attendance => meeting(90, 30, [{ ...member, attendance }]))];
  prepare([shared, hidden], meetings, [due("2026-12-25")]);
  const result = await request("GET", decline);
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(await result.json()).toEqual([long, short, pair, next].map(m => ({
    meetingId: m.id, title: m.title, startsAt: m.start_at, endsAt: m.end_at,
    suggestion: m === long ? "decline" : m === pair ? "reschedule" : "async", reason: "capacity_low",
  })));
});

it.each([
  { minutes: 600, dueCount: 0, reason: "week_heavy" }, { minutes: 30, dueCount: 3, reason: "near_deadline" },
])("未共有でもチームの予定から $reason を判定できる", async ({ minutes, dueCount, reason }) => {
  prepare([{ ...hidden, user_id: userId }], [meeting(minutes)], Array.from({ length: dueCount }, () => due("2026-12-26")));
  expect(await (await request("GET", decline)).json()).toMatchObject([{ reason }]);
});

const consent = {
  muripo_judge_version: "muripo-jev-v1", muripo_judge_at: iso(-60), muripo_generate_version: null, muripo_generate_at: null,
};
const bindings = { TYPESAFE_API_KEY: "fixture" };

function prepareChoice(change: object = {}) {
  const first = { ...meeting(45, 90, group), id: "00000000-0000-4000-8000-000000000001" };
  const second = { ...first, id: "00000000-0000-4000-8000-000000000002" };
  prepare([shared], [second, first], [due("2026-12-27")], [{ ...consent, ...change }]);
  const dbFetch = fetch;
  const upstream = vi.fn<(url: string, init: RequestInit) => Promise<Response>>().mockResolvedValue(Response.json({
    model: "jev-1.13.0", answers: { short_group: {
      type: "choice", choice: "decline", probabilities: { decline: 1, async: 0, reschedule: 0 }, confidence: 1,
    } },
  }));
  vi.stubGlobal("fetch", (url: string, init: RequestInit) =>
    new URL(url).origin === env.SUPABASE_URL ? dbFetch(url, init) : upstream(url, init));
  return { upstream, first, second };
}

it("同意時の Jev に長さと人数の区分だけをまとめて渡し、提案の種類だけを採用する", async () => {
  const { upstream, first, second } = prepareChoice();
  const result = await request("GET", decline, undefined, { bindings });
  expect(await result.json()).toMatchObject([
    { meetingId: first.id, suggestion: "decline", reason: "capacity_low" },
    { meetingId: second.id, suggestion: "decline", reason: "capacity_low" },
  ]);
  expect(upstream).toHaveBeenCalledOnce();
  const [url, init] = upstream.mock.calls[0] ?? [];
  expect(url).toBe("https://api.typesafe.ai/v1/systemone");
  assert(typeof init?.body === "string");
  const text = init.body;
  expect(JSON.parse(text)).toMatchObject({ state: { short_group: { duration: "short", people: "group" } } });
  for (const value of [groupId, userId, first.id, first.title, "2026-", "low", "sleep", "level", "meeting_url"]) {
    expect(text).not.toContain(value);
  }
});

it.each([{ muripo_judge_version: null }, { muripo_judge_at: iso(-180 * 1440) }, { muripo_judge_at: iso(1) }])(
  "未同意・期限外では Jev を呼ばず規則で選ぶ %j", async change => {
    const { upstream } = prepareChoice(change);
    const result = await request("GET", decline, undefined, { bindings });
    expect(await result.json()).toMatchObject([{ suggestion: "async" }, { suggestion: "async" }]);
    expect(upstream).not.toHaveBeenCalled();
  },
);

it("Jev が判定できなくても同じ順で候補を返す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const { upstream, first, second } = prepareChoice();
  upstream.mockResolvedValueOnce(new Response(null, { status: 503 }));
  const result = await request("GET", decline, undefined, { bindings });
  expect(await result.json()).toMatchObject([
    { meetingId: first.id, suggestion: "async" }, { meetingId: second.id, suggestion: "async" },
  ]);
});

it("同意の読み取りに失敗しても、Jev を呼ばずに規則で候補を返す", async () => {
  const { upstream } = prepareChoice();
  const dbFetch = fetch;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => new URL(url).pathname === "/rest/v1/fm_profiles"
    ? Promise.resolve(new Response(null, { status: 503 })) : dbFetch(url, init));
  const result = await request("GET", decline, undefined, { bindings });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject([{ suggestion: "async" }, { suggestion: "async" }]);
  expect(upstream).not.toHaveBeenCalled();
});

it("判定回数を確認できないときは外部に送信しない", async () => {
  const { upstream } = prepareChoice();
  const limiter = { limit: () => Promise.reject(new Error("unavailable")) };
  const result = await request("GET", decline, undefined, { bindings: { ...bindings, GROUP_LIMITER: limiter } });
  expect(result.status).toBe(200);
  expect(await result.json()).toMatchObject([{ suggestion: "async" }, { suggestion: "async" }]);
  expect(upstream).not.toHaveBeenCalled();
});
