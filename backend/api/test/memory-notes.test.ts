import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { AI_CONSENT_VERSION } from "../src/ai-consent";
import { captureNotes } from "../src/memory-notes";
import { Db } from "../src/db";
import { env as workerEnv } from "./ring-support";
import { fakeNode } from "./fake-task-tree";
import { env, fakeDb, request, userId } from "./group-request";
import { answer, question, server } from "./question-api";

const at = "2026-12-21T02:00:00Z";
const bindings = { TYPESAFE_API_KEY: "fixture", OPENAI_API_KEY: "fixture", ANTHROPIC_API_KEY: "fixture", SARASHINA_API_KEY: "fixture" };
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function setup(life: string, consent: boolean) {
  let profile = {
    user_id: userId, display_name: "", life_context: life, bedtime_minutes: 1440, wake_minutes: 450,
    morning_call_minutes: null, evening_call_minutes: null, metric_sources: {}, onboarded_at: null,
    ai_consent_version: consent ? AI_CONSENT_VERSION : null, ai_consent_at: consent ? at : null,
  };
  const captures: unknown[] = [];
  const outbound: { url: string; data: string }[] = [];
  const receipts = new Set<string>();
  fakeDb().mockImplementation((url, init) => {
    if (url.origin !== env.SUPABASE_URL) {
      outbound.push({ url: url.hostname, data: z.string().parse(init.body) });
      return Response.json({});
    }
    if (url.pathname.endsWith("/fm_profiles")) {
      if (init.method === "PATCH") profile = { ...profile, ...z.record(z.string(), z.unknown()).parse(JSON.parse(z.string().parse(init.body))) };
      return Response.json([profile]);
    }
    if (url.pathname.endsWith("/fm_captures")) {
      const id = url.searchParams.get("capture_id")?.slice(3);
      return Response.json(id && receipts.has(id) ? [{ capture_id: id }] : []);
    }
    if (url.pathname.endsWith("/fm_save_ingestion")) {
      const data: unknown = JSON.parse(z.string().parse(init.body));
      receipts.add(z.object({ p_capture_id: z.uuid() }).parse(data).p_capture_id);
      captures.push(data);
      return Response.json(true);
    }
    return Response.json([]);
  });
  return { captures, outbound };
}

it("プロフィールの場所・時間・進め方は未同意でも本人の確認待ちになり、再読で重複せず外に送らない", async () => {
  const { captures, outbound } = setup("", false);
  const lifeContext = "図書館で集中しやすい。平日の9時から11時は重い作業が進む。先に図を作る。体調が悪い";
  expect((await request("PUT", "/v1/me", { lifeContext }, { bindings })).status).toBe(200);
  const read = await request("GET", "/v1/me", undefined, { bindings });
  expect(await read.json()).toMatchObject({ profile: { life_context: lifeContext } });
  expect(outbound).toEqual([]);
  expect(captures).toMatchObject([{ p_source: "manual", p_tasks: [], p_items: [
    { kind: "preference", structured: { contextKind: "place", context: { place: "other", name: "図書館", stance: "suits" } } },
    { kind: "preference", structured: { contextKind: "time", context: {
      startMinute: 540, endMinute: 660, weekdays: [2, 3, 4, 5, 6], load: "heavy",
    } } },
    { kind: "work_style", statement: "先に図を作る", confidence: 0, basis: "user_said" },
  ] }]);
});

it("以前に書いたプロフィールの初読では、同意があっても本文はどの AI にも送らない", async () => {
  const { captures, outbound } = setup("空想研究会の会員", true);
  expect((await request("GET", "/v1/me", undefined, { bindings })).status).toBe(200);
  expect(outbound.map(call => call.url)).toEqual(["api.typesafe.ai"]);
  expect(outbound[0]?.data).not.toContain("空想研究会");
  expect(captures).toMatchObject([{ p_items: [{ kind: "project", statement: "空想研究会の会員", confidence: 0 }] }]);
});

it("計画の順番の回答を推測として確認待ちにし、同じ回答の再送では増やさない", async () => {
  const { db, task, node } = server();
  const read = db.getMockImplementation();
  if (!read) throw new Error("missing_database");
  node.title = "構成を決める";
  fakeNode(task, "資料を集める", { minutes: 10, minutes_source: "observed" });
  const prompt = { id: crypto.randomUUID(), position: 0, question: "どこから始める？", options: ["構成から", "資料集めから"] };
  task.fm_task_questions.push(prompt);
  const captures: unknown[] = [];
  db.mockImplementation((url, init) => {
    if (url.pathname.endsWith("/fm_task_questions")) {
      expect(url.searchParams.get("id")).toBe(`in.(${prompt.id})`);
      return Response.json([{ ...prompt, answer: "資料集めから", closed_at: at }]);
    }
    if (url.pathname.endsWith("/fm_save_ingestion")) {
      captures.push(JSON.parse(z.string().parse(init.body)));
      return Response.json(true);
    }
    return read(url, init);
  });
  const q = await question();
  const selected = q.options.find(choice => choice.label.includes("資料"));
  if (!selected) throw new Error("missing_method");
  expect((await answer(q, selected.id)).status).toBe(200);
  expect((await answer(q, selected.id)).status).toBe(200);
  expect(captures).toMatchObject([{ p_source: "answer", p_items: [{
    statement: "資料集めから始める", basis: "inferred", kind: "work_style", observed_at: at,
    evidence: "どこから始める？ → 資料集めから",
  }] }]);
});

it("締切・枚数・体調・今回だけの回答から長期の記憶は作らない", async () => {
  const rows = [
    ["締切はいつ？", "来週"], ["何枚？", "10枚"], ["どこから始める？", "今回は資料から"], ["どこから始める？", "体調を先に確認"],
  ].map(([question, answer]) => ({ id: crypto.randomUUID(), question, answer, closed_at: at }));
  const db = fakeDb().mockImplementation(url => Response.json(url.pathname.endsWith("/fm_task_questions") ? rows : []));
  await captureNotes(new Db(env.SUPABASE_URL, "test"), { ...await workerEnv("ANSWER"), ...bindings },
    { source: "answer", ids: rows.map(row => row.id) });
  expect(db.mock.calls.map(([url]) => url.pathname.split("/").at(-1))).toEqual(["fm_captures", "fm_task_questions"]);
});
