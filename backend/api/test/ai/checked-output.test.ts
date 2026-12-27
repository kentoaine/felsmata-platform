import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { askChecked } from "../../src/ai/checked-output";

afterEach(() => { vi.restoreAllMocks(); });

const env = { OPENAI_API_KEY: "", OPENAI_MODEL: "fixture", ANTHROPIC_API_KEY: "fixture" };
const violation = { code: "duplicate", path: "items", fix: "重なった項目を1つにします。" };
const request = {
  name: "list", system: "一覧にします。", user: "架空の入力",
  schema: z.strictObject({ items: z.string().array() }),
  check: ({ items }: { items: string[] }) => new Set(items).size === items.length ? [] : [violation],
};
const valid = { items: ["青", "赤"] };
const duplicate = { items: ["青", "青"] };
const response = (output: unknown) => ({ choices: [{ message: { content: JSON.stringify(output) } }] });

function script(...outputs: unknown[]) {
  const requests: { messages: { role: string; content: string }[]; system?: string }[] = [];
  const fetcher = vi.fn((_url: string, init: RequestInit) => {
    if (typeof init.body !== "string" || requests.length === outputs.length) throw new Error("unexpected_request");
    requests.push(z.object({
      messages: z.object({ role: z.string(), content: z.string() }).array(), system: z.string().optional(),
    }).parse(JSON.parse(init.body)));
    return Promise.resolve(Response.json(outputs[requests.length - 1]));
  });
  return { fetcher, requests };
}

describe("構造化出力の検査", () => {
  it("初回で通れば1回で終える", async () => {
    const { fetcher } = script(response(valid));
    await expect(askChecked(env, request, fetcher)).resolves.toEqual({ ok: true, value: valid });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("再送の直前にも利用条件を確かめ、許可が失われていたら2回目は送らない", async () => {
    const { fetcher } = script(response(duplicate), response(valid));
    const allowRepair = vi.fn(() => Promise.resolve(false));
    await expect(askChecked(env, { ...request, allowRepair }, fetcher)).resolves.toEqual({ ok: false, violations: [violation] });
    expect(allowRepair).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("元の指示と入力を保ち、前の出力と全違反を後ろへ足す。2回で同じ期限を使う", async () => {
    const { fetcher, requests } = script(response(duplicate), response(valid));
    await expect(askChecked(env, request, fetcher)).resolves.toEqual({ ok: true, value: valid });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[1].signal).toBe(fetcher.mock.calls[0]?.[1].signal);
    expect(requests[1]?.messages.slice(0, 2)).toEqual(requests[0]?.messages);
    expect(JSON.parse(requests[1]?.messages[2]?.content ?? "")).toMatchObject({
      previousOutput: duplicate, violations: [violation],
    });
  });

  it("型が違えば check を通さず、修正後の出力も違反ならその理由だけを返す", async () => {
    const { fetcher, requests } = script(response({ items: [3, null] }), response(duplicate));
    const check = vi.fn(request.check);
    await expect(askChecked(env, { ...request, check }, fetcher)).resolves.toEqual({ ok: false, violations: [violation] });
    expect(check).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(requests[1]?.messages[2]?.content ?? "")).toMatchObject({
      previousOutput: { items: [3, null] },
      violations: [{ path: "items.0", code: "invalid_type" }, { path: "items.1", code: "invalid_type" }],
    });
  });

  it("OpenAI が長さで止まれば、完全に見える JSON も壊れた JSON も採用しない", async () => {
    const length = (content: string) => ({ choices: [{ finish_reason: "length", message: { content } }] });
    const { fetcher, requests } = script(length(JSON.stringify(valid)), length('{"items":'));
    const check = vi.fn(request.check);
    await expect(askChecked(env, { ...request, check }, fetcher)).resolves.toMatchObject({
      ok: false, violations: [{ code: "length", path: "$" }],
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(check).not.toHaveBeenCalled();
    expect(JSON.parse(requests[1]?.messages[2]?.content ?? "")).toMatchObject({ violations: [{ code: "length" }] });
  });

  it("Anthropic の max_tokens は tool_use があっても直しを求める", async () => {
    const tool = { type: "tool_use", name: "list", input: valid };
    const { fetcher, requests } = script(
      { stop_reason: "max_tokens", content: [tool] }, { stop_reason: "tool_use", content: [tool] },
    );
    await expect(askChecked(env, { ...request, provider: "anthropic" }, fetcher)).resolves.toEqual({ ok: true, value: valid });
    expect(requests[1]?.system).toBe(request.system);
    expect(requests[1]?.messages[0]).toEqual(requests[0]?.messages[0]);
    expect(JSON.parse(requests[1]?.messages[1]?.content ?? "")).toMatchObject({ violations: [{ code: "length" }] });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(2).fill("https://api.anthropic.com/v1/messages"));
  });

  it("壊れた JSON を null として採用せず、前回の文字列を添えて修正する", async () => {
    const content = '{"items":';
    const { fetcher, requests } = script({ choices: [{ message: { content } }] }, response(valid));
    const result = await askChecked(env, { ...request, schema: request.schema.nullable(), check: () => [] }, fetcher);
    expect(result).toEqual({ ok: true, value: valid });
    expect(JSON.parse(requests[1]?.messages[2]?.content ?? "")).toMatchObject({
      previousOutput: content, violations: [{ code: "invalid_json" }],
    });
  });

  it("拒否された場合は同じ入力を再送しない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { fetcher } = script({ choices: [{ message: { refusal: "理由", content: null } }] });
    await expect(askChecked(env, request, fetcher)).rejects.toMatchObject({ code: "model_output_invalid" });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(log.mock.calls).toEqual([["OpenAI", "chat_completions", 200, { code: "model_output_invalid" }]]);
  });

  it("通信に失敗した場合は再要求せず、本文をログに残さない", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const fetcher = vi.fn(() => Promise.resolve(new Response(request.user, { status: 503 })));
    await expect(askChecked(env, request, fetcher)).rejects.toMatchObject({ code: "model_error" });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(log.mock.calls).toEqual([["OpenAI", "chat_completions", 503]]);
  });
});
