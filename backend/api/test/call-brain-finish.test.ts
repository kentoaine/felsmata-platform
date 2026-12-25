import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { AI_CONSENT_VERSION } from "../src/ai-consent";
import type { StoredCall } from "../src/call-brain";
import { callItemRow } from "../src/models";
import { modelTool } from "./call-brain-sse";
import { brainEnv, character, human, readAnswer, requestBrain } from "./call-brain-worker";
import { fakeScheduler } from "./fake-scheduler";
import { request } from "./group-request";
import { day, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(["morning", "evening", "nudge"])("本人が今日は電話をやめてと言ったときだけ %s の終了時に着信を止める", async kind => {
  const { profile } = server();
  const { bindings } = await brainEnv();
  const scheduler = fakeScheduler();
  const quietFromCall = vi.fn(() => Promise.resolve());
  const api = { ...bindings, CALL_SCHEDULER: { ...scheduler.CALL_SCHEDULER,
    get: () => ({ ...scheduler.CALL_SCHEDULER.get(), quietFromCall }) } };
  profile.ai_consent_version = AI_CONSENT_VERSION;
  profile.ai_consent_at = day.now;
  const now = Date.parse(day.now);
  vi.spyOn(Date, "now").mockReturnValue(now);
  const started = await request("POST", "/v1/calls", { ...day, kind, supportsCallBrain: true }, { bindings: api });
  const { callId, callBrainToken } = z.object({ callId: z.uuid(), callBrainToken: z.string() }).parse(await started.json());
  const reply = "今日は電話しないで";
  const answer = await readAnswer(await requestBrain(bindings, [human(reply)], callBrainToken));
  expect(answer.text).toBe("分かった。今日はもう電話せんね。");
  expect(answer.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(quietFromCall).not.toHaveBeenCalled();
  const finish = () => request("POST", "/v1/calls/" + callId + "/finish",
    { callBrainToken, transcript: `本人: ${reply}\nキャラクター: ${answer.text}` }, { bindings: api });
  expect((await finish()).status).toBe(200);
  expect((await finish()).status).toBe(200);
  expect(quietFromCall).toHaveBeenCalledExactlyOnceWith(now);
});

const application = z.object({
  p_item_ids: z.uuid().array(),
  p_plans: z.object({ item_id: z.uuid(), task_id: z.uuid(), planned_at: z.string().nullable(), due_at: z.string().nullable() }).array(),
});

async function scenario(approve: boolean | string = true) {
  const { profile, db, task, reviews, effects } = server();
  const { bindings, objects } = await brainEnv();
  const api = { ...bindings, OPENAI_MODEL: "model", ...fakeScheduler().bindings };
  task.due_at = instant("09:55");
  task.planned_at = null;
  profile.ai_consent_version = AI_CONSENT_VERSION;
  profile.ai_consent_at = day.now;
  const started = await request("POST", "/v1/calls", { ...day, kind: "manual", supportsCallBrain: true }, { bindings: api });
  expect(started.status).toBe(201);
  const { callId, callBrainToken } = z.object({ callId: z.uuid(), callBrainToken: z.string() }).parse(await started.json());
  const stored = objects.get(callBrainToken);
  const session = stored?.data.get("session") as StoredCall | undefined;
  const candidate = session?.context.plan?.candidates[0];
  assert(stored && candidate?.effect);
  const fallback = db.getMockImplementation();
  assert(fallback);
  const calls: z.infer<typeof application>[] = [];
  const modelBodies: string[] = [];
  db.mockClear();
  db.mockImplementation((url, init) => {
    if (url.hostname === "api.openai.com") {
      const body = z.string().parse(init.body);
      modelBodies.push(body);
      if (z.object({ stream: z.boolean().optional() }).parse(JSON.parse(body)).stream) {
        return modelTool("propose", { candidateId: candidate.id });
      }
      const items = [{
        group: "plan", taskId: task.id, title: task.title, startAt: instant("23:00"), dueAt: instant("23:30"), actionCount: null,
        kind: null, quantity: null, weight: null, callRule: null, placementRule: null, restMinutes: null, oneOff: null, reasonLine: null,
        category: null, goal: null, notedIndex: null, lasting: false, memory: null,
      }];
      return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: "未検査の案", items }) } }] });
    }
    if (url.pathname.endsWith("/rpc/fm_apply_call_review")) {
      const change = application.parse(JSON.parse(z.string().parse(init.body)));
      calls.push(change);
      for (const row of reviews) row.accepted = change.p_item_ids.includes(row.id);
      for (const plan of change.p_plans) if (plan.task_id === task.id && change.p_item_ids.includes(plan.item_id)) {
        if (plan.planned_at) task.planned_at = plan.planned_at;
        if (plan.due_at) task.due_at = plan.due_at;
      }
      return Response.json(change.p_item_ids.length);
    }
    return fallback(url, init);
  });
  const first = human("案を知りたい");
  const offer = await readAnswer(await requestBrain(bindings, [first], callBrainToken));
  const reply = typeof approve === "string" ? approve : approve ? "はい" : "いいえ";
  if (approve) {
    const note = await readAnswer(await requestBrain(bindings, [first, character(offer.text), human(reply)], callBrainToken));
    const args = note.tools[0]?.function;
    assert(args?.name === "note_item");
    expect(JSON.parse(args.arguments)).toMatchObject({ candidateId: candidate.id });
  }
  expect(db.mock.calls.every(([url]) => url.hostname === "api.openai.com")).toBe(true);
  expect(effects).toEqual([]);
  expect(task.planned_at).toBeNull();
  const transcript = "キャラクター: " + offer.text + "\n本人: " + reply;
  const noted = [{ group: "plan", title: "置換された題名", candidateId: candidate.id, startAt: instant("19:00"), dueAt: instant("19:45") }];
  const finish = async (change: object = {}) => {
    const response = await request("POST", "/v1/calls/" + callId + "/finish",
      { callBrainToken, transcript, noted, ...change }, { bindings: api });
    expect(response.status).toBe(200);
    return z.object({ items: callItemRow.array(), transcript: z.literal("") }).parse(await response.json()).items;
  };
  const apply = (acceptedIds: string[]) => request("POST", "/v1/calls/" + callId + "/apply", { acceptedIds }, { bindings: api });
  return { task, candidate, calls, finish, apply, stored, noted, transcript, modelBodies, db, callBrainToken };
}

it.each(["うん、いいよ", "うーん"])("通常通話でも提案への返事「%s」を反映前の確認に残す", async reply => {
  const { task, candidate, finish } = await scenario(reply);
  const items = await finish();
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ accepted: null, detail: { candidateId: candidate.id, ...candidate.effect } });
  expect(items[0]?.detail.needsConfirmation).toBe(reply === "うーん" ? true : undefined);
  expect(task.planned_at).toBeNull();
});

it("通話中・終了時には計画を変えず、合意した候補を確認画面で選ぶと検査した値だけが反映される", async () => {
  const { task, candidate, finish, apply, calls, stored, db, callBrainToken } = await scenario();
  const items = await finish();
  const row = items[0];
  assert(row);
  expect(items).toHaveLength(1);
  expect(row).toMatchObject({ item_group: "plan", title: task.title, accepted: null,
    detail: { taskId: task.id, candidateId: candidate.id, startAt: new Date(instant("09:00")).toISOString(), dueAt: null } });
  expect(task.planned_at).toBeNull();
  expect(calls).toEqual([]);
  expect(stored.data.size).toBe(0);
  expect(stored.alarm()).toBeUndefined();
  expect(await finish()).toEqual(items);
  expect((await apply([row.id])).status).toBe(200);
  expect(task.planned_at).toBe(new Date(instant("09:00")).toISOString());
  expect(task.due_at).toBe(instant("09:55"));
  expect(calls[0]?.p_plans).toHaveLength(1);
  expect(db.mock.calls.some(([, init]) => typeof init.body === "string" && init.body.includes(callBrainToken))).toBe(false);
});

it("確認画面で見送ると、通話で合意した場合でも計画は変わらない", async () => {
  const { task, finish, apply, calls } = await scenario();
  expect(await finish()).toHaveLength(1);
  expect((await apply([])).status).toBe(200);
  expect(calls[0]?.p_plans).toEqual([]);
  expect(task.planned_at).toBeNull();
});

it.each(["no", "stale", "forged", "missing", "withdrawn", "interrupted"])("確認が揃わない案を復元しない %s", async cause => {
  const { task, finish, noted, transcript, calls } = await scenario(cause !== "no");
  if (cause === "stale") task.updated_at = instant("09:02");
  const changes = cause === "forged" ? { noted: [{ ...noted[0], candidateId: crypto.randomUUID() }] }
    : cause === "missing" ? { callBrainToken: undefined }
      : cause === "withdrawn" ? { transcript: transcript + "\n本人: やっぱりなし" }
        : cause === "interrupted" ? { transcript: "キャラクター: 途中\n本人: はい" } : {};
  expect(await finish(changes)).toEqual([]);
  expect(task.planned_at).toBeNull();
  expect(calls).toEqual([]);
});

it("会話の整理が別の開始・締切を出しても、端末の候補を本文から作り直さない", async () => {
  const { task, finish, transcript, candidate, modelBodies } = await scenario();
  const items = await finish({ transcript: "本人: 案を知りたい\n" + transcript });
  expect(modelBodies).toHaveLength(2);
  expect(modelBodies[1]).not.toContain(candidate.id);
  expect(modelBodies[1]).not.toContain("置換された題名");
  expect(items).toHaveLength(1);
  expect(items[0]?.detail).toMatchObject({ candidateId: candidate.id, ...candidate.effect, dueAt: null });
  expect(task.planned_at).toBeNull();
});
