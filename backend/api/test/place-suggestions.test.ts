import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProfileRow, TaskWithSteps } from "../src/models";
import { DAILY_LIMIT, suggestHere, type PastPrompt, type SuggestionInput } from "../src/place-suggestion";
import { fakeNode } from "./fake-task-tree";
import { taskRow } from "./task-tree-api";
import { fakeDb, request, userId } from "./group-request";

const at = (clock: string, day = "2026-12-21") => Date.parse(`${day}T${clock}:00+09:00`);
const iso = (clock: string) => `2026-12-21T${clock}:00+09:00`;

const profile: Pick<ProfileRow, "wake_minutes" | "bedtime_minutes"> = { wake_minutes: 450, bedtime_minutes: 1440 };

function task(id: string, title: string, load: TaskWithSteps["load"], steps: string[], extra: Partial<TaskWithSteps> = {}): TaskWithSteps {
  return {
    id, category_id: null, title, goal: "", due_at: null, load, status: "open", source: "manual",
    created_at: "2026-12-01T00:00:00+09:00", completed_at: null, decompose_failed: false,
    fm_task_phases: [], fm_task_steps: steps.map((step, position) => ({
      id: `${id.slice(0, -2)}${String(10 + position)}`,
      task_id: id, title: step, minutes: 25, position, done_at: null,
    })),
    ...extra,
  };
}

const slides = task("11111111-1111-4111-8111-111111111111", "発表資料", "heavy", ["見出しを3つ", "図を1枚"]);
const mail = task("22222222-2222-4222-8222-222222222222", "連絡", "light", ["返信を2件"]);
const library = { kind: "other" as const, name: "図書館" };
const memories = [
  { context: { place: "home" as const, stance: "avoid" as const, load: "heavy" as const }, created_at: "2026-12-10T00:00:00+09:00" },
  { context: { place: "other" as const, name: "図書館", stance: "suits" as const, load: "heavy" as const }, created_at: "2026-12-10T00:00:00+09:00" },
];

const base: SuggestionInput = {
  now: at("10:30"), planDate: "2026-12-21", timeZone: "Asia/Tokyo", trigger: "arrived", place: library,
  nextEventAt: at("14:00"), profile, tasks: [mail, slides], placePreferences: memories, tendencies: [], history: [], openFocus: [],
};
const prompt = (patch: Partial<PastPrompt> = {}): PastPrompt => ({
  createdAt: at("09:00"), planDate: "2026-12-21", trigger: "arrived", place: { kind: "home" }, taskId: mail.id, nodeId: null,
  response: null, ...patch,
});

describe("いまここでやることを1つ選ぶ", () => {
  it("短い空きは予定の5分前までに終わる行動に限り、指定の場所と長さを守る", () => {
    const small = taskRow();
    fakeNode(small, "返す", { minutes: 5, minutes_source: "stated", place: "home" });
    const input = { ...base, place: { kind: "home" as const }, tasks: [mail, small], nextEventAt: at("10:40") };
    expect(suggestHere(input)).toMatchObject({ suggestion: { taskId: small.id, minutes: 5 } });
    expect(suggestHere({ ...input, nextEventAt: at("10:39") })).toEqual({ skip: "too_short" });
    expect(suggestHere({ ...input, place: library })).toEqual({ skip: "too_short" });
    expect(suggestHere({ ...input, tasks: [small], place: library })).toEqual({ skip: "nothing_fits" });
    expect(suggestHere({ ...base, tasks: [mail], nextEventAt: at("11:00") })).toMatchObject({ suggestion: { minutes: 25 } });
  });

  it("長い行動は導入の長さを守り、分けられないときは丸ごと入る場合に限る", () => {
    const long = taskRow();
    fakeNode(long, "原稿", { minutes: 90, minutes_source: "stated", splittable: true, demand_emotional: 3 });
    const input = { ...base, tasks: [long], nextEventAt: at("11:00") };
    expect(suggestHere(input)).toMatchObject({ suggestion: { minutes: 15 } });
    const whole = taskRow();
    fakeNode(whole, "発表", { minutes: 40, minutes_source: "stated", splittable: false });
    expect(suggestHere({ ...input, tasks: [whole] })).toEqual({ skip: "too_short" });
    expect(suggestHere({ ...base, tasks: [whole] })).toMatchObject({ suggestion: { minutes: 40 } });
  });

  it("向く場所に着いたら、重い作業の次の行動を数字つきの事実と一緒に出す", () => {
    expect(suggestHere(base)).toEqual({ suggestion: {
      taskId: slides.id, nodeId: slides.fm_task_steps[0]?.id, taskTitle: "発表資料", minutes: 25, title: "見出しを3つ", reason: "place_suits_memory",
      notice: { title: "図書館", body: "次の予定まで210分。発表資料「見出しを3つ」を1つ。" },
    } });
  });

  it("向かない場所では重い作業を出さず、軽い作業を残りの個数と一緒に出す", () => {
    const result = suggestHere({ ...base, place: { kind: "home" }, nextEventAt: undefined });
    expect(result).toMatchObject({ suggestion: { taskId: mail.id, reason: "open_task",
      notice: { title: "自宅", body: "残り1個。連絡「返信を2件」を1つ。" } } });
    expect(suggestHere({ ...base, place: { kind: "home" }, tasks: [slides] })).toEqual({ skip: "nothing_fits" });
  });

  it("合意した開始時刻と締切の近さを、場所の向き不向きより先にする", () => {
    const agreed = { ...slides, planned_at: iso("19:10") };
    const atHome = { ...base, now: at("19:00"), place: { kind: "home" as const }, nextEventAt: undefined, tasks: [mail, agreed] };
    expect(suggestHere(atHome)).toMatchObject({ suggestion: { taskId: slides.id, reason: "agreed_start",
      notice: { body: "19:10に始めると決めていた。発表資料「見出しを3つ」を1つ。" } } });
    const later = { ...slides, planned_at: iso("21:00") };
    expect(suggestHere({ ...atHome, tasks: [later] })).toEqual({ skip: "nothing_fits" });
    const due = { ...slides, due_at: iso("23:30") };
    expect(suggestHere({ ...atHome, tasks: [mail, due] })).toMatchObject({ suggestion: { taskId: slides.id, reason: "deadline",
      notice: { body: "締切まであと4時間。発表資料「見出しを3つ」を1つ。" } } });
  });

  it("本人の記憶が無ければ、場所ごとの実績を事実として示す", () => {
    const result = suggestHere({ ...base, placePreferences: [], tendencies: [{ place: "other", weight: 6 / 13, done: 7, total: 8 }] });
    expect(result).toMatchObject({ suggestion: { taskId: slides.id, reason: "place_suits_record",
      notice: { body: "ここでは直近8回中7回やれた。発表資料「見出しを3つ」を1つ。" } } });
  });

  it("しつこくしない: 時間が足りない・集中中・寝る前・1日の上限・断られた直後・同じ場所の繰り返しでは出さない", () => {
    expect(suggestHere({ ...base, nextEventAt: at("10:50") })).toEqual({ skip: "too_short" });
    const focusing = (clock: string, plannedMinutes: number) => suggestHere({ ...base, openFocus: [{ startedAt: at(clock), plannedMinutes }] });
    expect(focusing("10:01", 25)).toEqual({ skip: "focusing" });
    expect(focusing("10:00", 25)).toHaveProperty("suggestion");
    expect(focusing("09:36", 50)).toEqual({ skip: "focusing" });
    expect(focusing("09:35", 50)).toHaveProperty("suggestion");
    expect(suggestHere({ ...base, now: at("23:05"), nextEventAt: undefined })).toEqual({ skip: "quiet_hours" });
    expect(suggestHere({ ...base, now: at("07:00"), nextEventAt: undefined })).toEqual({ skip: "quiet_hours" });
    const today = Array.from({ length: DAILY_LIMIT }, (_, i) => prompt({ createdAt: at("06:00") + i, place: { kind: "away" } }));
    expect(suggestHere({ ...base, history: today })).toEqual({ skip: "daily_limit" });
    expect(suggestHere({ ...base, history: [prompt({ createdAt: at("09:00"), response: "declined" })] })).toEqual({ skip: "declined_recently" });
    expect(suggestHere({ ...base, history: [prompt({ createdAt: at("08:20"), response: "declined" })] })).toHaveProperty("suggestion");
    expect(suggestHere({ ...base, history: [prompt({ createdAt: at("10:10"), place: library })] })).toEqual({ skip: "repeat" });
    expect(suggestHere({ ...base, history: [prompt({ createdAt: at("10:10"), place: library, trigger: "event_ended" })] }))
      .toHaveProperty("suggestion");
  });

  it("今日断られた行動は、時間を置いても同じ日には出さない", () => {
    const declined = prompt({ createdAt: at("07:40"), taskId: slides.id, nodeId: slides.fm_task_steps[0]?.id ?? null, response: "declined" });
    expect(suggestHere({ ...base, history: [declined] })).toMatchObject({ suggestion: { taskId: mail.id } });
  });

  it("通知の文面は固定の型で、体調や健康の言葉を含まない", () => {
    const bodies = [base, { ...base, place: { kind: "home" as const } }, { ...base, nextEventAt: undefined }].flatMap(input => {
      const result = suggestHere(input);
      return "suggestion" in result ? [result.suggestion.notice.body] : [];
    });
    expect(bodies.length).toBeGreaterThan(0);
    for (const body of bodies) {
      expect(body).toMatch(/^[^。]*\d[^。]*。[^。]+「[^」]+」を1つ。$/u);
      expect(body).not.toMatch(/体調|健康|疲れ|休ん|睡眠|回復/u);
    }
  });
});

describe("POST /v1/place-suggestions", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function setup(prompts: object[] = [], focus: object[] = [], tasks: object[] = [slides, mail]) {
    const inserted: unknown[] = [];
    const patched: { query: string; body: unknown }[] = [];
    const db = fakeDb();
    db.mockImplementation((url: URL, init: RequestInit) => {
      const resource = url.pathname.replace("/rest/v1/", "");
      if (init.method === "GET") {
        if (resource === "fm_profiles") return Response.json([{ user_id: userId, display_name: "", life_context: "", bedtime_minutes: 1440,
          wake_minutes: 450, morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null }]);
        if (resource === "fm_tasks") return Response.json(tasks);
        if (resource === "fm_memories") return Response.json(memories.map(m => ({ context_kind: "place", ...m })));
        if (resource === "fm_place_prompts") return Response.json(prompts);
        if (resource === "fm_focus_sessions" && url.searchParams.get("ended_at") === "is.null") return Response.json(focus);
        return Response.json([]);
      }
      if (resource === "fm_place_prompts" && init.method === "POST" && typeof init.body === "string") {
        inserted.push(JSON.parse(init.body));
        return Response.json([{ id: "33333333-3333-4333-8333-333333333333" }]);
      }
      if (resource === "fm_place_prompts" && init.method === "PATCH" && typeof init.body === "string") {
        patched.push({ query: url.search, body: JSON.parse(init.body) });
        return Response.json(url.search.includes("44444444") ? [] : [{ id: "33333333-3333-4333-8333-333333333333" }]);
      }
      return Response.json([]);
    });
    return { inserted, patched };
  }

  it("提案を記録して返し、座標は受け付けない", async () => {
    const state = setup();
    const response = await request("POST", "/v1/place-suggestions", {
      now: iso("10:30"), trigger: "arrived", place: library, nextEventAt: iso("14:00"),
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ id: "33333333-3333-4333-8333-333333333333", skip: null,
      suggestion: { taskId: slides.id, reason: "place_suits_memory", notice: { title: "図書館" } } });
    expect(state.inserted).toEqual([{ plan_date: "2026-12-21", trigger: "arrived", place_kind: "other",
      task_id: slides.id, node_id: slides.fm_task_steps[0]?.id, reason: "place_suits_memory" }]);
    for (const place of [{ kind: "home", latitude: 35.6, longitude: 139.7 }, { kind: "other", name: "35.6812,139.7671" }]) {
      expect((await request("POST", "/v1/place-suggestions", { now: iso("10:30"), trigger: "arrived", place })).status).toBe(400);
    }
  });

  it.each([
    ["着いて締切が近い", "arrived", iso("14:00"), true, true],
    ["着いても急がない", "arrived", null, true, false],
    ["予定が終わった", "event_ended", iso("14:00"), true, false],
    ["端末が電話を頼んでいない", "arrived", iso("14:00"), undefined, false],
  ])("%s場合の電話を決める", async (_, trigger, due_at, canRing, rings) => {
    setup([], [], [{ ...slides, due_at }]);
    const ringOnArrival = vi.fn(() => Promise.resolve(iso("10:35")));
    const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => ({ ringOnArrival, cancelArrival: vi.fn() }) } };
    const response = await request("POST", "/v1/place-suggestions", { now: iso("10:30"), trigger, place: library, canRing }, { bindings });
    expect(await response.json()).toMatchObject({ ringAt: rings ? iso("10:35") : null });
    expect(ringOnArrival).toHaveBeenCalledTimes(rings ? 1 : 0);
  });

  it("離れたら、提案の有無にかかわらず着いたときの電話を取り消す", async () => {
    setup([], [{ started_at: iso("10:20"), planned_minutes: 25 }]);
    const cancelArrival = vi.fn(() => Promise.resolve());
    const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => ({ cancelArrival }) } };
    await request("POST", "/v1/place-suggestions", { now: iso("10:30"), trigger: "left", place: { kind: "away" }, canRing: true }, { bindings });
    expect(cancelArrival).toHaveBeenCalledTimes(1);
  });

  it("出さないときは記録せず、理由の種類だけを返す", async () => {
    const state = setup([{ created_at: iso("10:00"), plan_date: "2026-12-21", trigger: "left", place_kind: "home", place_name: null,
      task_id: mail.id, node_id: null, response: "declined" }]);
    const response = await request("POST", "/v1/place-suggestions", { now: iso("10:30"), trigger: "arrived", place: library });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ id: null, suggestion: null, skip: "declined_recently" });
    expect(state.inserted).toEqual([]);
  });

  it("50分の予定で始めた集中の途中には提案しない", async () => {
    const state = setup([], [{ started_at: iso("09:45"), planned_minutes: 50 }]);
    const response = await request("POST", "/v1/place-suggestions", { now: iso("10:30"), trigger: "arrived", place: library });
    expect(await response.json()).toEqual({ id: null, suggestion: null, skip: "focusing" });
    expect(state.inserted).toEqual([]);
  });

  it("応答は1回だけ記録し、無いものには 404 を返す", async () => {
    const state = setup();
    const ok = await request("PATCH", "/v1/place-suggestions/33333333-3333-4333-8333-333333333333", { response: "declined" });
    expect(ok.status).toBe(204);
    expect(state.patched[0]?.query).toContain("response=is.null");
    expect(state.patched[0]?.body).toMatchObject({ response: "declined" });
    const missing = await request("PATCH", "/v1/place-suggestions/44444444-4444-4444-8444-444444444444", { response: "accepted" });
    expect(missing.status).toBe(404);
    expect((await request("PATCH", "/v1/place-suggestions/33333333-3333-4333-8333-333333333333", { response: "later" })).status).toBe(400);
  });
});
