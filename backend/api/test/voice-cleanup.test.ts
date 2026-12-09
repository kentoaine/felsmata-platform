import { afterEach, describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import app from "../src/index";
import { sweepConversations } from "../src/voice-cleanup";

const env = { ELEVENLABS_API_KEY: "k", ELEVENLABS_AGENT_ID: "agent_1" } as Env;

function row(id: string, status = "done", agent = "agent_1") {
  return { conversation_id: id, agent_id: agent, status, transcript: [{ role: "user", message: "読まない本文" }] };
}

function fakeVoice(pages: object[], deleteStatus: (id: string) => number = () => 204) {
  const requests: { method: string; url: URL; redirect: RequestInit["redirect"] }[] = [];
  const fetcher = (input: string, init: RequestInit) => {
    const url = new URL(input);
    requests.push({ method: init.method ?? "GET", url, redirect: init.redirect });
    if (init.method === "DELETE") return Promise.resolve(new Response(null, { status: deleteStatus(url.pathname.split("/").pop() ?? "") }));
    const index = Number(url.searchParams.get("cursor") ?? "0");
    return Promise.resolve(Response.json(pages[index] ?? { conversations: [], has_more: false }));
  };
  return { fetcher, requests };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("ElevenLabs に残った通話の記録を消す", () => {
  it("このエージェントの終わった会話だけを、一覧をめくり終えてから消す", async () => {
    const { fetcher, requests } = fakeVoice([
      { conversations: [row("a"), row("b", "in-progress"), row("c", "done", "agent_other")], has_more: true, next_cursor: "1" },
      { conversations: [row("d", "failed"), row("e", "processing")], has_more: false },
    ]);
    expect(await sweepConversations(env, fetcher)).toEqual({ deleted: 2, failed: 0 });
    expect(requests.map((request) => `${request.method} ${request.url.pathname.split("/").pop() ?? ""}`))
      .toEqual(["GET conversations", "GET conversations", "DELETE a", "DELETE d"]);
    const list = requests[0]?.url.searchParams;
    expect(list?.get("agent_id")).toBe("agent_1");
    expect(list?.get("summary_mode")).toBe("exclude");
    expect(requests.every((request) => request.redirect === "manual")).toBe(true);
  });

  it("消せなかった会話は数え、状態だけを記録する", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { fetcher } = fakeVoice([{ conversations: [row("a"), row("b")], has_more: false }], (id) => (id === "a" ? 429 : 404));
    expect(await sweepConversations(env, fetcher)).toEqual({ deleted: 1, failed: 1 });
    expect(log.mock.calls).toEqual([["ElevenLabs", "conversation", 429]]);
  });

  it("一覧が読めなければ何も消さず、状態だけを記録する", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const requests: string[] = [];
    const fetcher = (_: string, init: RequestInit) => {
      requests.push(init.method ?? "GET");
      return Promise.resolve(new Response("{}", { status: 401 }));
    };
    expect(await sweepConversations(env, fetcher)).toEqual({ deleted: 0, failed: 0 });
    expect(requests).toEqual(["GET"]);
    expect(log.mock.calls).toEqual([["ElevenLabs", "conversations", 401]]);
  });

  it("エージェント ID が形に合わなければ何も呼ばない", async () => {
    const { fetcher, requests } = fakeVoice([]);
    expect(await sweepConversations({ ...env, ELEVENLABS_AGENT_ID: "../x" }, fetcher)).toEqual({ deleted: 0, failed: 0 });
    expect(requests).toEqual([]);
  });

  it("定期実行の入口から掃除を始める", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (input: string) => {
      urls.push(input);
      return Promise.resolve(Response.json({ conversations: [], has_more: false }));
    });
    const waits: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (promise: Promise<unknown>) => {
        waits.push(promise);
      },
    } as ExecutionContext;
    app.scheduled({ cron: "*/15 * * * *", scheduledTime: 0, noRetry: () => undefined }, env, ctx);
    await Promise.all(waits);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain("/v1/convai/conversations?agent_id=agent_1");
  });
});
