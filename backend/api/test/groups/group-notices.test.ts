import { afterEach, expect, it, vi } from "vitest";
import { conditionNoticeText } from "../../src/groups/notice";
import { bodyOf, groupId } from "../connectors/connector-request";
import { fakeDb, request, userId } from "./group-request";

const path = `/v1/groups/${groupId}/notice`;
const preview = "サンプルさんは今日、会議の参加は厳しいかもしれません。今日のコンディションは『余裕は少なめ』です。";
const previewId = "a".repeat(64);
const destination = { provider: "slack", workspace_name: "作業場", channel_name: "連絡", revision: 3 };
const state = { status: "off", scope: "overall", preview_id: previewId, destinations: [destination] };
const row = { ...state, display_name: "サンプル" };
const optIn = { enabled: true, targets: { slack: 3 }, preview_id: previewId,
  notice_version: "notice-v1", judge_version: "notice-jev-v1" };

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("本人の JWT で投稿先と固定文だけを確認でき、既定は知らせない", async () => {
  const db = fakeDb([row]);
  const res = await request("GET", path);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ ...state, preview });
  expect(bodyOf(db,"/fm_group_notice")).toEqual({ p_group_id: groupId });
  expect(db).toHaveBeenCalledOnce();
});

it("本人の同意は見本と投稿先の版、Jev の同意は別の版で保存する", async () => {
  const db = fakeDb(new Map<string, unknown>([
    ["rpc/fm_group_set_notice", null], ["rpc/fm_group_notice", [{ ...row, status: "enabled" }]],
  ]));
  const res = await request("PUT", path, optIn);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ ...state, status: "enabled", preview });
  expect(bodyOf(db,"/fm_group_set_notice")).toEqual({
    p_group_id: groupId, p_targets: { slack: 3 }, p_preview_id: previewId,
    p_notice_version: "notice-v1", p_judge_version: "notice-jev-v1",
  });
});

it("取り消しには接続の版や Jev の許可を求めない", async () => {
  const db = fakeDb(new Map<string, unknown>([["rpc/fm_group_set_notice", null], ["rpc/fm_group_notice", [row]]]));
  const res = await request("PUT", path, { enabled: false });
  expect(res.status).toBe(200);
  expect(bodyOf(db, "/fm_group_set_notice")).toEqual({
    p_group_id: groupId, p_targets: null, p_preview_id: null, p_notice_version: null, p_judge_version: null,
  });
});

it("確認中の変更には 409 と最新の投稿先を返す。前の設定は再送しない", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const current = { ...state, status: "destination_changed", destinations: [{ ...destination, channel_name: "変更先", revision: 4 }] };
  const db = fakeDb([{ ...current, display_name: row.display_name }]);
  db.mockImplementationOnce(() => Response.json({ details: "fixture" }, { status: 409 }));
  const res = await request("PUT", path, optIn);
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: "notice_changed", current: { ...current, preview } });
  expect(db).toHaveBeenCalledTimes(2);
  expect(log.mock.calls).toEqual([["PostgREST", "fm_group_set_notice", 409]]);
});

it.each([
  { ...optIn, judge_version: undefined }, { ...optIn, notice_version: "old" }, { ...optIn, user_id: userId },
  { ...optIn, preview_id: "old" }, { ...optIn, targets: { unknown: 3 } }, { ...optIn, targets: {} },
  { ...optIn, targets: { slack: 0 } }, { ...optIn, text: "自由文" }, { enabled: false, targets: { line: 1 } },
])("同意・投稿先が欠けた指定と他人の設定、自由文を断る", async input => {
  const db = fakeDb();
  expect((await request("PUT", path, input)).status).toBe(400);
  expect(db).not.toHaveBeenCalled();
});

it("非所属・停止中は403、許可外の情報が混じったら応答を閉じる", async () => {
  fakeDb([]);
  expect((await request("GET", path)).status).toBe(403);
  for (const extra of [{ score: 50 }, { facts: {} }, { destinations: [{ ...destination, token_cipher: "fixture" }] }]) {
    fakeDb([{ ...row, ...extra }]);
    const res = await request("GET", path);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "unexpected_data" });
  }
});

it.each(["", "@everyone", "見本\n別の文", "記号！", "見本\u{1f4de}", "1\ufe0f\u20e3", "字".repeat(41)])("表示名から投稿へ余分な内容を入れない", name => {
  expect(conditionNoticeText(name, "low")).toBe(preview.replace("サンプル","メンバー"));
});
