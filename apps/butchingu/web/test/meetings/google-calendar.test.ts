import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { takeCalendarToken } from "../../src/auth/calendar-oauth";
import { readGoogleCalendar } from "../../src/meetings/google-calendar";

vi.mock("../../src/auth/calendar-oauth", () => ({ takeCalendarToken: vi.fn() }));
const send = vi.fn<typeof fetch>();
const now = "2026-12-19T00:00:00.000Z";
const event = {
  id: "event", summary: "  企画の確認  ", start: { dateTime: "2026-12-19T09:00:00+09:00" },
  end: { dateTime: "2026-12-19T10:00:00+09:00" }, status: "confirmed",
};
const video = "https://meet.example.invalid/room";
const read = (group = "group") => readGoogleCalendar(group, "member", new AbortController().signal);

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", send);
  vi.spyOn(Date, "now").mockReturnValue(Date.parse(now));
  vi.mocked(takeCalendarToken).mockResolvedValue(crypto.randomUUID());
});
afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); });

it("primary の14日分だけをページ末尾まで読み、取り消し・終日・開始済み・範囲外を除く", async () => {
  const marker = crypto.randomUUID();
  vi.mocked(takeCalendarToken).mockResolvedValue(marker);
  send.mockResolvedValueOnce(Response.json({ nextPageToken: "next page", items: [
    { ...event, hangoutLink: video, description: "説明", location: "場所", attendees: [{}] },
    { id: "cancelled", status: "cancelled" },
    { id: "day", start: { date: "2026-12-20" }, end: { date: "2026-12-21" } },
    { ...event, id: "past", start: { dateTime: "2026-12-18T23:59:59Z" } },
    { ...event, id: "future", start: { dateTime: "2027-01-02T00:00:00Z" } },
  ] })).mockResolvedValueOnce(Response.json({ items: [
    { ...event, id: "second", conferenceData: { entryPoints: [
      { entryPointType: "phone", uri: "tel:0" }, { entryPointType: "video", uri: video },
    ] } },
  ] }));
  const rows = await read();
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.key).toMatch(/^[a-f0-9]{64}$/);
    expect(row).toEqual({ key: row.key, reason: "", draft: {
      title: "企画の確認", startAt: event.start.dateTime, endAt: event.end.dateTime, meetingUrl: video, participantIds: [],
    } });
  }
  expect(send).toHaveBeenCalledTimes(2);
  const headers = readFileSync("public/_headers", "utf8");
  for (const [index, [request, init]] of send.mock.calls.entries()) {
    const url = new URL(request instanceof Request ? request.url : request);
    expect(url.origin + url.pathname).toBe("https://www.googleapis.com/calendar/v3/calendars/primary/events");
    expect(headers).toContain(url.origin + url.pathname);
    expect(url.searchParams.get("pageToken")).toBe(index ? "next page" : null);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      timeMin: now, timeMax: "2027-01-02T00:00:00.000Z", orderBy: "startTime", singleEvents: "true", showDeleted: "false",
    });
    const fields = url.searchParams.get("fields");
    expect(fields).toContain("nextPageToken");
    expect(fields).not.toMatch(/attendees|description|location|organizer|creator|email/);
    expect(url.href.includes(marker)).toBe(false);
    expect(init).toMatchObject({ credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer", redirect: "error" });
    expect(new Headers(init?.headers).get("Authorization") === `Bearer ${marker}`).toBe(true);
  }
});

it("同じ回を別の人が移動後に読んでも一致し、繰り返しの別の回と別チームは区別する", async () => {
  const series = { ...event, iCalUID: "shared-series", originalStartTime: event.start };
  const moved = { ...series, id: "moved", summary: "変更", start: { dateTime: "2026-12-19T00:15:00Z" },
    originalStartTime: { dateTime: now } };
  const next = { ...series, id: "next", originalStartTime: { dateTime: "2026-12-26T00:00:00Z" } };
  send.mockImplementation(() => Promise.resolve(Response.json({ items: [series, moved, next] })));
  const rows = await read();
  expect(rows.map(row => row.draft.title)).toEqual(["変更", "企画の確認"]);
  expect(rows[0]?.key).not.toBe(rows[1]?.key);
  expect((await read("other"))[0]?.key).not.toBe(rows[0]?.key);
  send.mockResolvedValueOnce(Response.json({ items: [series] }));
  expect((await read())[0]?.key).toBe(rows[0]?.key);
});

it("手入力と同じ上限まで許し、題名・時間・リンクが不正な予定も一覧に理由を残す", async () => {
  const day = { dateTime: "2026-12-20T00:00:00Z" };
  const changes = [
    { summary: "𠮷".repeat(120), end: day }, { summary: "　 " }, { summary: "𠮷".repeat(121) },
    { end: event.start }, { end: { dateTime: "2026-12-20T00:00:01Z" } }, { endTimeUnspecified: true },
    { start: { dateTime: "bad" } }, { end: undefined }, { hangoutLink: "http://meet.example.invalid" },
    { hangoutLink: "https://meet.example.invalid:0" }, { hangoutLink: "https://meet.example.invalid/" + "a".repeat(2048) },
    { conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:0" }] } },
  ];
  send.mockResolvedValueOnce(Response.json({ items: changes.map((change, id) => ({ ...event, ...change, id: String(id) })) }));
  const rows = await read();
  const expected = ["", "題名がありません", "120字", "開始より後", "24時間", "日時", "日時", "日時", "リンク", "リンク", "リンク", ""];
  expect(rows).toHaveLength(expected.length);
  expected.forEach((reason, index) => {
    if (reason) expect(rows[index]?.reason).toContain(reason);
    else expect(rows[index]?.reason).toBe("");
  });
  expect(rows.at(-1)?.draft.meetingUrl).toBeNull();
});

it("Google のエラー本文は表示せず、ページの繰り返しで取得を打ち切る", async () => {
  send.mockResolvedValueOnce(new Response("応答の詳細", { status: 403 }));
  await expect(read()).rejects.toThrow("予定を読み込めませんでした。");
  send.mockImplementation(() => Promise.resolve(Response.json({ nextPageToken: "repeat" })));
  await expect(read()).rejects.toThrow("予定の続きを読み込めませんでした。");
  expect(send).toHaveBeenCalledTimes(3);
});
