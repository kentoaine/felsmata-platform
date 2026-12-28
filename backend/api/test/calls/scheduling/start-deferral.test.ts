import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeDb, request, userId } from "../../groups/group-request";
import { apns, DAY, env, rules, scheduler, start, token } from "./ring-support";

const at = (minutes: number) => start + minutes * 60_000;
const iso = (minutes: number) => new Date(at(minutes)).toISOString();
const actionId = crypto.randomUUID();
const block = { actionId, taskId: crypto.randomUUID(), start: at(20), agreed: true };
const plan = { date: "2026-12-08", blocks: [block], outlooks: [] };
const path = "/v1/calls/not-started";
const pushTypes = (sends: ReturnType<typeof apns>) =>
  sends.mock.calls.map(([, init]) => new Headers(init.headers).get("apns-push-type"));

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: start }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup(ringForCalls = true, detailed = true) {
  const { object, values } = scheduler(await env("REST"));
  await object.setDevice(token, "production");
  await object.setDevice(token, "production", "push");
  const source = detailed ? { ladder: { plan } } : { agreedPlan: plan };
  const settings = { ...rules({ morningMinutes: null }), ringForCalls, ...source };
  await object.setRules(settings);
  await object.setAgreed([block.start]);
  const bindings = { CALL_SCHEDULER: { idFromName: () => userId, get: () => object } };
  fakeDb();
  const post = (fields: object = {}) => request("POST", path, { actionId: actionId.toUpperCase(), ...fields }, { bindings });
  const cancel = (id = actionId) => request("DELETE", path + "/" + id, undefined, { bindings });
  const wake = async (minutes: number) => {
    vi.setSystemTime(at(minutes));
    await object.alarm();
  };
  return { object, values, settings, post, cancel, wake };
}

it.each([[true, true], [true, false], [false, true], [false, false]])(
  "電話 %s、詳細計画 %s で、休憩中の開始を再同期しても休憩の終わりに一度だけ届ける", async (ring, detailed) => {
    const { object, settings, post, wake } = await setup(ring, detailed);
    vi.setSystemTime(block.start);
    for (const until of ["2026-12-08T08:45:00+09:00", iso(45)]) {
      const response = await post({ until });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ next: "keep" });
    }
    const sends = apns(200);
    await wake(35);
    await object.setRules(settings);
    await object.setAgreed([block.start]);
    expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(45) }]);
    await wake(44);
    expect(sends).not.toHaveBeenCalled();
    await wake(45);
    await object.setRules(settings);
    await wake(45);
    expect(pushTypes(sends)).toEqual([ring ? "voip" : "alert"]);
    expect(await object.scheduled()).toEqual([]);
  });

it.each([undefined, iso(45)])("見送り（期限 %s）を取り消すと元の時刻に電話する", async until => {
  const { object, settings, post, cancel, wake } = await setup();
  expect((await cancel()).status).toBe(404);
  expect((await post({ until, reason: "interrupted" })).status).toBe(200);
  expect((await cancel(crypto.randomUUID())).status).toBe(404);
  const result = await cancel(actionId.toUpperCase());
  expect(result.status).toBe(204);
  expect(await result.text()).toBe("");
  expect((await cancel()).status).toBe(404);
  await object.setRules(settings);
  expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(35) }]);
  const sends = apns(200);
  await wake(35);
  await wake(45);
  expect(pushTypes(sends)).toEqual(["voip"]);
});

it("「今日はここまで」で休憩後も止め、翌計画日から前日の記録を取り消せない", async () => {
  const { object, settings, post, cancel, wake } = await setup();
  expect((await post({ until: iso(45) })).status).toBe(200);
  expect((await post()).status).toBe(200);
  await object.setRules(settings);
  expect(await object.scheduled()).toEqual([]);
  const sends = apns(200);
  await wake(35);
  await wake(45);
  expect(sends).not.toHaveBeenCalled();
  vi.setSystemTime(start + DAY);
  fakeDb();
  expect((await cancel()).status).toBe(404);
});

it("オフセットのない期限と不正な行動IDを拒み、知らない行動は見送らない", async () => {
  const { object, post, cancel } = await setup();
  for (const until of ["2026-12-08T08:45:00", at(45), null]) expect((await post({ until })).status).toBe(400);
  expect((await post({ actionId: crypto.randomUUID(), until: iso(45) })).status).toBe(404);
  expect((await cancel("invalid")).status).toBe(400);
  expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(35) }]);
});

it.each(["相談", "集中", "合意の取り消し"])("休憩中に%sしたら、見送りを取り消しても声をかけない", async response => {
  const { object, post, cancel, wake } = await setup();
  expect((await post({ until: iso(45) })).status).toBe(200);
  vi.setSystemTime(block.start);
  if (response === "相談") await object.answered("nudge", { actionId });
  if (response === "集中") await object.focusStarted(block.start, actionId, 25);
  if (response === "合意の取り消し") await object.setAgreed([]);
  expect((await cancel()).status).toBe(204);
  expect(await object.scheduled()).toEqual([]);
  const sends = apns(200);
  await wake(35);
  await wake(45);
  expect(sends).not.toHaveBeenCalled();
});

it("別の行動の集中で待っていた声かけは、集中後の休憩が終わるまで待つ", async () => {
  const { object, post, wake } = await setup();
  const other = crypto.randomUUID();
  vi.setSystemTime(at(10));
  await object.focusStarted(at(10), other, 30);
  expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(55) }]);
  vi.setSystemTime(at(40));
  expect((await post({ until: iso(65) })).status).toBe(200);
  await object.focusEnded(at(10), other, at(40));
  const sends = apns(200);
  await wake(55);
  expect(sends).not.toHaveBeenCalled();
  await wake(65);
  expect(sends).toHaveBeenCalledOnce();
});

it("休憩で元の声かけを早めず、延長しても新たに合意した開始は待たせない", async () => {
  const { object, settings, post, wake } = await setup();
  expect((await post({ until: iso(33) })).status).toBe(200);
  expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(35) }]);
  expect((await post({ until: iso(55) })).status).toBe(200);
  expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(55) }]);
  await object.setRules({ ...settings, ladder: { plan: { ...plan, blocks: [{ ...block, start: at(30) }] } } });
  await object.setAgreed([at(30)]);
  expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(45) }]);
  const sends = apns(200);
  await wake(45);
  await wake(55);
  expect(sends).toHaveBeenCalledOnce();
});

it.each([true, false])("電話 %s、静かな日の休憩明けは従来どおり電話を止める", async ring => {
  const { object, post, wake } = await setup(ring);
  expect((await post({ until: iso(45) })).status).toBe(200);
  await object.quietFromCall(crypto.randomUUID(), start);
  const sends = apns(200);
  await wake(45);
  expect(pushTypes(sends)).toEqual(ring ? ["alert"] : []);
});

it.each([960, 1200])("休憩が開始日の就寝時刻か翌計画日まで続いたら送らない。%i分後", async until => {
  const { post, wake } = await setup();
  expect((await post({ until: iso(until) })).status).toBe(200);
  const sends = apns(200);
  await wake(35);
  await wake(until);
  expect(sends).not.toHaveBeenCalled();
});

it("休憩明けも配信の保留中は待ち、解除後に通知を一度だけ送る", async () => {
  const { object, values, settings, post, wake } = await setup();
  expect((await post({ until: iso(45) })).status).toBe(200);
  values.set("apnsUntil", at(60));
  const sends = apns(200);
  await wake(45);
  await object.setRules(settings);
  expect(sends).not.toHaveBeenCalled();
  expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(60) }]);
  await wake(60);
  await wake(60);
  expect(pushTypes(sends)).toEqual(["alert"]);
});

it.each([["normal", 1, 45], ["gentle", 1, 70], ["normal", 3, 185]] as const)(
  "休憩明けにも電話の間隔と上限を守る。%s で先に %i 回応答し、%i 分後は通知", async (intensity, count, until) => {
    const { object, settings, post, wake } = await setup();
    const prior = Array.from({ length: count }, (_, i) => ({
      ...block, actionId: crypto.randomUUID(), taskId: crypto.randomUUID(), start: at(i * 60),
    }));
    const blocks = [...prior, { ...block, start: at(until - 22) }];
    await object.setRules({ ...settings, ladder: { intensity, plan: { ...plan, blocks } } });
    await object.setAgreed(blocks.map(row => row.start));
    expect((await post({ until: iso(until) })).status).toBe(200);
    const sends = apns(200);
    for (let i = 0; i < count; i++) {
      await wake(i * 60 + (intensity === "gentle" ? 20 : 15));
      await object.answered("nudge");
    }
    await wake(until);
    expect(pushTypes(sends)).toEqual([...prior.map(() => "voip"), "alert"]);
    expect(sends.mock.calls.at(-1)?.[1].body).toContain(actionId);
  });

it("見送り後に計画から消えても取り消せて、計画に戻ると元の時刻に出る", async () => {
  const { object, settings, post, cancel } = await setup();
  expect((await post()).status).toBe(200);
  await object.setRules({ ...settings, ladder: { plan: { ...plan, blocks: [] } } });
  expect((await cancel()).status).toBe(204);
  expect(await object.scheduled()).toEqual([]);
  await object.setRules(settings);
  expect(await object.scheduled()).toEqual([{ kind: "nudge", at: iso(35) }]);
});
