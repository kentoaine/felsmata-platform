import { afterEach, assert, expect, it, vi } from "vitest";
import { z } from "zod";
import { AI_CONSENT_VERSION } from "../../../src/ai/ai-consent";
import type { StoredCall } from "../../../src/calls/brain/call-brain";
import { recoverOffers } from "../../../src/calls/brain/call-brain-recovery";
import { callItemRow } from "../../../src/models";
import { modelTool } from "./call-brain-sse";
import { brainEnv, character, human, readAnswer, requestBrain } from "./call-brain-worker";
import { fakeScheduler } from "../scheduling/fake-scheduler";
import { request } from "../../groups/group-request";
import { day, server } from "../../planning/question-api";
import { instant } from "../../planning/student-day";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each(["morning", "evening", "nudge"])("本人が今日は電話をやめてと言ったときだけ %s の終了時に着信を止める", async kind => {
  const { profile } = server();
  const { bindings } = await brainEnv();
  const scheduler = fakeScheduler();
  const quietFromCall = vi.fn(() => Promise.resolve());
  const quietDay = () => Promise.resolve("2026-12-07");
  const api = { ...bindings, CALL_SCHEDULER: { ...scheduler.CALL_SCHEDULER,
    get: () => ({ ...scheduler.CALL_SCHEDULER.get(), quietFromCall, quietDay }) } };
  profile.ai_consent_version = AI_CONSENT_VERSION;
  profile.ai_consent_at = day.now;
  const now = Date.parse(day.now);
  vi.spyOn(Date, "now").mockReturnValue(now);
  const started = await request("POST", "/v1/calls", { ...day, kind, supportsCallBrain: true }, { bindings: api });
  const { callId, callBrainToken } = z.object({ callId: z.uuid(), callBrainToken: z.string() }).parse(await started.json());
  const reply = "今日は電話しないで";
  const answer = await readAnswer(await requestBrain(bindings, [human(reply)], callBrainToken));
  expect(answer.text).toBe("分かった、今日はもう電話せんね。通知だけにするよ。");
  expect(answer.tools.map(t => t.function.name)).toEqual(["end_call"]);
  expect(quietFromCall).not.toHaveBeenCalled();
  const finish = () => request("POST", "/v1/calls/" + callId + "/finish",
    { callBrainToken, transcript: `本人: ${reply}\nキャラクター: ${answer.text}` }, { bindings: api });
  expect(await (await finish()).json()).toMatchObject({ quietPlanDate: "2026-12-07", transcript: "" });
  const resent = await finish();
  expect(resent.status).toBe(200);
  expect(await resent.json()).toMatchObject({ quietPlanDate: "2026-12-07", transcript: "" });
  expect(quietFromCall.mock.calls).toEqual([[callId, now]]);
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
    if (reply === "うーん") {
      expect(note.tools).toEqual([]);
      expect(note.text).toContain("この時間でいい？");
    } else {
      assert(args?.name === "note_item");
      expect(JSON.parse(args.arguments)).toMatchObject({ candidateId: candidate.id });
    }
  }
  expect(db.mock.calls.every(([url]) => url.hostname === "api.openai.com")).toBe(true);
  expect(effects).toEqual([]);
  expect(task.planned_at).toBeNull();
  const transcript = "キャラクター: " + offer.text + "\n本人: " + reply;
  const noted = [{ group: "plan", title: "置換された題名", candidateId: candidate.id, startAt: instant("19:00"), dueAt: instant("19:45") }];
  const sendFinish = (change: object = {}) => request("POST", "/v1/calls/" + callId + "/finish",
    { callBrainToken, transcript, noted, ...change }, { bindings: api });
  const finish = async (change: object = {}) => {
    const response = await sendFinish(change);
    expect(response.status).toBe(200);
    return z.object({ items: callItemRow.array(), transcript: z.literal("") }).parse(await response.json()).items;
  };
  const apply = (acceptedIds: string[]) => request("POST", "/v1/calls/" + callId + "/apply", { acceptedIds }, { bindings: api });
  return { task, candidate, calls, sendFinish, finish, apply, stored, session, noted, transcript, modelBodies, db, callBrainToken, profile };
}

it.each(["うん、いいよ", "うーん"])("通常通話で提案への返事「%s」が明確な承諾のときだけ確認に残す", async reply => {
  const { task, candidate, finish } = await scenario(reply);
  const items = await finish();
  if (reply === "うーん") expect(items).toEqual([]);
  else {
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ accepted: null, detail: { candidateId: candidate.id, ...candidate.effect } });
    expect(items[0]?.detail.needsConfirmation).toBeUndefined();
  }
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

it.each(["no", "withdrawn", "interrupted"])("確認が揃わない案を復元しない %s", async cause => {
  const { task, finish, transcript, calls } = await scenario(cause !== "no");
  const changes = cause === "withdrawn" ? { transcript: transcript + "\n本人: やっぱりなし" }
    : cause === "interrupted" ? { transcript: "キャラクター: 途中\n本人: はい" } : {};
  expect(await finish(changes)).toEqual([]);
  expect(task.planned_at).toBeNull();
  expect(calls).toEqual([]);
});

const dayMs = 24 * 60 * 60_000;

it("返事の期限を過ぎても24時間は検査済みの合意を保持し、終了の再送は重複しない", async () => {
  const { stored, session, finish, candidate, task, modelBodies } = await scenario();
  assert(session);
  const now = vi.spyOn(Date, "now").mockReturnValue(session.context.expiresAt);
  await stored.brain.alarm();
  expect(await stored.brain.begin([human("もう一つ")])).toBeUndefined();
  expect(stored.alarm()).toBe(session.context.startedAt + dayMs);
  expect(JSON.stringify(Object.fromEntries(stored.data))).not.toMatch(/"known"|"opening"|"summary"|"engine"|"capacity"/u);
  now.mockReturnValue(session.context.startedAt + dayMs - 1);
  const rows = await finish();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ accepted: null, detail: { candidateId: candidate.id, ...candidate.effect } });
  expect(await finish()).toEqual(rows);
  expect(stored.data.size).toBe(0);
  expect(stored.alarm()).toBeUndefined();
  expect(task.planned_at).toBeNull();
  expect(modelBodies).toHaveLength(1);
});

it("更新されたタスクは変更を知らせる印を付けて確認待ちのまま残す", async () => {
  const { task, finish, candidate } = await scenario();
  task.updated_at = instant("09:02");
  const items = await finish();
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ item_group: "plan", accepted: null,
    detail: { taskChanged: true, needsConfirmation: true, candidateId: candidate.id, ...candidate.effect } });
  expect(task.planned_at).toBeNull();
});

it("照合先に一時的に届かないときは終了せず503を返し、送り直せる", async () => {
  const { stored, finish, sendFinish, task } = await scenario();
  vi.spyOn(stored.brain, "review").mockRejectedValueOnce(new Error("unavailable"));
  expect((await sendFinish()).status).toBe(503);
  expect(stored.data.has("session")).toBe(true);
  expect(await finish()).toHaveLength(1);
  expect(task.planned_at).toBeNull();
});

it.each(["expired", "missing", "lost", "unmatched"])("照合できなくても聞こえた合意を確認に残し、端末が送った時刻は信用しない %s", async cause => {
  const { stored, session, noted, finish, task, calls } = await scenario();
  assert(session);
  if (cause === "expired") {
    vi.spyOn(Date, "now").mockReturnValue(session.context.startedAt + dayMs);
    await stored.brain.alarm();
    expect(stored.data.size).toBe(0);
  }
  if (cause === "lost") await stored.brain.finish(session.userId, session.callId);
  const change = cause === "missing" ? { callBrainToken: undefined }
    : cause === "unmatched" ? { noted: [{ ...noted[0], candidateId: crypto.randomUUID() }] } : {};
  const items = await finish(change);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ item_group: "plan", title: task.title, accepted: null,
    detail: { taskId: task.id, needsConfirmation: true, startAt: new Date(instant("09:00")).toISOString(), dueAt: null } });
  expect(items[0]?.detail.candidateId).toBeUndefined();
  expect(await finish(change)).toEqual(items);
  expect(task.planned_at).toBeNull();
  expect(calls).toEqual([]);
});

it.each(["missing", "expired", "unmatched"])("照合できないときは通常の読み取りから本人が話した開始だけを採る %s", async cause => {
  const { session, finish, task, noted, modelBodies } = await scenario();
  assert(session);
  if (cause === "expired") vi.spyOn(Date, "now").mockReturnValue(session.context.startedAt + dayMs);
  const items = await finish({
    transcript: "本人: 原稿は今日23時から始める",
    ...(cause === "missing" ? { callBrainToken: undefined } : {}),
    ...(cause === "unmatched" ? { noted: [{ ...noted[0], candidateId: crypto.randomUUID() }] } : {}),
  });
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ accepted: null, title: task.title, item_group: "plan",
    detail: { needsConfirmation: true, taskId: task.id, dueAt: null } });
  expect(Date.parse(String(items[0]?.detail.startAt))).toBe(Date.parse(instant("23:00")));
  expect(items[0]?.detail.candidateId).toBeUndefined();
  expect(modelBodies[1]).not.toContain("置換された題名");
  expect(task.planned_at).toBeNull();
});

it.each(["本人: はい", "キャラクター: 途中\n本人: はい", "本人: 原稿の相談をしたい"])(
  "照合できなくても、文字起こしに根拠のない時刻や端末の未検査の案を足さない %s", async transcript => {
    const { finish, task } = await scenario();
    expect(await finish({ callBrainToken: undefined, transcript })).toEqual([]);
    expect(task.planned_at).toBeNull();
  });

it.each(["いいえ", "はい\n本人: やっぱりなし", "うん、でも…"])("記録がなくても断りや撤回を優先する %s", async reply => {
  const { finish, transcript } = await scenario();
  expect(await finish({ callBrainToken: undefined, transcript: transcript.replace("本人: はい", "本人: " + reply) })).toEqual([]);
});

it("別人の印は本人の記録が消えた扱いにせず、照合も消去もしない", async () => {
  const { stored, finish, session } = await scenario();
  assert(session);
  stored.data.set("session", { ...session, userId: crypto.randomUUID() });
  expect(await finish()).toEqual([]);
  expect(stored.data.has("session")).toBe(true);
});

it("AIの同意を取り消したあとでも、終了時に端末から届いた提案と肯定だけで確認待ちにできる", async () => {
  const { profile, finish, transcript, modelBodies, task } = await scenario();
  profile.ai_consent_version = null;
  profile.ai_consent_at = null;
  const items = await finish({ callBrainToken: undefined, transcript: "本人: 案を聞きたい\n" + transcript });
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ accepted: null, detail: { taskId: task.id, needsConfirmation: true,
    startAt: new Date(instant("09:00")).toISOString(), dueAt: null } });
  expect(task.planned_at).toBeNull();
  expect(modelBodies).toHaveLength(1);
});

it("照合できた案と未照合のIDが混在しても、同じタスクの検査済みの案を一度だけ残す", async () => {
  const { finish, noted, candidate, transcript } = await scenario();
  const items = await finish({
    transcript: "本人: 原稿は今日23時から始める\n" + transcript,
    noted: [...noted, { ...noted[0], candidateId: crypto.randomUUID() }],
  });
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ accepted: null, detail: { candidateId: candidate.id, ...candidate.effect, dueAt: null } });
  expect(items[0]?.detail.needsConfirmation).toBeUndefined();
});

it.each(["2026年12月8日12時", "明日の12時"])("照合先を失っても読み上げと直後の肯定から締切案を確認へ戻す %s", async spoken => {
  const { finish, task } = await scenario();
  const items = await finish({ callBrainToken: undefined,
    transcript: "キャラクター: 「下書き」の締切を1日延ばして" + spoken + "にできれば、収まる見込みやよ。この案でいい？\n本人: いいよ" });
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ item_group: "plan", accepted: null, detail: { taskId: task.id, needsConfirmation: true,
    startAt: null, dueAt: "2026-12-08T03:00:00.000Z" } });
  expect(task.due_at).toBe(instant("09:55"));
});

it("就寝前の起きてからの案も日を取り違えず照合なしの確認待ちにできる", () => {
  const { task } = server();
  const transcript = "キャラクター: 起きてからの8時30分から「下書き」を20分。この案でいい？\n本人: お願い";
  const start = Date.parse("2026-12-08T00:30:00+09:00");
  expect(recoverOffers(transcript, [task], start, "Asia/Tokyo")).toEqual([{ taskId: task.id, startAt: "2026-12-07T23:30:00.000Z" }]);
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

it("端末に合意が届かず noted が空でも、検査した案だけを確認に一度出す", async () => {
  const { finish, task, candidate, calls } = await scenario();
  const items = await finish({ noted: [] });
  expect(items).toMatchObject([{ title: task.title, accepted: null, item_group: "plan",
    detail: { candidateId: candidate.id, ...candidate.effect } }]);
  expect(await finish({ noted: [] })).toEqual(items);
  expect(task.planned_at).toBeNull();
  expect(calls).toEqual([]);
});

it.each(["断り", "取り消し", "途中まで", "聞き返し"])("noted が空で返事が「%s」なら新たな合意を作らない", async issue => {
  const { finish, transcript, task } = await scenario(issue === "聞き返し" ? "うーん" : issue !== "断り");
  const heard = issue === "取り消し" ? transcript + "\n本人: さっきのは無しで" : issue === "途中まで" ? "本人: はい" : transcript;
  expect(await finish({ noted: [], transcript: heard })).toEqual([]);
  expect(task.planned_at).toBeNull();
});
