import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { decideRing, type ContactRecord } from "../../../src/calls/scheduling/ring-decision";
import { apns, DAY, env, rules, scheduler, start, token } from "./ring-support";

const minute = 60_000;
const iso = (at: number) => new Date(at).toISOString();
const home = { label: "home", observedAt: iso(start) } as const;
const morning = { at: start, kind: "morning" } as const;
const response = z.object({ callId: z.uuid() });

const history = [1, 2, 3].map((days): ContactRecord => ({
  key: crypto.randomUUID(), callId: crypto.randomUUID(), kind: "nudge", state: "accepted", mode: "ring",
  at: start - days * DAY + 6 * 60 * minute, place: "home", response: days === 1 ? "answered" : "missed",
}));

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("同じ場所での電話の応答", () => {
  it.each(["場所なし", "同意なし", "1時間超", "1時間以内"])("詳細計画なし・%s でも朝の電話から45分は合意した開始を通知にする", async state => {
    for (const gap of [35, 45]) {
      vi.setSystemTime(start);
      const { object, values } = scheduler(await env("SPACING"));
      await object.setDevice(token, "production");
      await object.setDevice(token, "production", "push");
      const first = start + minute;
      const when = first + gap * minute;
      const block = { actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: when - 15 * minute, agreed: true };
      const place = state === "場所なし" ? undefined : { ...home, observedAt: iso(state === "1時間超" ? start - 60 * minute : start) };
      await object.setRules({
        ...rules({ aiConsent: state !== "同意なし", place }),
        agreedPlan: { date: "2026-12-08", blocks: [block], outlooks: [] },
      });
      await object.setTaskContact(true, start);
      await object.setAgreed([block.start]);
      const sends = apns(200);
      vi.setSystemTime(first);
      await object.alarm();
      await object.answered("morning");
      vi.setSystemTime(when);
      await object.alarm();
      expect(sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type")))
        .toEqual(["voip", gap === 45 ? "voip" : "alert"]);
      if (state !== "1時間以内") expect(JSON.stringify(values.get("contacts"))).not.toContain("place");
    }
  });

  it.each([true, false])("時間帯が違っても3回中1回なら通知にし、別の場所では鳴らす。詳細計画 %s", ladder => {
    const decide = (contacts: ContactRecord[], label: "home" | "work" | "away" = "home", age = 0, aiConsent = true) =>
      decideRing(rules({ aiConsent, ladder: ladder ? {} : undefined, place: { label, observedAt: iso(start - age) } }),
        morning, contacts, [], start);
    expect(decide(history.slice(1))).toBe("ring");
    expect(decide(history)).toBe("notify");
    const earlier = history.map(row => ({ ...row, callId: crypto.randomUUID(), at: row.at - 3 * DAY }));
    expect(decide([...history, ...earlier])).toBe("notify");
    expect(decide([...history, ...earlier.slice(0, 2)])).toBe("ring");
    expect(decide(history, "home", 60 * minute)).toBe("notify");
    expect(decide(history, "work")).toBe("ring");
    expect(decide(history, "away")).toBe("ring");
    expect(decide(history, "home", 60 * minute + 1)).toBe("ring");
    expect(decide(history, "home", -1)).toBe("ring");
    expect(decide(history, "home", 0, false)).toBe("ring");
    expect(decide(history.map(row => ({ ...row, response: "answered" })))).toBe("ring");
    for (const change of [{ mode: "notify" }, { state: "failed" }, { state: "uncertain" }, { state: "sending" },
      { at: start - 28 * DAY }, { place: "away" }, { place: undefined }] as const) {
      expect(decide(history.map((row, i) => i ? row : { ...row, ...change }))).toBe("ring");
    }
  });

  it.each([true, false])("届いた通知は着信の母数に入れない。詳細計画 %s", ladder => {
    const settings = rules({ aiConsent: true, ladder: ladder ? {} : undefined, place: home });
    const notices = history.map(row => ({ ...row, mode: "notify" as const }));
    expect(decideRing(settings, morning, [...history.slice(1), ...notices], [], start)).toBe("ring");
  });

  it("出にくい場所ではJevを呼ばずに朝を通知し、同意のない再同期で場所だけを忘れる", async () => {
    const { object, values } = scheduler({ ...await env("NOJEV"), TYPESAFE_API_KEY: "fixture" });
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    await object.setRules(rules({ aiConsent: true, place: home, ladder: {} }));
    await object.setTaskContact(true, start);
    values.set("contacts", structuredClone(history));
    const sends = apns(200);
    vi.setSystemTime(start + minute);
    await object.alarm();
    expect(sends).toHaveBeenCalledOnce();
    expect(new Headers(sends.mock.calls[0]?.[1].headers).get("apns-push-type")).toBe("alert");
    expect((await object.status()).last).toMatchObject({ decision: "notify", decisionSource: "default" });
    await object.setRules(rules({ aiConsent: false, ladder: {} }));
    expect(values.get("contacts")).toHaveLength(4);
    expect(JSON.stringify(values.get("contacts"))).not.toContain("place");
  });

  it.each([true, false])("端末から受けた応答で4日目に通知へ替える。詳細計画 %s", async ladder => {
    const { object, values } = scheduler(await env("LEARN"));
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    const sends = apns(200);
    const sequence = [481, 610, 750, 560, 565, 575];
    for (const [i, minutes] of sequence.entries()) {
      const at = start + i * DAY + (minutes - 480) * minute;
      vi.setSystemTime(at - minute);
      await object.setRules(rules({ morningMinutes: minutes, ladder: ladder ? {} : undefined, aiConsent: true,
        place: { label: i === 4 ? "work" : "away", observedAt: iso(at - minute) } }));
      await object.setTaskContact(true, Date.now());
      vi.setSystemTime(at);
      await object.alarm();
      const body = sends.mock.calls.at(-1)?.[1].body;
      if (typeof body !== "string") throw new Error("missing_push");
      expect(body).not.toMatch(/away|work|observedAt|place/u);
      if (i < 3) {
        const { callId } = response.parse(JSON.parse(body));
        const result = i === 0 ? "answered" : i === 1 ? "declined" : "missed";
        expect(await object.ringResponse(callId, result)).toBe(true);
        expect(await object.ringResponse(callId, result)).toBe(true);
      }
    }
    expect(sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type")))
      .toEqual(["voip", "voip", "voip", "alert", "voip", "alert"]);
    expect(sends.mock.calls[3]?.[1].body).toContain('"callKind":"morning"');
    expect((await object.status()).rings.every(row => !("place" in row))).toBe(true);
    expect(JSON.stringify(values.get("contacts")).match(/"place":"away"/gu)).toHaveLength(3);
    await object.revokeAIConsent();
    expect(JSON.stringify(values.get("contacts"))).not.toMatch(/away|work|place/u);
    expect(values.get("rules")).not.toHaveProperty("place");
  });

  it.each(["1時間超", "未来", "同意なし", "配信中に撤回", "通知", "配信失敗"])("%s は場所の履歴に残さない", async condition => {
    const { object, values } = scheduler(await env("EXCLUDE"));
    await object.setDevice(token, "production");
    await object.setDevice(token, "production", "push");
    const when = start + minute;
    const observed = condition === "1時間超" ? when - 60 * minute - 1 : condition === "未来" ? when + 1 : start;
    await object.setRules({ ...rules({ aiConsent: condition !== "同意なし", ladder: {},
      place: { label: "home", observedAt: iso(observed) } }), ringForCalls: condition !== "通知" });
    await object.setTaskContact(true, start);
    const sends = apns(condition === "配信失敗" ? 503 : 200);
    if (condition === "配信中に撤回") sends.mockImplementationOnce(async () => {
      await object.revokeAIConsent();
      return new Response(null, { status: 200 });
    });
    vi.setSystemTime(when);
    await object.alarm();
    expect(sends).toHaveBeenCalledOnce();
    expect(values.get("contacts")).toHaveLength(1);
    expect(JSON.stringify(values.get("contacts"))).not.toContain("place");
  });
});
