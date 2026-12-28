import { localIso, localMinuteOfDay, tryChange, verifyDecision, type Placed } from "@felsmata/rhythm";
import { afterAll, assert, beforeAll, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { contextFor } from "../../src/memory/memory-search";
import { callItemRow } from "../../src/models";
import { modelText, modelTool } from "../calls/brain/call-brain-sse";
import { token } from "../calls/scheduling/ring-support";
import { action, simple } from "../tasks/task-tree-api";
import { at, day, due, friday, material, monday, report, thursday, titles, tuesday, uncheckedPlan, wednesday, week } from "./week-scenario-fixture";

vi.hoisted(() => {
  const jwtIssuedAfterScenario = new Date("2026-12-19T00:00:00+09:00");
  vi.useFakeTimers({ toFake: ["Date"], now: jwtIssuedAfterScenario });
  let sequence = 0;
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`);
});

const { outline, read, draft, extra, proof, figures, submit } = titles;
const method = "資料を比べる前に見出しを並べる";
const rejected = "提出物は動画にまとめる";
const contact = "sample@example.invalid";
const measurement = "昨夜の睡眠時間は4時間";
const otherUser = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const events = [{ start: at(thursday, "09:00"), end: at(thursday, "20:30"), title: "学内の展示会当番" }];
const privateSignals = /"(?:lastNight|debt|regularity|hrv|restingHeartRate|sleepScore|recoveryScore|score|shortHours|priorDebtHours)"\s*:/u;
const item = z.object({ id: z.uuid(), statement: z.string(), status: z.string(), source: z.string() });
function expectOffer(text: string, date: "今日" | "明日", block: Placed) {
  const minute = localMinuteOfDay(block.start, "Asia/Tokyo");
  const numbers = [Math.floor(minute / 60), ...(minute % 60 ? [minute % 60] : []), (block.end - block.start) / 60_000];
  expect(text.match(/\d+/gu)?.map(Number)).toEqual(numbers);
  for (const part of [date, block.title, "間に合う", "この案でいい？"]) expect(text).toContain(part);
}

describe.sequential("金曜17時締切のレポートを相談して進める一週間（Asia/Tokyo）", () => {
  let api: Awaited<ReturnType<typeof week>>;
  let taskId: string;
  let mondayMinutes: number;
  beforeAll(async () => {
    vi.setSystemTime(at(monday, "08:00"));
    api = await week();
  });
  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  test("月曜朝、外部AIと貼り付けの候補は確認待ちにだけ並び、計画・通話・検索には出ない", async () => {
    const origin = { kind: "document", label: "ゼミの課題", excerpt: "学内資料の抜粋" };
    const proposed = await api.mcp("propose_tasks", { candidates: [
      { title: "レポート", due_at: due, origin }, { title: contact, origin }, { title: measurement, origin },
      { title: "別人の課題", user_id: otherUser, origin },
    ] });
    expect(proposed.map(p => p.status)).toEqual(["created", "invalid", "invalid", "invalid"]);
    assert(proposed[0]?.id);
    taskId = proposed[0].id;
    expect(await api.task(taskId)).toMatchObject({ id: taskId, title: "レポート", due_at: due, source: "mcp", status: "inbox" });
    expect(await api.mcp("share_context", { items: [
      { kind: "work_style", statement: method, basis: "user_said" },
      { kind: "project", statement: rejected, basis: "inferred" },
    ] })).toEqual([{ status: "created" }, { status: "created" }]);
    const paste = { source: "paste", now: at(monday, "08:00") };
    for (const text of [contact, measurement]) {
      const blocked = await api.send("POST", "/ingestions", { ...paste, text }, 422);
      expect(await blocked.json()).toEqual({ error: "personal_data" });
    }
    const pasted = await api.send("POST", "/ingestions", { ...paste, text: "商店街の調査をゼミで扱う。" });
    expect(await pasted.json()).toMatchObject({ tasks: [], context: [{ source: "paste", statement: material, status: "pending" }] });
    const view = z.object({ pending: item.array(), accepted: item.array() }).parse(await (await api.send("GET", "/context")).json());
    expect(view.pending.map(i => i.statement).sort()).toEqual([method, material, rejected].sort());
    expect(view.accepted).toEqual([]);
    const plan = await api.plan(day(monday, { now: paste.now }));
    expect(plan.decision).toMatchObject({ blocks: [], outlooks: [] });
    const call = await api.startCall(day(monday, { now: paste.now }), { kind: "manual" });
    const chat = api.conversation(call.callBrainToken, call.variables.opening_line);
    await chat.say("作業の相談がしたい", () => modelText("何から話そうか？"));
    expect(api.prompts.at(-1)).toMatchObject({ tasks: [], もう知っていること: [] });
    expect(await contextFor(api.reader, { purpose: "agent" })).toEqual([]);
    const visible = JSON.stringify([plan, call.variables, api.sent]);
    for (const text of [taskId, "レポート", method, material, rejected, contact, measurement]) expect(visible).not.toContain(text);
    expect(api.sent.some(r => r.host === "api.sarashina.ai")).toBe(false);
    api.models.set("call_outcome", { summary: "", items: [] });
    await api.send("POST", "/calls/" + call.callId + "/finish", { callBrainToken: call.callBrainToken, transcript: chat.transcript() });
    await api.send("POST", "/context/" + otherUser + "/reply", { accept: true }, 404);
    for (const { id, statement } of view.pending) {
      const accept = statement !== rejected;
      const reply = await api.send("POST", "/context/" + id + "/reply", { accept });
      expect(await reply.json()).toMatchObject({ id, status: accept ? "accepted" : "rejected" });
    }
    const memories = await contextFor(api.reader, { purpose: "agent" });
    expect(memories.map(m => [m.source, m.context_kind, m.body]).sort()).toEqual([["mcp", "way", method], ["paste", "fact", material]]);
    const indexed = api.sent.filter(r => r.host === "api.sarashina.ai").map(r => z.object({ input: z.string() }).parse(JSON.parse(r.body)).input);
    expect(indexed.sort()).toEqual([method, material].sort());
    expect(JSON.stringify(await (await api.send("GET", "/context")).json())).not.toContain(rejected);
  });

  test("月曜、承認して文章レポートと答えると、記憶を踏まえた言い直しと行動の木が計画へ渡る", async () => {
    vi.setSystemTime(at(monday, "08:15"));
    api.models.set("decompose_task_tree", { ...simple, nodes: [action("check", "課題文から提出条件を抜き出す")] });
    const path = "/tasks/" + taskId;
    await api.send("PATCH", path, { status: "open" });
    const accepted = await api.task(taskId);
    expect(accepted).toMatchObject({ title: "レポート", status: "open", decompose_failed: false });
    const [question] = accepted.fm_task_questions;
    assert(question);
    expect(question.question).toBe("どんなレポート？");
    const option = question.options.indexOf("文章で論じる");
    api.models.set("decompose_task_tree", report);
    await api.send("POST", path + "/questions/" + question.id + "/answer", { option });
    const stored = await api.task(taskId);
    expect(stored).toMatchObject({ id: taskId, kind: "report", brief: report.brief, due_at: due, decompose_failed: false });
    const prompt = api.decomposition();
    expect(prompt).toMatchObject({ title: "レポート", answers: [{ answer: "文章で論じる" }] });
    expect(prompt.context.memories.map(m => m.body).sort()).toEqual([material, method].sort());
    const actions = stored.fm_task_nodes.filter(n => n.is_action);
    expect(actions.map(n => n.title)).toEqual([outline, read, draft, extra, proof, figures, submit]);
    const { engine } = await api.projection(day(monday, { now: at(monday, "08:15") }));
    expect(engine.tasks.map(t => t.id)).toEqual([taskId]);
    const ids = new Map(report.nodes.map(n => [n.key, actions.find(a => a.title === n.title)?.id]));
    for (const { title, work } of report.nodes) {
      if (!work) continue;
      const node = actions.find(a => a.title === title);
      assert(node);
      const size = { after: work.after?.map(key => ids.get(key)), minutes: work.minutes, needs: work.needs, skippable: work.skippable };
      expect(node).toMatchObject({ ...size, ai_assist: work.aiAssist });
      expect(engine.tasks[0]?.actions.find(a => a.id === node.id)).toMatchObject({ ...size, title, aiAssist: work.aiAssist });
    }
  });

  test("月曜は依存順に行動と中間期限が並び、月・火に本人が完了した分だけ残りが減る", async () => {
    const input = day(monday);
    const plan = await api.plan(input);
    const projection = await api.projection(input);
    expect(projection.decision.capacity).toMatchObject({ time: 1, cognitive: 1, physical: 1 });
    expect(projection.decision.capacity.uncertainty).toBeGreaterThan(0);
    expect(plan.capacity).toEqual({ level: "steady", basis: [], missing: ["subjective"], uncertain: false });
    expect(plan.decision).not.toHaveProperty("capacity");
    expect(JSON.stringify(plan)).not.toMatch(privateSignals);
    const { blocks, milestones, outlooks } = plan.decision;
    expect(blocks).toEqual(projection.decision.blocks);
    expect([...new Set(blocks.map(b => b.title))]).toEqual([outline, read]);
    const [outlook] = outlooks;
    assert(outlook);
    mondayMinutes = outlook.todayMinutes;
    expect(mondayMinutes).toBe(blocks.reduce((sum, b) => sum + (b.end - b.start) / 60_000, 0));
    expect(outlook).toMatchObject({ taskId, remainingMinutes: 700, dueAt: Date.parse(due), shortageMinutes: 0 });
    const task = await api.task(taskId);
    const goals = task.fm_task_nodes.filter(n => !n.is_action).map(n => n.id);
    expect(milestones.map(m => m.goalId).sort()).toEqual(goals.sort());
    expect(goals.length).toBeGreaterThan(1);
    for (const { plannedDay, latestDay, slackDays } of milestones) {
      expect(plannedDay && plannedDay <= latestDay && latestDay <= friday && slackDays >= 0).toBe(true);
    }
    const steps = plan.spread?.[0]?.days.flatMap(d => d.steps?.map(s => s.actionId) ?? []);
    assert(steps);
    for (const node of task.fm_task_nodes.filter(n => n.is_action)) {
      expect(steps).toContain(node.id);
      for (const before of node.after ?? []) expect(steps.lastIndexOf(before)).toBeLessThan(steps.indexOf(node.id));
    }
    await api.complete(plan, outline);
    const next = await api.plan(day(tuesday));
    expect(next.decision.outlooks[0]?.remainingMinutes).toBe(560);
    expect(next.decision.blocks[0]?.title).toBe(read);
    await api.complete(next, read);
  });

  test("水曜は睡眠と回復の点数だけを下げると今日の分が減り、木・金に残りを配り直す", async () => {
    const normal = await api.plan(day(wednesday));
    const input = day(wednesday, { capacity: {
      version: 1, sleep: { lastNight: 0, debt: 30, regularity: 40, nights: 28 },
      recovery: { hrv: 20, restingHeartRate: 20, days: 30 },
    } });
    const reduced = await api.plan(input);
    expect((await api.projection(input)).decision.blocks).toEqual(reduced.decision.blocks);
    expect(reduced.capacity?.level).toBe("low");
    expect(reduced.capacity?.basis).toEqual(expect.arrayContaining(["sleep_short", "recovery_low"]));
    expect(JSON.stringify(reduced)).not.toMatch(privateSignals);
    const usualDays = normal.spread?.[0]?.days;
    const spread = reduced.spread?.[0];
    const outlook = reduced.decision.outlooks[0];
    assert(usualDays?.[0] && spread && outlook);
    expect(spread.days.map(d => d.date)).toEqual([wednesday, thursday, friday]);
    expect(outlook.todayMinutes).toBeLessThan(mondayMinutes);
    expect(outlook.todayMinutes).toBeLessThan(usualDays[0].minutes);
    expect(spread.days[0]?.minutes).toBe(outlook.todayMinutes);
    for (const date of [thursday, friday]) {
      const before = usualDays.find(d => d.date === date);
      const after = spread.days.find(d => d.date === date);
      assert(before && after);
      expect(after.minutes).toBeGreaterThan(before.minutes);
    }
    expect(outlook).toMatchObject({ taskId, remainingMinutes: 430, outlook: "ok", shortageMinutes: 0 });
    expect(spread.unplacedMinutes).toBe(0);
    expect(spread.days.reduce((sum, d) => sum + d.minutes, 0)).toBe(outlook.remainingMinutes);
    await api.complete(reduced, draft);
  });

  test("木曜の予定で不足が生じ、すべての代替案が検査を通って不足を減らし、付録を省くと間に合う", async () => {
    const before = await api.plan(day(thursday));
    expect(before.decision.outlooks[0]?.shortageMinutes).toBe(0);
    const input = day(thursday, { events });
    const plan = await api.plan(input);
    const { engine } = await api.projection(input);
    const { alternatives, outlooks: [short] } = plan.decision;
    assert(short);
    expect(short.outlook).toBe("short");
    expect(short.shortageMinutes).toBeGreaterThan(0);
    expect(plan.decision.limitMinutes).toBeLessThan(before.decision.limitMinutes);
    for (const option of alternatives) {
      const trial = tryChange(engine, option);
      expect(verifyDecision(trial.input, trial), option.kind).toEqual([]);
      expect(option.taskId).toBe(taskId);
      expect(option.shortageAfter).toBe(trial.decision.outlooks.find(o => o.taskId === taskId)?.shortageMinutes);
      expect(option.shortageAfter).toBeLessThan(short.shortageMinutes);
      expect(option.resolves).toBe(trial.resolves);
    }
    const scope = alternatives.find(a => a.kind === "scope");
    assert(scope?.kind === "scope", "付録を省く案が必要");
    const appendix = (await api.task(taskId)).fm_task_nodes.find(n => n.title === extra);
    assert(appendix?.skippable);
    expect(scope.dropIds).toEqual([appendix.id]);
    await api.send("DELETE", "/nodes/" + appendix.id, undefined, 204);
    const adopted = await api.plan(input);
    const actions = (await api.task(taskId)).fm_task_nodes.filter(n => n.is_action && !n.done_at);
    expect(actions.map(n => n.title)).toEqual([proof, figures, submit]);
    expect(adopted.decision.outlooks[0]).toMatchObject({ taskId, remainingMinutes: 180, shortageMinutes: 0 });
    expect(adopted.decision.blocks).toEqual(tryChange(engine, scope).decision.blocks);
  });

  test("木曜夜、未検査の数字を遮り、検査済みの案を比べ、通話後に選んだ開始時刻だけを反映する", async () => {
    const night = day(thursday, { now: at(thursday, "20:30"), events });
    vi.setSystemTime(night.now);
    const { engine, decision } = await api.projection(night);
    const [tonight] = decision.blocks;
    assert(tonight);
    const trial = tryChange(engine, { kind: "decline", taskId, until: Date.parse(at(friday, "00:00")) });
    expect(verifyDecision(trial.input, trial)).toEqual([]);
    expect(trial.resolves).toBe(true);
    expect(trial.decision.blocks).toEqual([]);
    const tomorrow = trial.futureDecisions[0]?.blocks[0];
    assert(tomorrow);
    expect(tomorrow.actionId).toBe(tonight.actionId);
    const { callId, callBrainToken, variables } = await api.startCall(night, { kind: "evening" });
    expect(variables.verified_plan_summary).toMatch(/今日.*本文の引用を確認する.*1件.*完了.*0件.*残り.*3件.*明日以降/u);
    expect(variables.opening_line).toMatch(/今日の予定1件.*完了の記録は0件.*残りの置き先、いま決めとく？$/u);
    expect(variables.opening_line).not.toMatch(/進んだ|遅れ/u);
    const { say, transcript } = api.conversation(callBrainToken, variables.opening_line);
    const unsafe = await say("ほかに案はある？", () => modelTool("propose", { candidateId: crypto.randomUUID() }),
      () => modelText("今夜23時57分から891分やれば間に合うよ。"));
    expect(unsafe.text).toContain("時間や数字は、確かめてから言うね。");
    expect(unsafe.text).not.toMatch(/\d|間に合う|この案でいい/u);
    expect(unsafe.tools).toEqual([]);
    const context = api.prompts.at(-1);
    assert(context);
    expect(context.summary).toBe(variables.verified_plan_summary);
    expect(context.もう知っていること.sort()).toEqual([method, material].sort());
    expect(context.tasks).toEqual([{ task: "t1", title: "レポート" }]);
    const impossible = await say("明日17時から始めたい");
    expect(impossible.text).toContain("分足りない");
    expect(impossible.text).not.toContain("明日17時から");
    expect(impossible.tools).toEqual([]);
    const moved = await say("明日に回したい");
    expect(moved.content[0]).toContain("確かめ");
    expectOffer(moved.text, "明日", tomorrow);
    expect(moved.tools).toEqual([]);
    const original = await say("今日の案と比べたい", prompt => {
      const start = prompt.candidates.find(c => c.task === "t1" && c.kind === "start");
      return modelTool("propose", { candidateId: start?.candidateId });
    });
    expectOffer(original.text, "今日", tonight);
    const agreed = await say("やっぱり明日なら？", () => modelTool("try_plan", { task: "t1", kind: "postpone" }));
    expectOffer(agreed.text, "明日", tomorrow);
    expect(agreed.tools).toEqual([]);
    const yes = await say("はい");
    expect(yes.tools.map(t => t.function.name)).toEqual(["note_item"]);
    const note = z.object({ group: z.literal("plan"), title: z.literal("レポート"), start: z.string(), candidateId: z.uuid() })
      .parse(JSON.parse(yes.tools[0]?.function.arguments ?? "null"));
    expect(note.start).toBe(localIso(tomorrow.start, "Asia/Tokyo").slice(0, 16).replace("T", " "));
    expect((await api.task(taskId)).planned_at).toBeNull();
    const state = api.objects.get(callBrainToken);
    assert(state);
    expect(await state.brain.review(otherUser, callId, [note.candidateId], transcript())).toEqual([]);
    api.models.set("call_outcome", uncheckedPlan(taskId, note.title));
    const path = "/calls/" + callId;
    const finish = await api.send("POST", path + "/finish", {
      callBrainToken, transcript: transcript(), noted: [{ group: note.group, title: note.title, candidateId: note.candidateId }],
    });
    const { items } = z.object({ items: callItemRow.array(), transcript: z.literal(""), degraded: z.never().optional() })
      .parse(await finish.json());
    const expected = new Date(tomorrow.start).toISOString();
    expect(items).toMatchObject([{ item_group: "plan", accepted: null, title: note.title,
      detail: { candidateId: note.candidateId, taskId, startAt: expected, dueAt: null } }]);
    expect((await api.task(taskId)).planned_at).toBeNull();
    const applied = await api.send("POST", path + "/apply", { acceptedIds: items.map(i => i.id) });
    expect(await applied.json()).toMatchObject({ applied: 1 });
    expect(await api.task(taskId)).toMatchObject({ planned_at: expected, due_at: due });
    const result = await api.plan(night);
    expect(result.decision.blocks).toEqual([]);
    expect(result.spread?.[0]?.days).toMatchObject([{ date: friday, minutes: 180 }]);
    const actual = await api.projection(night);
    expect(actual.futureDecisions[0]?.blocks[0]).toMatchObject({
      actionId: tomorrow.actionId, start: tomorrow.start, end: tomorrow.end, agreed: true,
    });
  });

  test("金曜、開始通知の後に締切に効く行動だけを促し、着手や「今はしない」で対象から外す", async () => {
    vi.setSystemTime(at(friday, "07:15"));
    const book = "本棚に資料を戻す";
    const [proposal] = await api.mcp("propose_tasks", { candidates: [{ title: "資料の片付け", origin: { kind: "document", label: "授業メモ" } }] });
    assert(proposal?.id);
    api.models.set("decompose_task_tree", { ...simple, nodes: [action("shelf", book)] });
    await api.send("PATCH", "/tasks/" + proposal.id, { status: "open" });
    const plan = await api.plan(day(friday, { now: at(friday, "07:30") }));
    const required = plan.decision.blocks.filter(b => b.taskId === taskId);
    expect(required.reduce((sum, b) => sum + (b.end - b.start) / 60_000, 0)).toBe(180);
    expect(required.every(b => b.end <= Date.parse(due))).toBe(true);
    expect(plan.decision.outlooks).toMatchObject([{ taskId, todayMinutes: 180, remainingMinutes: 180, shortageMinutes: 0 }]);
    expect(plan.spread?.find(s => s.taskId === taskId)?.unplacedMinutes).toBe(0);
    function reminder(title: string) {
      const block = plan.blocks.find(b => b.kind === "focus" && b.title === title);
      assert(block?.taskId && block.stepId, title);
      expect(plan.decision.blocks.find(b => b.actionId === block.stepId)).toMatchObject({
        taskId: block.taskId, start: block.start, end: block.end,
      });
      return { taskId: block.taskId, actionId: block.stepId, at: block.start };
    }
    const optional = reminder(book), first = reminder(proof), second = reminder(figures), last = reminder(submit);
    expect((await api.task(taskId)).planned_at).toBe(new Date(first.at).toISOString());
    expect(optional.taskId).toBe(proposal.id);
    const deviceId = crypto.randomUUID();
    await api.send("PUT", "/devices/voip", { token, deviceId }, 204);
    await api.send("PUT", "/devices/push", { token: "cd".repeat(32) }, 204);
    const wait = 15 * 60_000;
    const rings = () => api.sent.filter(r => r.push === "voip");
    const scheduled = await api.sync(plan, deviceId);
    expect(scheduled).toEqual([first.at + wait, second.at + wait, last.at + wait]);
    expect(scheduled).not.toContain(optional.at + wait);
    await api.advance(first.at);
    expect(api.sent.filter(r => r.push === "alert" && r.at < first.at)).toEqual([]);
    expect(rings()).toEqual([]);
    await api.advance(first.at + wait - 1);
    expect(rings()).toEqual([]);
    await api.advance(first.at + wait);
    const [push] = rings();
    assert(push);
    expect(push.at).toBe(first.at + wait);
    const { callId, ...target } = z.object({
      kind: z.literal("nudge"), shortCallKind: z.literal("action"), actionId: z.uuid(), callId: z.uuid(),
    }).parse(JSON.parse(push.body));
    expect(target.actionId).toBe(first.actionId);
    await api.send("POST", "/calls/ring-response", { callId, response: "answered" }, 204);
    async function openNudge() {
      const input = day(friday, { now: new Date().toISOString() });
      return (await api.startCall(input, target)).variables.opening_line;
    }
    const opening = await openNudge();
    expect(opening).toContain(proof);
    for (const omitted of [book, figures, submit, taskId, first.actionId]) expect(opening).not.toContain(omitted);
    async function focus(nodeId: string) {
      await api.send("POST", "/focus-sessions", { taskId, nodeId, startedAt: new Date().toISOString() }, 201);
    }
    await focus(first.actionId);
    const resolved = await openNudge();
    expect(resolved).toContain("確認せんでええ");
    for (const omitted of [book, proof, figures, submit]) expect(resolved).not.toContain(omitted);
    await api.complete(plan, proof);
    await api.advance(second.at);
    await focus(second.actionId);
    expect(await api.sync(plan, deviceId)).toEqual([last.at + wait]);
    await api.advance(second.at + wait);
    expect(rings()).toHaveLength(1);
    await api.complete(plan, figures);
    await api.advance(last.at);
    const skip = async (reason?: string) => (await api.send("POST", "/calls/not-started", { actionId: last.actionId, reason })).json();
    expect(await skip()).toEqual({ next: "keep" });
    expect(await api.sync(plan, deviceId)).toEqual([]);
    expect(await api.sync(plan, deviceId, [last.actionId])).toEqual([]);
    expect(await skip("too_big")).toEqual({ next: "split" });
    expect(await skip()).toEqual({ next: "keep" });
    await api.advance(Date.parse(due));
    expect(rings()).toHaveLength(1);
  });

  test("一週間の外部送信と保存に確認前の候補・却下した文・連絡先・健康の値が混ざらない", async () => {
    const allowed = new Set(["api.elevenlabs.io", "api.openai.com", "api.sarashina.ai", "api.typesafe.ai", "api.push.apple.com"]);
    for (const sent of api.sent) {
      expect(allowed.has(sent.host), sent.host).toBe(true);
      expect(sent.unconfirmed, sent.host).toBe(false);
      expect(sent.body.replaceAll('\\"', '"')).not.toMatch(privateSignals);
      for (const omitted of [contact, measurement, rejected, otherUser, "別人の課題", "学内の展示会当番"]) {
        expect(sent.body).not.toContain(omitted);
      }
      if (sent.push) for (const text of [method, material, "レポート", proof, taskId]) expect(sent.body).not.toContain(text);
    }
    expect(new Set(api.saved.map(p => p.p_plan_date))).toEqual(new Set([monday, tuesday, wednesday, thursday, friday]));
    expect(JSON.stringify(api.saved)).not.toMatch(privateSignals);
    expect(JSON.stringify(await contextFor(api.reader, { purpose: "agent" }))).not.toContain(rejected);
    await api.send("POST", "/calls/not-started", { actionId: otherUser, reason: "too_big" }, 404);
  });
});
