import { describe, expect, it, vi } from "vitest";
import { openAIChooser } from "../src/openai.js";

const input = {
  now: "2026-11-02T12:50:00+09:00",
  sleepDebtMinutes: 110,
  slots: [{ id: "slot-1245", start: "2026-11-02T12:45:00+09:00", end: "2026-11-02T14:40:00+09:00",
    candidates: [{ choice: "nap" as const, title: "昼寝 20分", reason: "昨夜は5時間40分だったから" }] }],
};

describe("openAIChooser", () => {
  it("asks for a strict JSON schema and reads the decisions", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      output: [{ type: "message", content: [{ type: "output_text", text: '{"decisions":[{"slotId":"slot-1245","choice":"nap"}]}' }] }],
    })));
    const chooser = openAIChooser({ apiKey: "test-key", model: "test-model", fetch: fetchMock as unknown as typeof fetch });
    await expect(chooser.choose(input)).resolves.toEqual([{ slotId: "slot-1245", choice: "nap" }]);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse(String(init.body));
    expect(body.model).toBe("test-model");
    expect(body.text.format).toMatchObject({ type: "json_schema", strict: true });
    expect(JSON.parse(body.input)).toEqual(input);
  });

  it("throws on an HTTP error so the plan falls back to the rule", async () => {
    const chooser = openAIChooser({ apiKey: "k", model: "m", fetch: (async () => new Response("", { status: 500 })) as typeof fetch });
    await expect(chooser.choose(input)).rejects.toThrow("openai 500");
  });
});
