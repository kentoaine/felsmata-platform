import { assert, expect, it } from "vitest";
import { confirmedProposals, explicitYes, heardHistory, type GeneratedTurn } from "../../../src/calls/brain/call-brain-history";
import { prepareCall, preparedContext } from "../../../src/calls/brain/call-brain-session";
import { knownForCall } from "../../../src/calls/call-memories";
import type { MemoryRow } from "../../../src/models";
import { exampleCallDay, exampleSession } from "./call-brain-fixture";
import { instant } from "../../planning/student-day";
import { consented } from "../../tasks/task-tree-api";

const metrics = { cachedTokens: 0, tools: [], checkMs: 0, replaced: 0, codes: [] };
const speech = (content: string) => ({ role: "assistant" as const, content });
const reply = (content: string) => ({ role: "user" as const, content });

it("直近の進捗だけを同意と通話の範囲に合わせて伝え、予定の題名は除く", async () => {
  const { context, projection, task } = await exampleCallDay();
  Object.assign(context.profile, consented);
  context.progressAnswer = { title: "図表", taskId: task.id, answer: "done", at: instant("08:45") };
  const prepare = () => preparedContext(prepareCall(context, { custom: true, source: projection }).prepared);
  expect(prepare()).toContain("図表は12/7にできたと確認済み");
  expect(prepareCall(context, { custom: true, source: projection, short: "before_event" }).prepared.known).toEqual([]);
  context.progressAnswer.title = "非公開の用件";
  expect(prepare()).not.toContain("確認済み");
  context.progressAnswer.title = "図表";
  context.profile.ai_consent_at = null;
  expect(prepare()).not.toContain("確認済み");
});

it("通話に必要なものだけを保持し、予定名・個人名・未承認・健康の情報を上流の文脈から外す", async () => {
  const { context, projection, task } = await exampleCallDay();
  const safe = "図から書き始める";
  const personal = "非公開の表示名";
  const memory = (body: string, extra: Partial<Pick<MemoryRow, "kind" | "confirmed_at" | "superseded_by">> = {}): MemoryRow => ({
    id: crypto.randomUUID(), created_at: instant("08:00"), confirmed_at: instant("08:30"),
    expires_at: null, kind: "long", body, ...extra,
  });
  context.profile = { ...context.profile, display_name: personal };
  context.known = knownForCall({ memories: [memory(safe), memory(personal), memory("非公開の用件"), memory("仮の話", { confirmed_at: null }),
    memory("以前の話", { superseded_by: crypto.randomUUID() }), memory("健康の話"), memory("短い話", { kind: "short" })] });
  context.localMemories = ["端末だけの記録"];
  const day = projection.engine.days[0];
  const action = projection.engine.tasks[0]?.actions[0];
  assert(day && action);
  day.capacity.carry = { shortHours: 3.95, priorDebtHours: 5.82 };
  action.title = personal;
  const { prepared: call } = prepareCall(context, { custom: true, source: projection });
  expect(call.known).toEqual([safe]);
  expect(JSON.stringify(call)).not.toMatch(/非公開の|端末だけ|shortHours|priorDebtHours|"debt":/u);
  const payload = preparedContext(call);
  expect(payload).not.toContain(task.id);
  expect(payload).not.toMatch(/basis|fatigue|cognitive|physical|uncertainty/u);
  expect(payload).toContain(safe);
  expect(payload).toContain("今日が始める日");
  expect(prepareCall(context, { custom: true, source: projection, short: "before_event" }).prepared.known).toEqual([]);
});

it("履歴のない提案、途中で途切れた提案、別の発言に続く返事を同意にしない", async () => {
  const call = await exampleSession();
  const candidate = call.plan?.candidates[0];
  assert(candidate);
  const text = candidate.speech + "この案でいい？";
  const turn: GeneratedTurn = { text, proposal: candidate, metrics };
  const yes = reply("はい。");
  for (const lines of [[yes], [speech(text.slice(0, -4)), yes], [speech(text), speech("別の発言"), yes],
    [speech(text), reply("はい、でも後で")], [speech(text), reply("いいえ"), yes]]) {
    expect(heardHistory(call, [turn], lines).approved).toBeUndefined();
  }
  const full = heardHistory(call, [turn], [speech(call.opening), speech(text), yes]);
  expect(full.opened).toBe(true);
  expect(full.approved).toEqual(candidate);
  expect(full.delivered).toEqual([turn]);
  const direction = { ...turn, text: candidate.speech + "この方向はどう？" };
  expect(heardHistory(call, [direction], [speech(direction.text), reply("うん")]).approved).toBeUndefined();
  const reset = heardHistory(call, [turn], [speech("別の発言"), yes]);
  expect(reset.delivered).toEqual([]);
  expect(reset.lines).toEqual([yes]);
  expect(reset.unknown).toBe(true);
});

it("提案と同意を照合し、端末の記録が空でもサーバーの合意を通話後の確認候補にする", async () => {
  const call = await exampleSession();
  const candidate = call.plan?.candidates[0];
  assert(candidate);
  const text = candidate.speech + "この案でいい？";
  const turn: GeneratedTurn = { text, proposal: candidate, metrics };
  const records = [turn, { text: "確認に残すね。", confirmed: candidate.id, metrics }];
  const transcript = "キャラクター: " + text + "\n本人: それでお願いします。";
  expect(confirmedProposals([turn], [candidate.id], transcript)).toEqual([]);
  expect(confirmedProposals(records, [], transcript)).toEqual([candidate]);
  expect(confirmedProposals(records, [crypto.randomUUID()], transcript)).toEqual([]);
  expect(confirmedProposals([turn], [], transcript)).toEqual([]);
  expect(confirmedProposals(records, [candidate.id], "本人: はい")).toEqual([]);
  for (const refusal of ["やっぱりなし", "やっぱり、やめます", "その案は保留", "さっきのはやめて", "いいえ"]) {
    expect(confirmedProposals(records, [candidate.id], transcript + "\n本人: " + refusal)).toEqual([]);
  }
  expect(confirmedProposals(records, [candidate.id], transcript)).toEqual([candidate]);
  for (const line of ["はい？", "うん、違う", "そうかも", "それはやめる", "お願いしません", "ええ", "それで"]) {
    expect(explicitYes(line)).toBe(false);
  }
  for (const line of ["はい", "はい、お願いします", "うん、その案でお願い", "それでいいです。"]) {
    expect(explicitYes(line)).toBe(true);
  }
});

it("同じタスクを調整し直したら、生成順にかかわらず後から話して確認した案を返す", async () => {
  const call = await exampleSession();
  const first = call.plan?.candidates[0];
  assert(first?.effect);
  const last = { ...first, id: crypto.randomUUID(), effect: { taskId: first.effect.taskId, startAt: instant("09:15") } };
  const records = [{ text: "後の案。この案でいい？", proposal: last, metrics }, { text: "前の案。この案でいい？", proposal: first, metrics },
    { text: "確認。", confirmed: first.id, metrics }, { text: "確認。", confirmed: last.id, metrics }];
  const transcript = "キャラクター: 前の案。この案でいい？\n本人: はい\nキャラクター: 後の案。この案でいい？\n本人: はい";
  expect(confirmedProposals(records, [first.id, last.id], transcript)).toEqual([last]);
});
