import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { canSendToSarashina, embed } from "../src/sarashina";

const env = { SARASHINA_API_KEY: "fixture" };
const title = "読書ゼミ";
const vector = [3, -4, ...Array<number>(1534).fill(0)];
const responseBody = (embedding: unknown) => ({ data: [{ embedding }] });

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("Sarashina に送れる文", () => {
  it.each([
    "2号館の図書館", "3番教室", "12月15日", "10:30", "渋谷駅前のカフェ", "◯◯大学", "桐生教授",
    "架空株式会社", "２０２６－１２－１５", "2026-1-2 10:30", "2026/12/15 09:00〜10:00", "2026-12-15T10:30:00+09:00",
    "管理番号 4111111111111112", "管理番号 400000000002", "管理番号 40000000000000000002",
  ])("名称や日時を残す %#", text => {
    expect(canSendToSarashina(text)).toBe(true);
  });

  it.each([
    "", "　", "体 調の話", "頭痛の記録", "通院の予定", "睡眠時間", "ＨＲＶを確認", "体\u200b温を測る",
    "座標 35.123, 139.456", "３５．１２３° Ｎ １３９．４５６° Ｅ", "lat=35.1", "検診の予約", "歯医者", "体重を記録",
    "連絡先 user+memo@example.invalid", "宛先 ａｂｃ＠ｅｘａｍｐｌｅ．ｉｎｖａｌｉｄ",
    "電話 ０３（００００）００００", "09000000000", "連絡先 ０５０−００００−００００", "0 3 0000 0000",
    "電話 +81 90 0000 0000", "＋８１（０）３－００００－００００", "12/15 +81-3-0000-0000",
    "番号 ４１１１ １１１１ １１１１ １１１１", "4000000000006", "4000000000000000006",
    "〒０００ー００００", "000-0000", "0000000", "東京都架空区", "北海道 架空町", "架空県例示村", "京都府架空市",
    "二丁目", "３番地", "架空町１－２－３", "1−2−3", "1 - 2 - 3", "101号室",
    "架空町１ー２ー３", "000ー0000", "架空町１ ー ２ ー ３",
    "架空市架空町 12-34", "架空区仮町12番3号", "000 Example Road", "連絡先 a@invalid", "＋１（２０２）５５５０１００",
    "blood pressure", "Heart-rate", "SpO2", "体脂肪を記録", "座標 00 00", "0°00′00″",
    "N00.00 E000.00", "00°N 000°E", "架空町一番三号", "呼吸数を記録", "37.5℃", "咳が出る",
  ])("対象外の文は埋め込みの入口でも止める %#", async text => {
    const upstream = vi.fn();
    vi.stubGlobal("fetch", upstream);
    expect(canSendToSarashina(text)).toBe(false);
    expect(await embed(env, text, "RETRIEVAL_DOCUMENT", new AbortController().signal)).toBeUndefined();
    expect(upstream).not.toHaveBeenCalled();
  });
});

it.each(["RETRIEVAL_DOCUMENT", "RETRIEVAL_QUERY"] as const)("1文字列を %s で送り、単位ベクトルを返す", async task => {
  const upstream = vi.fn(() => Promise.resolve(Response.json(responseBody(vector))));
  vi.stubGlobal("fetch", upstream);
  const signal = new AbortController().signal;
  const result = await embed(env, title, task, signal);
  expect(upstream).toHaveBeenCalledExactlyOnceWith("https://api.sarashina.ai/v1/embeddings", {
    method: "POST", redirect: "error", signal,
    headers: { Authorization: "Bearer fixture", "Content-Type": "application/json" },
    body: JSON.stringify({ model: "sarashina3-embedding", input: title, task_type: task }),
  });
  expect(result).toHaveLength(1536);
  expect(result?.slice(0, 3)).toEqual([0.6, -0.8, 0]);
  expect(Math.hypot(...(result ?? []))).toBeCloseTo(1);
});

it.each([Number.MIN_VALUE, Number.MAX_VALUE])("絶対値が極端な有限の値でも長さを1にそろえる %#", async value => {
  const embedding = [value, -value, ...Array<number>(1534).fill(0)];
  vi.stubGlobal("fetch", () => Promise.resolve(Response.json(responseBody(embedding))));
  const result = await embed(env, title, "RETRIEVAL_QUERY", new AbortController().signal);
  expect(Math.hypot(...(result ?? []))).toBeCloseTo(1);
});

it("通信例外の内容は残さず失敗を返す", async () => {
  const upstream = vi.fn(() => Promise.reject(new Error("private")));
  vi.stubGlobal("fetch", upstream);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await embed(env, title, "RETRIEVAL_QUERY", new AbortController().signal)).toBeUndefined();
  expect(upstream).toHaveBeenCalledOnce();
  expect(log.mock.calls).toEqual([["Sarashina", "embeddings", 0]]);
});

it.each([429, 403, 500, 503])("HTTP %i で本文を閉じ、状態だけを残し、再試行しない", async status => {
  const response = new Response("private", { status, headers: { "Retry-After": "1" } });
  assert(response.body);
  const cancel = vi.spyOn(response.body, "cancel");
  const upstream = vi.fn(() => Promise.resolve(response));
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", upstream);
  expect(await embed(env, title, "RETRIEVAL_QUERY", new AbortController().signal)).toBeUndefined();
  expect(cancel).toHaveBeenCalledOnce();
  expect(upstream).toHaveBeenCalledOnce();
  expect(log.mock.calls).toEqual([["Sarashina", "embeddings", status]]);
});

it.each([
  () => new Response("invalid"),
  () => Response.json({ data: [] }),
  () => Response.json(responseBody(vector.slice(1))),
  () => Response.json(responseBody([...vector, 0])),
  () => Response.json(responseBody(["3", ...vector.slice(1)])),
  () => Response.json(responseBody(Array<number>(1536).fill(0))),
  () => new Response(JSON.stringify(responseBody(vector)).replace("[3,", "[1e400,")),
  () => new Response(" ".repeat(65536) + JSON.stringify(responseBody(vector))),
  () => Response.json(responseBody(vector), { headers: { "content-length": "65537" } }),
])("不正な応答と過大な応答は再試行しない %#", async reply => {
  const upstream = vi.fn(() => Promise.resolve(reply()));
  vi.stubGlobal("fetch", upstream);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await embed(env, title, "RETRIEVAL_DOCUMENT", new AbortController().signal)).toBeUndefined();
  expect(upstream).toHaveBeenCalledOnce();
  expect(log.mock.calls).toEqual([["Sarashina", "embeddings", 200]]);
});

it("鍵がなければ送らず、期限後に届いた正常な応答も使わない", async () => {
  const controller = new AbortController();
  const upstream = vi.fn(() => {
    controller.abort();
    return Promise.resolve(Response.json(responseBody(vector)));
  });
  vi.stubGlobal("fetch", upstream);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect(await embed({}, title, "RETRIEVAL_QUERY", controller.signal)).toBeUndefined();
  expect(upstream).not.toHaveBeenCalled();
  expect(await embed(env, title, "RETRIEVAL_QUERY", controller.signal)).toBeUndefined();
  expect(upstream).toHaveBeenCalledOnce();
  expect(log.mock.calls).toEqual([["Sarashina", "embeddings", 0]]);
});

it.each([
  ["宛先は f.i+x@example.invalid", "f.i+x"],
  ["メールは ｆｉｘ＠ｅｘａｍｐｌｅ．ｉｎｖａｌｉｄ", "fix"],
  ["電話は ０５０−００００−００００", "050"],
  ["窓口 +81 (0)3 0000 0000", "0000"],
  ["住所：架空県例示市中央町1丁目2番3号 架空荘101号室", "架空"],
  ["架空町 1-2-3", "架空町"],
  ["000 Example Road", "Example"],
  ["カード ４１１１ １１１１ １１１１ １１１１", "4111"],
  ["資料2 4111 1111 1111 1111 3", "4111"],
  ["２０２６-１２-１５のあとに1-2-3", "1-2-3"],
  ["担当は 空\u200b 想くん", "想"],
])("識別子を伏せて残りの文だけを埋め込む %#", async (identifier, privatePart) => {
  const sent: string[] = [];
  vi.stubGlobal("fetch", (_url: string, init: RequestInit) => {
    assert(typeof init.body === "string");
    sent.push(init.body);
    return Promise.resolve(Response.json(responseBody(vector)));
  });
  await embed(env, "図を描いてから書く。" + identifier + "。見出しを決める", "RETRIEVAL_DOCUMENT",
    new AbortController().signal, undefined, "空想");
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("図を描いてから書く");
  expect(sent[0]).toContain("見出しを決める");
  expect(sent[0]).toContain("[伏字]");
  expect(sent[0]).not.toContain(privatePart);
});

it.each(["血圧", "体温 37.5℃", "HRV", "パスワード:例示", "緯度 00.00", "服薬中"])(
  "連絡先に混じった健康・秘密・座標の文は伏せ字にしても送らない %#", async topic => {
    const upstream = vi.fn();
    await embed(env, "下書き。住所：例示町 " + topic + "。見出しを決める", "RETRIEVAL_QUERY", new AbortController().signal, upstream);
    expect(upstream).not.toHaveBeenCalled();
  },
);
