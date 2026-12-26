import { afterEach, expect, it, vi } from "vitest";
import { env, fakeDb, request, userId, web } from "./group-request";

const groupId = crypto.randomUUID();
const id = crypto.randomUUID();
const member = crypto.randomUUID();
const base = `/v1/groups/${groupId}/meetings`;
const item = `${base}/${id}`;
const fields = {
  title: "資料の確認", start_at: "2026-12-19T09:00:00+09:00", end_at: "2026-12-19T10:00:00+09:00",
  meeting_url: "https://meet.example.invalid/room?mode=video",
};
const row = {
  ...fields, id, group_id: groupId, created_by: userId, created_at: "2026-12-17T15:00:00Z",
  updated_at: "2026-12-18T01:00:00Z", participants: [{ user_id: member }],
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("既定では日本時間の今日0時と重なる会議から、時刻とID順で100件まで返す", async () => {
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-18T15:01:00Z"));
  const db = fakeDb(Array.from({ length: 101 }, () => row));
  const res = await request("GET", base, undefined, { origin: web, bindings: { ...env, BUTCHINGU_WEB_ORIGINS: web } });
  expect(res.status).toBe(200);
  expect(res.headers.get("Access-Control-Allow-Origin")).toBe(web);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ meetings: Array.from({ length: 100 }, () => row), has_more: true });
  expect(db.mock.calls.map(([url]) => [url.pathname, Object.fromEntries(url.searchParams)])).toEqual([
    ["/rest/v1/fm_group_meetings", {
      select: "id,group_id,title,start_at,end_at,meeting_url,created_by,created_at,updated_at,participants:fm_group_meeting_participants(*)",
      group_id: `eq.${groupId}`, end_at: "gt.2026-12-18T15:00:00.000Z", order: "start_at.asc,id.asc", limit: "101", offset: "0",
    }],
  ]);
});

it("期間は開始を含み終了を含まず、出欠の列がないDBでも参加者のIDを返す", async () => {
  const db = fakeDb([{ ...row, extra: true, participants: [{ user_id: member, extra: true }] }]);
  const query = new URLSearchParams({ from: fields.start_at, to: fields.end_at, limit: "1", offset: "4" });
  const res = await request("GET", `${base}?${query.toString()}`);
  expect(await res.json()).toEqual({ meetings: [row], has_more: false });
  expect(db.mock.calls.map(([url]) => Object.fromEntries(url.searchParams))).toMatchObject([{
    end_at: "gt.2026-12-19T00:00:00.000Z", start_at: "lt.2026-12-19T01:00:00.000Z", limit: "2", offset: "4",
  }]);
});

it("一覧と個別取得で、参加者のIDと回答だけを返し、未回答と欠席を区別する", async () => {
  const participants = [{ user_id: member, attendance: "declined" }, { user_id: userId, attendance: null }];
  fakeDb([{ ...row, participants: participants.map(person => ({ ...person, required_status: "active", extra: true })) }]);
  const expected = { ...row, participants };
  expect(await (await request("GET", base)).json()).toEqual({ meetings: [expected], has_more: false });
  expect(await (await request("GET", item)).json()).toEqual(expected);
});

it.each(["declined", null])("読み直した時の出欠が %s の場合だけ更新する", async previous => {
  const db = fakeDb([]);
  const res = await request("PUT", item + "/attendance", { attendance: "async", previous });
  expect(res.status).toBe(404);
  const [url, init] = db.mock.calls[0] ?? [];
  expect(url?.searchParams.get("attendance")).toBe(previous === null ? "is.null" : "eq." + previous);
  expect(init?.body).toEqual(JSON.stringify({ attendance: "async" }));
});

it.each(["attending", "declined", "async", null])("本人の出欠 %s だけを会議とチームで絞って保存する", async attendance => {
  const db = fakeDb([{ attendance, extra: true }]);
  const res = await request("PUT", item + "/attendance", { attendance });
  expect(res.status).toBe(200);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ attendance });
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.method, Object.fromEntries(url.searchParams), init.body])).toEqual([
    ["/rest/v1/fm_group_meeting_participants", "PATCH", {
      group_id: `eq.${groupId}`, meeting_id: `eq.${id}`, user_id: `eq.${userId}`, select: "attendance",
    }, JSON.stringify({ attendance })],
  ]);
});

it("出欠には本人以外の指定、理由、付随情報や不明な回答を受け付けない", async () => {
  const db = fakeDb();
  const path = item + "/attendance";
  for (const body of [{}, { attendance: false }, { attendance: "unknown" }, { attendance: "declined", user_id: member },
    { attendance: "async", reason: "other" }, { attendance: null, notify: true }, { attendance: "attending", participant_ids: [] }]) {
    const res = await request("PUT", path, body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_input" });
  }
  for (const target of [base + "/bad/attendance", path + "?user_id=" + member]) {
    expect((await request("PUT", target, { attendance: "declined" })).status).toBe(400);
  }
  expect((await request("PATCH", item, { attendance: "declined" })).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it("回答できる行がなければ参加者を追加せず404を返す", async () => {
  const db = fakeDb();
  const res = await request("PUT", item + "/attendance", { attendance: "declined" });
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: "not_found" });
  expect(db).toHaveBeenCalledOnce();
});

it("一覧の期間外でもチームと会議の両方を指定して1件を読む", async () => {
  const db = fakeDb([{ ...row, google_event_key: "a".repeat(64) }]);
  const res = await request("GET", item);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual(row);
  expect(db.mock.calls.map(([url]) => Object.fromEntries(url.searchParams))).toMatchObject([{
    group_id: `eq.${groupId}`, id: `eq.${id}`,
  }]);
});

it("照合時だけグループの登録済みキーを全ページ分返し、個々の予定を問い合わせさせない", async () => {
  const key = "a".repeat(64);
  const db = fakeDb([{ google_event_key: key, ...row }]);
  const page = Array.from({ length: 500 }, (_, index) => ({ google_event_key: index.toString(16).padStart(64, "0") }));
  db.mockReturnValueOnce(Response.json(page));
  const path = base + "/google-imports";
  const res = await request("GET", path);
  expect(res.headers.get("Cache-Control")).toBe("no-store");
  expect(await res.json()).toEqual({ google_event_keys: [...page.map(item => item.google_event_key), key] });
  expect((await request("GET", path + "?id=bad")).status).toBe(400);
  expect(db.mock.calls.map(([url]) => [url.pathname, Object.fromEntries(url.searchParams)])).toEqual(
    ["0", "500"].map(offset => ["/rest/v1/fm_group_meetings", {
      select: "google_event_key", group_id: `eq.${groupId}`, google_event_key: "not.is.null", order: "google_event_key.asc",
      limit: "500", offset,
    }]));
});

it("取り込み元は新規登録でだけ受け取り、予定の詳細や外部の参加者名簿を保存しない", async () => {
  const db = fakeDb([{ id }]);
  const imported = { ...fields, google_event_key: "b".repeat(64) };
  const res = await request("POST", base, imported);
  expect(res.status).toBe(201);
  expect(await res.json()).toEqual({ id });
  expect(db.mock.calls[0]?.[1].body).toBe(JSON.stringify({ p_group_id: groupId, p_meeting_id: null, p_fields: imported }));
  for (const change of [
    { google_event_key: null }, { google_event_key: "raw-id" }, { google_event_key: "x".repeat(64) },
    { google_event_key: "f".repeat(65) }, { participant_ids: ["external"] },
    { description: "説明" }, { location: "場所" }, { attendees: [] }, { provider_token: "invalid" },
  ]) {
    expect((await request("POST", base, { ...imported, ...change })).status).toBe(400);
  }
  expect((await request("PATCH", item, imported)).status).toBe(400);
  expect(db).toHaveBeenCalledOnce();
});

it("Google 会議の登録時と登録後に、選んだチームの参加者だけを指定できる", async () => {
  const db = fakeDb([{ id }]);
  const imported = { ...fields, google_event_key: "b".repeat(64) };
  expect((await request("POST", base, { ...imported, participant_ids: [member] })).status).toBe(201);
  const response = await request("PATCH", item, { participant_ids: [member, userId] });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ id });
  expect(db.mock.calls.map(([, init]) => init.body)).toEqual([
    JSON.stringify({ p_group_id: groupId, p_meeting_id: null, p_fields: imported, p_participant_ids: [member] }),
    JSON.stringify({ p_group_id: groupId, p_meeting_id: id, p_fields: {}, p_participant_ids: [member, userId] }),
  ]);
});

it("同じ予定の同時取り込みには照合用の値を含まない409を返す", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const google_event_key = "b".repeat(64);
  fakeDb({ code: "23505", details: google_event_key }, 409);
  const res = await request("POST", base, { ...fields, google_event_key });
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "conflict" });
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_save_meeting", 409]]);
});

it("会議と参加者を1回で登録し、部分編集では省略と解除を区別する", async () => {
  const db = fakeDb([{ id }]);
  const create = await request("POST", base, { ...fields, title: ` ${fields.title} `, participant_ids: [userId, member] });
  expect(create.status).toBe(201);
  expect(await create.json()).toEqual({ id });
  const title = "題".repeat(120);
  expect((await request("PATCH", item, { title })).status).toBe(200);
  expect((await request("PATCH", item, { meeting_url: null, participant_ids: [] })).status).toBe(200);
  const rpc = "/rest/v1/rpc/fm_group_save_meeting";
  const target = { p_group_id: groupId, p_meeting_id: id };
  expect(db.mock.calls.map(([url, init]) => [url.pathname + url.search, init.method, init.body])).toEqual([
    [rpc, "POST", JSON.stringify({ ...target, p_meeting_id: null, p_fields: fields, p_participant_ids: [userId, member] })],
    [rpc, "POST", JSON.stringify({ ...target, p_fields: { title } })],
    [rpc, "POST", JSON.stringify({ ...target, p_fields: { meeting_url: null }, p_participant_ids: [] })],
  ]);
});

it("削除ではグループと会議の両方で絞り込む", async () => {
  const db = fakeDb([{ id }]);
  const res = await request("DELETE", item);
  expect(res.status).toBe(204);
  expect(await res.text()).toBe("");
  expect(db.mock.calls.map(([url, init]) => [url.pathname, init.method, Object.fromEntries(url.searchParams)])).toEqual([
    ["/rest/v1/fm_group_meetings", "DELETE", { group_id: `eq.${groupId}`, id: `eq.${id}`, select: "id" }],
  ]);
});

it.each(["GET", "DELETE", "PATCH"])("対象の行が無い %s は404を返す", async method => {
  fakeDb();
  const res = await request(method, item, method === "PATCH" ? { title: "確認" } : undefined);
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: "not_found" });
});

it("会議の不正な入力はDBに送らず、入力内容を返さない", async () => {
  const db = fakeDb();
  for (const change of [
    { title: "　 " }, { title: "題".repeat(121) }, { start_at: "2026-12-19" }, { end_at: fields.start_at },
    { end_at: "2026-12-18T23:59:00Z" }, { end_at: "2026-12-20T00:00:01Z" }, { participant_ids: ["no"] },
    { participant_ids: [member, member.toUpperCase()] }, { created_by: userId }, { group_id: groupId },
    ...["http://meet.example.invalid", "https:room", "https:///bad", "javascript:bad", "https://meet.example.invalid:0",
      "https://meet.example.invalid:67890", "https://a@b", "https://a b", "https://a\\b", "https://a/" + "a".repeat(2048)]
      .map(meeting_url => ({ meeting_url })),
  ]) {
    const res = await request("POST", base, { ...fields, ...change });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_input" });
  }
  for (const body of [{}, { start_at: fields.end_at, end_at: fields.start_at }, { id }, { participant_ids: null }]) {
    expect((await request("PATCH", item, body)).status).toBe(400);
  }
  expect((await request("POST", base, { title: "打ち合わせ" })).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it("不正なID、絞り込み、順序が逆の期間を拒否する", async () => {
  const db = fakeDb();
  for (const query of ["?from=bad", "?to=bad", "?limit=0", "?limit=101", "?offset=-1", "?other=1",
    "?from=2026-12-19T01:00:00Z&to=2026-12-19T00:00:00Z", "/bad"]) {
    expect((await request("GET", base + query)).status).toBe(400);
  }
  expect((await request("GET", "/v1/groups/bad/meetings")).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it.each([
  ["42501", 403, "forbidden"], ["23503", 409, "conflict"], ["23514", 400, "invalid_input"],
] as const)("DBの拒否 %s は会議の内容をログや応答に残さない", async (code, status, error) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  fakeDb({ code, message: fields.title, details: fields.meeting_url }, status);
  const res = await request("PATCH", item, { start_at: fields.start_at });
  expect(res.status).toBe(status);
  expect(await res.json()).toEqual({ error });
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_save_meeting", status]]);
});
