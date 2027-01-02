import { localDate, localIso } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono, type HonoRequest } from "hono";
import { z } from "zod";
import { hasStoredAIConsent } from "../ai/ai-consent";
import { syncAgreedStarts } from "../planning/agreed-starts";
import type { AppEnv } from "../auth";
import { asksDeadline } from "../planning/answer-deadline";
import { answerRecord } from "../planning/answer-record";
import { eveningTime, spokenChoice, spokenDeadline, storedPrompt } from "../calls/call-day-answer";
import { brainFor, callBrainToken as brainTokenField } from "../calls/brain/call-brain";
import { recoverOffers } from "../calls/brain/call-brain-recovery";
import { quietInCall } from "../calls/brain/call-brain-short";
import { loadOffers } from "../calls/call-offers";
import { spokenProgress } from "../calls/call-progress";
import { askedQuestion, closeAnswered, confirmedAnswer, questionAnswer, replanAnswered, spokenAnswer } from "../calls/call-questions";
import { ruleTitle } from "../calls/call-rule-proposal";
import { callerReply, callSpeech } from "../calls/call-speech";
import { confirmedTime, taskSpeech } from "../calls/call-task-speech";
import { replayTime, saveRecord } from "../planning/day-answers";
import { HttpError, withinDeadline } from "../http";
import { mentionsWorkEstimate, privatePlanningContext, suitableMemory } from "../memory/life-context";
import { MAX_MEMORY_CHANGES, proposeMemories } from "../memory/memory-proposals";
import { indexAfterSave } from "../memory/memory-background";
import { localCallPreferences, reviewCallMemories } from "../memory/memory-call";
import { captureFor } from "../memory/memory-capture";
import { knownAtIntake, memoryKey, numberedMemories, semanticNeighbors } from "../memory/memory-matching";
import { captureNotes } from "../memory/memory-notes";
import { confirmedMissed, missedAnswer, repeatsMissed } from "../calls/missed-call";
import { normalizedId, callItemRow, callRow, categoryRow, type CallItemRow, type PlanningTask } from "../models";
import { localOneOff, localOneOffs, mentionsDatedTime, mentionsOneOffTime, mentionsPlan } from "../planning/one-off-plan";
import { askStructured } from "../ai/openai";
import { compact, localPlacements, mentionsPlacement, mentionsPlacementRule, repeatsPlacement } from "../planning/placement-rule";
import { missedCall, missedRule, preferredTime } from "../calls/scheduling/ring-history";
import { subject } from "../planning/question-text";
import { schedulerFor } from "../calls/scheduling/scheduler";
import { markLinkedTeamTasksDoing } from "../groups/team-progress";
import { spokenCounts, taskFromSpeech } from "../tasks/task-kind-text";
import { taskActions, titleKey } from "../tasks/task-actions";
import { listTasks } from "../tasks/task-data";
import { loadCallWeights } from "../tasks/task-plan";
import { deleteConversation } from "../calls/voice-cleanup";
import { loadProfile } from "../profile-data";
import { addCandidates, addNoDeadlines, addSpokenStarts, addWorkDetails, type WorkDetail } from "../calls/review/agreed-rows";
import { candidateDecisions } from "../calls/review/candidate-decisions";
import {
  MAX_EXTRACTED_ITEMS, notedItem, confirmedItem, extraction, type Extracted, spokenWorks, withMissedAnswer, extractionPrompt,
} from "../calls/review/extraction";
import { deviceReviewItem, itemKey, type ReviewRow, itemDetail, isRestNote, localRest, mergeReviewItems } from "../calls/review/items";
import { deadlineReplies, spokenDeadlines } from "../calls/review/spoken-deadlines";
import { spokenStarts, taskNamed } from "../calls/review/spoken-starts";
import { ownWords } from "../calls/review/own-words";
import { agreesToStep, confirmedOutline, confirmedProject, loadProjects } from "../calls/review/spoken-works";
import { summarizeApprovedTasks, saveReview, applyChanges, planTasks, syncChangedContacts } from "../calls/review/persistence";

const CATEGORY_COLORS = ["#3EC5AD", "#887DDD", "#7491D0", "#C94EB9", "#E97660"];
const MAX_NOTED_ITEMS = 30;
/** 候補の採否と、手順の案。抽出の件数とは別に、話に出た分だけ付く。 */
const MAX_DECISIONS = 60;
const PENDING_REVIEW_MS = 30 * 86_400_000;

const finishCall = z.object({
  callBrainToken: brainTokenField.optional(),
  conversationId: z.string().min(1).max(120).nullable().default(null),
  noted: notedItem.array().max(MAX_NOTED_ITEMS).default([]),
  // 端末専用の項目の ID を /apply に送り返さない版だけに渡す。
  supportsLocalPlans: z.boolean().default(false),
  supportsPlacementRules: z.boolean().default(false),
  supportsOneOffPlans: z.boolean().default(false),
  supportsTaskQuestions: z.boolean().default(false),
  transcript: z.string().max(40_000).default(""),
});

function incompatibleReview(req: HonoRequest, item: CallItemRow): boolean {
  const missed = missedRule.safeParse(item.detail.callRule);
  return (!!item.detail.memoryChange && req.query("supportsMemoryChanges") !== "true")
    || (!!item.detail.actionProgress && req.query("supportsActionProgress") !== "true")
    || ((!!item.detail.intake || !!item.detail.outline) && req.query("supportsTaskDecisions") !== "true")
    || (missed.success && req.query("supportsMissedCalls") !== "true")
    || (missed.data?.adjustsTime === true && req.query("supportsEveningShifts") !== "true")
    || (!!answerRecord.safeParse(item.detail.dayAnswer).data?.effect.context && req.query("supportsDayAnswers") !== "true");
}

function memoryCandidate(text: string) {
  return !mentionsPlacementRule(text) && !mentionsOneOffTime(text);
}

function nameOf(task: PlanningTask) {
  return { key: task.id, name: task.title };
}

export const callReview = new Hono<AppEnv>()
  .post("/calls/:id/finish", zValidator("param", normalizedId), zValidator("json", finishCall), async (c) => {
    const db = c.var.db;
    const supportsChanges = c.req.query("supportsMemoryChanges") === "true";
    const supportsDecisions = c.req.query("supportsTaskDecisions") === "true";
    const callId = c.req.valid("param").id;
    const input = c.req.valid("json");
    const [[record], categories, tasks, confirmed, known, weights, asked, offers, projects, consent] = await Promise.all([
      db.select("fm_calls", `select=*&id=eq.${callId}`, callRow.extend({
        missed_call: missedCall.nullish(), day_question: storedPrompt.nullish(), summary_from_approval: z.boolean().default(false),
      })),
      db.select("fm_categories", "select=*", categoryRow),
      listTasks(db, "status=in.(open,inbox)"),
      db.select("fm_call_items", `select=item_group,title,accepted&call_id=eq.${callId}&accepted=not.is.null`, confirmedItem),
      knownAtIntake(db),
      loadCallWeights(db),
      input.supportsTaskQuestions ? askedQuestion(db, callId) : undefined,
      loadOffers(db, callId),
      supportsDecisions ? loadProjects(db) : [],
      withinDeadline(1000, signal => hasStoredAIConsent(db, signal)).then(value => value === true),
    ]);
    if (!record) throw new HttpError(404, "call_not_found");
    const open = tasks.filter(task => task.status === "open" && !task.completed_at);
    // 候補の題名は、別のタスクの話と取り違えないために版によらず読み、採否は出せる版にだけ返す。
    const pending = tasks.filter(task => task.status === "inbox");
    const candidates = supportsDecisions ? pending : [];
    const { missed_call: question, day_question: prompt, summary_from_approval: approvalOnly, ...started } = record;
    const userId = c.var.user.userId;
    const brain = input.callBrainToken ? brainFor(c.env, input.callBrainToken) : undefined;
    const checkedCall = !!input.callBrainToken || input.noted.some(item => item.candidateId);
    const closeBrain = async () => {
      if (brain) await withinDeadline(1000, () => brain.finish(userId, callId));
    };
    const missed = question && started.kind !== "nudge" && c.req.query("supportsMissedCalls") === "true" ? question : undefined;
    // 文字起こしは ElevenLabs から取りに行かない。端末が送ってきた分だけを使い、向こうの記録はここで消す。
    const forgetVoice = input.conversationId ? deleteConversation(c.env, input.conversationId) : Promise.resolve(true);
    const lines = input.transcript.split("\n");
    const at = Date.parse(started.started_at);
    const previous = !prompt && asked && asksDeadline.test(asked.question) ? asked : undefined;
    const target = previous && open.find(t => t.id === previous.task_id);
    const spoken = prompt?.options ? await spokenChoice(prompt, lines, at, c.env.TIME_ZONE)
      : previous && target?.updated_at && !started.ended_at ? await spokenDeadline({
        id: "task-" + previous.id, task: { id: target.id, updated_at: target.updated_at }, questionId: previous.id,
      }, lines, at, c.env.TIME_ZONE) : undefined;
    const slot = prompt?.localHash ? await eveningTime(prompt.id, prompt.localHash, lines, c.env.TIME_ZONE) : spoken?.local;
    const local = slot && input.supportsOneOffPlans ? localOneOff(callId, "予定", slot.start, slot.end, callId) : undefined;
    const quiet = quietInCall(lines);
    // 応答の直前に読む。要約を待つ間に本人が再開した日や、計画日が替わった日は返さない。
    const quietDay = () => quiet.requested ? schedulerFor(c.env, userId).quietDay(at) : undefined;
    if (started.ended_at) {
      // 端末が応答を受け取れずにやり直してきたとき。抽出を繰り返さず、まだ確かめていない項目を返す。静かな日も置き直さない。
      const [items] = await Promise.all([
        db.select("fm_call_items", `select=*&call_id=eq.${callId}&accepted=is.null&order=created_at.asc`, deviceReviewItem(supportsDecisions)),
        forgetVoice,
        closeBrain(),
      ]);
      if (items.some((i) => incompatibleReview(c.req, i))) throw new HttpError(409, "call_items_changed");
      if (local) items.push(local);
      return c.json({ call: started, items, transcript: "", quietPlanDate: await quietDay() });
    }
    if (!prompt?.options && !previous && !input.transcript.trim() && input.noted.length === 0 && confirmed.length === 0) {
      await Promise.all([forgetVoice, closeBrain()]);
      throw new HttpError(422, "call_empty");
    }
    const caller = prompt?.options || previous ? undefined : callSpeech(lines);
    if (quiet.requested) await schedulerFor(c.env, userId).quietFromCall(callId, at);
    const progress = c.req.query("supportsActionProgress") === "true"
      ? spokenProgress(open, lines, { startedAt: started.started_at, timeZone: c.env.TIME_ZONE }) : undefined;
    const confirmedKeys = new Set(confirmed.map((item) => itemKey(item.item_group, item.title)));
    const ids = input.noted.flatMap(item => item.group === "plan" && item.candidateId ? [item.candidateId] : []);
    if (input.callBrainToken && !brain) throw new HttpError(503, "call_review_unavailable");
    const accepted = brain ? await withinDeadline(1500, () => brain.review(userId, callId, ids, input.transcript)) : null;
    if (accepted === undefined) throw new HttpError(503, "call_review_unavailable");
    const recover = checkedCall && (accepted === null || (accepted.length > 0 && ids.some(id => !accepted.some(row => row.candidateId === id))));
    const plans = (accepted ?? []).flatMap(({ candidateId, effect, updated, needsConfirmation }) => {
      const task = open.find(t => t.id === effect.taskId);
      if (!task || confirmedKeys.has(itemKey("plan", task.title))) return [];
      const taskChanged = task.updated_at !== updated || undefined;
      return [{ call_id: callId, item_group: "plan" as const, title: task.title,
        detail: itemDetail.parse({ ...effect, candidateId, taskChanged, needsConfirmation: taskChanged ?? needsConfirmation,
          summaryFromApproval: true }) }];
    });
    if (recover) {
      for (const effect of recoverOffers(input.transcript, open, at, c.env.TIME_ZONE)) {
        const task = open.find(t => t.id === effect.taskId);
        if (!task || plans.some(row => row.detail.taskId === task.id) || confirmedKeys.has(itemKey("plan", task.title))) continue;
        plans.push({ call_id: callId, item_group: "plan", title: task.title,
          detail: itemDetail.parse({ ...effect, needsConfirmation: true, summaryFromApproval: true }) });
      }
    }
    const noted = input.noted.filter(item => !item.candidateId && !(checkedCall && item.group === "plan")
      && !confirmedKeys.has(itemKey(item.group, item.title)) && !progress?.repeats(item));
    const checkpoint = progress && {
      call_id: callId, item_group: "plan" as const, title: progress.title,
      detail: itemDetail.parse({ taskId: progress.taskId, actionProgress: progress.actionProgress }),
    };
    const savedTexts = new Set(known.memories.map(row => memoryKey(row.body)));
    const repeated = !noted.length && !!input.transcript.trim() && (caller?.replies ?? lines).every(line =>
      line.split(/[。！？!?]/u).every(part => !part.trim() || savedTexts.has(memoryKey(part))));
    // 案と返事を通話の中で照合する通話では、その記録を正とする。
    const starts = checkedCall ? [] : spokenStarts(lines, offers, { startedAt: at, timeZone: c.env.TIME_ZONE, tasks: [...open, ...pending] });
    const quietOnly = quiet.only && !noted.length;
    const nothingSaid = caller?.hasContent === false && !(caller.nods && noted.length);
    const names = [...open, ...pending].map(nameOf);
    const day = localDate(at, c.env.TIME_ZONE);
    const knownReplies = deadlineReplies(lines, names);
    const knownDue = spokenDeadlines(knownReplies.replies, names, day, c.env.TIME_ZONE);
    const newDue = (due: number | undefined, previous?: string | null) =>
      caller && due && due > at && due !== Date.parse(previous ?? "") ? localIso(due, c.env.TIME_ZONE) : null;
    const decisions = candidateDecisions(lines, candidates.map(nameOf), open.map(nameOf));
    for (const task of candidates) {
      if (knownReplies.noDeadline.has(task.id) && !decisions.has(task.id)) decisions.set(task.id, "adopt");
    }
    const reviewedTasks = checkedCall ? candidates : [...open, ...candidates];
    const settled = starts.length > 0 || decisions.size > 0
      || reviewedTasks.some(task => knownReplies.noDeadline.has(task.id) || (caller && knownDue(nameOf(task))));
    const canExtract = () => (!checkedCall || consent) && !!c.env.OPENAI_API_KEY.trim() && !!c.env.OPENAI_MODEL.trim();
    // 小さい一歩の案に「うん」とだけ答えた通話も読む。本人が中身を話していないので、案への同意だけを受け取る。
    const stepOnly = supportsDecisions && !settled && nothingSaid && caller.nods
      && agreesToStep(lines, reviewedTasks.map(nameOf)) && canExtract();
    const nothingToRead = !settled && !stepOnly && (nothingSaid || quietOnly || (progress?.only && !noted.length) || repeated);
    if (prompt?.options || previous || nothingToRead) {
      await forgetVoice;
      const review: (ReviewRow & { call_id: string })[] = [...plans];
      addSpokenStarts(review, starts, { callId, open, confirmedKeys });
      addCandidates(review, candidates, { callId, confirmedKeys, decisions, starts, dueOf: task => newDue(knownDue(nameOf(task)), task.due_at) });
      addNoDeadlines(review, reviewedTasks, { callId, confirmedKeys, noDeadline: knownReplies.noDeadline });
      let keep: z.infer<typeof storedPrompt> | null = null;
      if (spoken && (!spoken.local || local)) {
        const { record: dayAnswer, label } = spoken;
        if (dayAnswer.id.startsWith("evening-")) {
          await saveRecord(db, dayAnswer);
          await schedulerFor(c.env, c.var.user.userId).setQuestion(0, Date.now());
          if (local) keep = { id: dayAnswer.id, localHash: dayAnswer.hash };
        } else if (!dayAnswer.effect.context || c.req.query("supportsDayAnswers") === "true") {
          const taskId = dayAnswer.effect.task?.id;
          const task = open.find(t => t.id === taskId);
          if (taskId && !task) throw new HttpError(409, "question_changed");
          const title = task ? subject(task.title) + " " + label : label;
          review.push({ item_group: "plan", call_id: callId, title: title.slice(0, 200), detail: itemDetail.parse({ taskId, dayAnswer }) });
          keep = { id: dayAnswer.id };
        }
      }
      if (checkpoint) review.push(checkpoint);
      const { call, items } = await saveReview(db, started, input.conversationId, review, supportsDecisions, {
        summary: "", missed_call: null, day_question: keep,
      });
      await closeBrain();
      if (local) items.push(local);
      return c.json({ call, items, transcript: "", quietPlanDate: await quietDay() });
    }
    const evening = started.kind === "evening";
    const outcomeSchema = missed ? withMissedAnswer : extraction;
    const answerSchema = asked ? outcomeSchema.extend({ questionAnswer: spokenAnswer }) : outcomeSchema;
    const transcript = (supportsDecisions || missed || evening || asked || input.supportsPlacementRules || input.supportsOneOffPlans) && input.transcript
      ? lines.map((line, index) => `${String(index)}: ${line}`).join("\n") : input.transcript;
    const memoryTranscript = lines.filter((line, index) => (!caller || callerReply(line)) && memoryCandidate(line)
      && (mentionsDatedTime(line) || !mentionsPlan(lines, index))).join("\n");
    const neighbors = consent ? semanticNeighbors(known.memories.filter(row => suitableMemory(row.body)), memoryTranscript) : [];
    const [outcome, life] = await Promise.allSettled([
      (canExtract() ? askStructured(c.env, {
        name: "call_outcome",
        schema: supportsDecisions ? answerSchema.extend({ works: spokenWorks }) : answerSchema,
        system: extractionPrompt({
          evening,
          missed,
          asked,
          startedAt: started.started_at,
          timeZone: c.env.TIME_ZONE,
          categories: categories.map((category) => category.name),
          open,
          lasting: numberedMemories(neighbors),
          weights,
          confirmed: confirmed.filter(item => item.accepted),
          noted,
          works: supportsDecisions ? { candidates: consent ? candidates : [], projects: consent ? projects : [] } : undefined,
        }),
        user: transcript || "（文字起こしなし）",
      }) : Promise.reject(new HttpError(502, "model_error"))).catch((error: unknown) => {
        if (plans.length) return { degradedReason: "model_error", items: [] };
        if ((noted.length > 0 || checkpoint || settled) && error instanceof HttpError && ["model_error", "model_output_invalid"].includes(error.code)) {
          return { degradedReason: error.code, items: [] };
        }
        throw error;
      }),
      supportsChanges ? proposeMemories(c.env, memoryTranscript, known.memories, {
        consent, observed: localDate(at, c.env.TIME_ZONE), today: localDate(Date.now(), c.env.TIME_ZONE),
      }) : [],
      forgetVoice,
    ]);
    const fallback = caller && !caller.revised && (outcome.status === "rejected" || "degradedReason" in outcome.value)
      ? localCallPreferences(caller.replies).filter(row => !confirmedKeys.has(itemKey("memory", row.title))) : [];
    if (outcome.status === "rejected" && (life.status !== "fulfilled" || !life.value.length) && !fallback.length) throw outcome.reason;
    const read = outcome.status === "fulfilled" ? outcome.value : { degradedReason: "model_error", items: [] };
    const result = stepOnly ? { ...read, items: [] } : read;
    const response = missed && "missedAnswer" in result ? missedAnswer.safeParse(result.missedAnswer).data : undefined;
    const answer = missed && response ? confirmedMissed(missed, response, lines) : undefined;
    const feedback = answer?.rule;
    const proposedTime = missed && response ? preferredTime({ callKind: missed.kind, preferredMinutes: response.preferredMinutes }) : null;
    const protectedText = (text: string | null) => !!text && (privatePlanningContext(text) || (!!question && !suitableMemory(text)));
    const missedNote = (text: string) => !!question && repeatsMissed(text, lines, answer);
    const restNotes = noted.filter(isRestNote);
    const isRest = (item: Extracted) => item.restMinutes !== null || isRestNote(item)
      || (item.notedIndex !== null && isRestNote(noted[item.notedIndex]));
    const oneOffs = result.items.filter((item) => item.oneOff);
    const dated = lines.filter((_, index) => mentionsPlan(lines, index)).map(compact).filter((line) => line.startsWith("本人:"));
    const privateNames = oneOffs.flatMap((item) => [item.title, noted[item.notedIndex ?? -1]?.title ?? ""])
      .map((name) => compact(name).toLowerCase()).filter(Boolean);
    const privateText = (value: string | null) => protectedText(value)
      || (value && privateNames.some((name) => compact(value).toLowerCase().includes(name)));
    // 本人が締切を明言したタスクは、開始日時も話していても単発の予定にはしない。
    const unlinkedPlan = (row: ReviewRow) => !row.detail.taskId && (row.item_group === "plan"
      || ("degradedReason" in result && !(row.item_group === "task" && row.detail.dueAt)))
      && dated.some((line) => line.includes(compact(row.title)));
    const reasons = result.items.filter((item) => item.reasonLine !== null);
    const reasonTitles = new Set(reasons.flatMap(item => [item.title, noted[item.notedIndex ?? -1]?.title ?? ""])
      .map(title => compact(title).toLowerCase()).filter(Boolean));
    const repeatsReason = (title: string) => reasonTitles.has(compact(title).toLowerCase());
    const speech = lines.map(compact).filter(line => line.startsWith("本人:")).join("\n");
    const counts = spokenCounts(speech);
    const checkEstimates = mentionsWorkEstimate(speech);
    const own = ownWords(lines, open.map(task => task.title));
    const unsaid = (item: { group: string; title: string; callRule?: unknown; weight?: unknown }) =>
      item.group === "memory" && !item.callRule && !item.weight && !own.backed(item.title);
    let correctedTask = false;
    const candidateOf = (item: { group: string; title: string; taskId?: string | null }) => item.group === "memory" ? undefined
      : candidates.find(task => task.id === item.taskId?.toLowerCase())
        ?? (item.taskId || taskNamed(item.title, open) ? undefined : taskNamed(item.title, candidates));
    const requested = new Set([...result.items.filter(item => !item.oneOff), ...noted].flatMap(item => candidateOf(item)?.id ?? []));
    const regular = result.items.filter((item) => !candidateOf(item) && !item.placementRule && !item.oneOff && item.reasonLine === null
      && !progress?.repeats(item) && !unsaid(item)
      && !(item.group === "memory" && (repeatsReason(item.title) || missedNote(item.title)))
      && !(missed && item.callRule?.kind === missed.kind && item.callRule.minutes === proposedTime)
      && !privateText(item.title) && !privateText(item.category) && !privateText(item.goal))
      .map(item => {
        if (item.group !== "task" || item.taskId) return checkEstimates ? { ...item, ...counts(item) } : item;
        const task = taskFromSpeech(item, speech, checkEstimates, counts);
        correctedTask ||= task.kind !== item.kind || task.quantity !== item.quantity || task.goal !== item.goal;
        return { ...item, ...task };
      });
    const details = new Map<string, WorkDetail>();
    for (const work of spokenWorks.safeParse("works" in result ? result.works : []).data ?? []) {
      const targets = [...open, ...candidates];
      const task = targets.find(one => one.id === work.taskId?.toLowerCase()) ?? taskNamed(work.title, targets);
      const key = task?.id ?? titleKey(work.title);
      if (details.has(key) || (!task && !regular.some(item => item.group === "task" && titleKey(item.title) === key))) continue;
      const spoken = confirmedOutline(work, lines, { goal: task?.goal ?? "", actions: task ? taskActions(task).map(action => action.title) : [] });
      const hidden = spoken && [spoken.outline.done, ...spoken.outline.steps].some(privateText);
      details.set(key, { sure: true, ...(hidden ? {} : spoken), project: confirmedProject(work, lines, projects) });
    }
    const workOf = ({ id, title }: { id?: string; title: string }) => details.get(id ?? titleKey(title));
    const steps = [...details.values()].flatMap(work => work.sure ? work.outline?.steps.map(compact) ?? [] : []);
    const isStep = (note: { group: string; title: string; dueAt: string | null; startAt: string | null }) =>
      note.group === "task" && !note.dueAt && !note.startAt && steps.some(step => step.includes(compact(note.title)));
    const placements = result.items.flatMap((item) => item.reasonLine === null && !item.oneOff && item.placementRule && item.group === "memory" && item.lasting
      && !item.callRule && !item.weight && item.restMinutes === null && !item.taskId && !item.startAt && !item.dueAt
      && item.actionCount === null && !item.kind && !item.quantity && !item.goal
      ? [item.placementRule] : []);
    const placementItems = localPlacements(callId, placements, lines);
    const restItems = regular.filter(isRest);
    const { existing, linked, linkedByTitle, ruleTitles, repeatedTasks } = mergeReviewItems({
      callId, timeZone: c.env.TIME_ZONE, open, weights, confirmedKeys, noted, result,
      proposals: regular.filter(item => !isRest(item)),
      reserved: [...restItems, ...reasons],
      hideNote: item => !!privateText(item.title) || !!candidateOf(item) || isStep(item) || unsaid(item) || (item.group === "memory" && missedNote(item.title)),
    });
    const titles = linked.filter(row => row.item_group !== "memory").map(row => row.title);
    const works = [...names, ...linked.flatMap(row => row.item_group === "task" ? [{ key: titleKey(row.title), name: row.title }] : [])];
    const { replies, noDeadline } = deadlineReplies(lines, works);
    const decision = caller && taskSpeech(replies, titles, day, c.env.TIME_ZONE);
    const deadlineOf = spokenDeadlines(replies, works, day, c.env.TIME_ZONE);
    const saidDue = (key: string, name: string, previous?: string | null) => newDue(deadlineOf({ key, name }), previous);
    let revised = caller?.revised ?? false;
    const rows: typeof linked = [...plans];
    for (const row of linked) {
      if (checkedCall && row.item_group === "plan") {
        if (!recover || !decision || !row.detail.taskId || plans.some(plan => plan.detail.taskId === row.detail.taskId)) continue;
        row.detail.needsConfirmation = true;
      }
      if (confirmedKeys.has(itemKey(row.item_group, row.title))) continue;
      const key = titleKey(row.title);
      const sameTitle = row.item_group === "task" && repeatedTasks.get(key);
      const spoken = (sameTitle || linkedByTitle.get(key)) && decision?.(row.title);
      if (row.item_group !== "memory" && spoken?.cancelled) {
        revised = true;
        continue;
      }
      if (decision && (row.item_group === "task" || row.detail.taskId)) {
        const { startAt, dueAt } = row.detail;
        const task = row.detail.taskId ? open.find(task => task.id === row.detail.taskId) : undefined;
        row.detail.startAt = confirmedTime(startAt, spoken?.startAt, c.env.TIME_ZONE, "startAt", task?.planned_at);
        if (sameTitle) {
          // 発話と一致する締切だけを残す。完全一致がなければ最後のメモで日付だけの指定を照合する。
          const matches = (one: ReviewRow) => one.detail.dueAt && spoken?.deadlines.has(Date.parse(one.detail.dueAt));
          if (!matches(row)) {
            revised = true;
            if (sameTitle.some(matches) || row !== sameTitle.at(-1)) continue;
            row.detail.dueAt = confirmedTime(dueAt, spoken?.dueAt, c.env.TIME_ZONE, "dueAt");
          }
        } else {
          row.detail.dueAt = confirmedTime(dueAt, spoken?.dueAt, c.env.TIME_ZONE, "dueAt", task?.due_at)
            ?? saidDue(task?.id ?? key, task?.title ?? row.title, task?.due_at);
        }
        if (row.detail.dueAt) delete row.detail.invalidDue;
        if (startAt !== row.detail.startAt || dueAt !== row.detail.dueAt) {
          revised = true;
          if (row.item_group === "plan" && !row.detail.startAt && !row.detail.dueAt && !row.detail.invalidDue && !row.detail.actionCount) continue;
        }
      }
      if (unlinkedPlan(row)) {
        const { dueAt, invalidDue } = row.detail;
        if (row.item_group !== "plan" || !(dueAt || invalidDue)) continue;
        if (!existing.has(titleKey(row.title))) row.title = "締切の変更";
        row.detail = itemDetail.parse({ dueAt, invalidDue });
      }
      rows.push(row);
    }
    for (const task of checkedCall ? [] : open) {
      const dueAt = existing.get(titleKey(task.title)) ? saidDue(task.id, task.title, task.due_at) : null;
      if (!dueAt || confirmedKeys.has(itemKey("plan", task.title)) || rows.some(row => row.detail.taskId === task.id && row.item_group === "plan")) continue;
      revised = true;
      rows.push({ call_id: callId, item_group: "plan", title: task.title,
        detail: itemDetail.parse({ taskId: task.id, taskTitle: task.title, dueAt }) });
    }
    addSpokenStarts(rows, starts, { callId, open, confirmedKeys });
    addCandidates(rows, candidates, { callId, confirmedKeys, decisions, starts, requested, workOf,
      dueOf: task => saidDue(task.id, task.title, task.due_at) });
    addNoDeadlines(rows, reviewedTasks, { callId, confirmedKeys, noDeadline });
    addWorkDetails(rows, open, { callId, workOf });
    if (checkpoint) rows.push(checkpoint);
    const summary = "summary" in result ? own.summary(result.summary) : "";
    const summaryFromApproval = approvalOnly || checkedCall || starts.length > 0 || rows.some(row => row.detail.intake || row.detail.noDeadline)
      || !!checkpoint || revised || !!question || checkEstimates || correctedTask
      || regular.length !== result.items.length || lines.some(mentionsPlacement) || dated.length > 0
      || rows.some(row => row.detail.invalidDue || (row.item_group === "plan" && !row.detail.taskId && row.detail.dueAt))
      || ("summary" in result && (!suitableMemory(result.summary) || (!summary && !!result.summary.trim())))
      || noted.some((item) => item.group === "memory" && mentionsPlacement(item.title))
      || restItems.length > 0 || restNotes.length > 0 || ("summary" in result && result.summary.includes("休息"));
    if (summaryFromApproval) {
      for (const row of rows) if (row.item_group !== "memory") row.detail.summaryFromApproval = true;
    }
    const proposals = life.status === "fulfilled" ? life.value.filter((p) =>
      !privateText(p.title) && (p.memoryChange.action === "remove" || (!progress?.repeats(p) && memoryCandidate(p.title) && !ruleTitles.has(titleKey(p.title))))
      && !repeatsPlacement(p.memoryChange, placementItems) && !repeatsReason(p.title) && !missedNote(p.title)
      && !confirmedKeys.has(itemKey("memory", p.title))) : [];
    const extracted = new Map(regular.filter(item => item.group === "memory").map(item => [memoryKey(item.title), item.memory]));
    const ordinary = rows.flatMap(row => {
      if (row.item_group !== "memory" || !row.detail.lasting || row.detail.callRule || row.detail.weight || !suitableMemory(row.title)) return [];
      const memory = extracted.get(memoryKey(row.title));
      if (memory ? !memoryCandidate(row.title) : mentionsPlacement(row.title)) return [];
      return [{ title: row.title, memory }];
    });
    const { reviews, context } = await reviewCallMemories(c.env, {
      ordinary: [...ordinary, ...fallback], proposals, known, neighbors, observedAt: started.started_at,
      transcript: memoryTranscript, consent, supportsChanges,
    });
    if (context.length) {
      const capture = await captureFor(db, "call", `call:${callId}`);
      await capture.save(context);
    }
    const review = rows.filter(row => {
      if (row.item_group !== "memory" || row.detail.callRule || row.detail.weight) return true;
      const key = memoryKey(row.title);
      const item = reviews.get(key);
      if (item?.memoryChange || item?.task) return false;
      if (!row.detail.lasting) return !item && !mentionsPlacement(row.title) && suitableMemory(row.title)
        && !savedTexts.has(key);
      if (!item) return false;
      row.detail.memoryInfo = item.memoryInfo;
      reviews.delete(key);
      return true;
    });
    if (feedback) {
      const proposal = missedRule.parse({
        ...feedback,
        ...(feedback.callKind === "evening" && feedback.preferredMinutes !== null && c.req.query("supportsEveningShifts") === "true"
          ? { adjustsTime: true } : {}),
      });
      review.push({ call_id: callId, item_group: "memory", title: ruleTitle(proposal), detail: itemDetail.parse({ callRule: proposal }) });
    }
    if (evening) {
      const reason = reasons.find((item) => {
        const line = compact(lines[item.reasonLine ?? -1] ?? "");
        return item.group === "memory" && !item.callRule && !item.weight && !item.oneOff && !item.placementRule && !isRest(item)
          && /^本人:.+/u.test(line) && suitableMemory(line) && !mentionsDatedTime(line)
          && item.title.trim() && !/[\p{Cc}\p{Cs}]|(?:本人|相手)[:：]/u.test(item.title)
          && !privateText(item.title) && !own.borrowed(item.title) && !missedNote(item.title) && suitableMemory(item.title) && !mentionsPlacement(item.title)
          && !confirmedKeys.has(itemKey("memory", item.title)) && !known.memories.some(m => titleKey(m.body) === titleKey(item.title));
      });
      if (reason) review.push({ call_id: callId, item_group: "memory", title: reason.title.trim().slice(0, 200), detail: itemDetail.parse({ lasting: false }) });
    }
    const answeredTask = asked && open.find(task => task.id === asked.task_id);
    const decided = answeredTask && "questionAnswer" in result ? confirmedAnswer(asked, result.questionAnswer, lines) : undefined;
    if (answeredTask && decided) {
      review.push({ call_id: callId, item_group: "plan", title: `${asked.question} → ${decided}`.slice(0, 200),
        detail: itemDetail.parse({ taskId: answeredTask.id, taskTitle: answeredTask.title, questionAnswer: { id: asked.id, answer: decided } }) });
    }
    for (const { title, memoryChange, memoryInfo, task } of reviews.values()) {
      if (task && review.some(row => row.item_group === "task" && memoryKey(row.title) === memoryKey(title))) continue;
      review.push({ call_id: callId, item_group: task ? "task" : "memory", title,
        detail: itemDetail.parse(task ? {} : { memoryChange, memoryInfo, lasting: true }) });
    }
    const { call, items } = await saveReview(db, started, input.conversationId, review, supportsDecisions, "summary" in result || plans.length || review.some(row => row.detail.noDeadline) ? {
      ...(question ? { missed_call: null } : {}),
      summary: summaryFromApproval ? "" : summary.slice(0, 400),
    } : undefined);
    if (call.ended_at) await closeBrain();
    if (input.supportsPlacementRules) items.push(...placementItems);
    if (input.supportsOneOffPlans) {
      const candidates = oneOffs.flatMap((item) => item.reasonLine === null && item.oneOff && item.group === "plan" && item.startAt && !item.taskId
        && !item.placementRule && !item.callRule && !item.weight && !isRest(item) && !item.dueAt && !item.lasting
        && item.actionCount === null && !item.kind && !item.quantity && !item.goal && !item.category
        ? [{ ...item.oneOff, title: item.title, startAt: item.startAt }] : []);
      items.push(...localOneOffs(callId, candidates, lines, started.started_at, c.env.TIME_ZONE, open.map((task) => task.title)));
    }
    if (input.supportsLocalPlans && started.kind === "morning") {
      const rest = restItems.filter((item) => item.group === "plan").at(-1);
      const useNote = rest !== undefined || !input.transcript.trim() || "degradedReason" in result;
      const note = useNote ? restNotes.filter((item) => item.group === "plan").at(-1) : undefined;
      const local = localRest(callId, rest, note, c.env.TIME_ZONE);
      if (local) items.push(local);
    }
    const degraded = "degradedReason" in result ? { degraded: true, degradedReason: result.degradedReason } : {};
    // transcript は配布済みの版が読む項目なので空で残す。中身は返さない。
    return c.json({ call, items, transcript: "", quietPlanDate: await quietDay(), ...degraded });
  })
  .post("/calls/:id/apply", zValidator("param", normalizedId), zValidator("json", z.object({
    acceptedIds: z.uuid().toLowerCase().array().max(MAX_NOTED_ITEMS + MAX_EXTRACTED_ITEMS + MAX_MEMORY_CHANGES + MAX_DECISIONS + 2),
  })), async (c) => {
    const db = c.var.db;
    const callId = c.req.valid("param").id;
    const ids = [...new Set(c.req.valid("json").acceptedIds)];
    const wanted = new Set(ids);
    const items = await db.select("fm_call_items", `select=*&call_id=eq.${callId}`, callItemRow);
    if (items.some((i) => incompatibleReview(c.req, i))) {
      throw new HttpError(409, "call_items_changed");
    }
    const voiceItem = items.find(item => wanted.has(item.id) && item.item_group === "plan" && item.detail.dayAnswer);
    const voice = answerRecord.safeParse(voiceItem?.detail.dayAnswer).data;
    const feedback = items.flatMap((item) => {
      if (!wanted.has(item.id) || item.item_group !== "memory") return [];
      const rule = missedRule.safeParse(item.detail.callRule);
      if (!rule.success) return [];
      if (item.accepted === false) throw new HttpError(409, "call_items_changed");
      return [rule.data];
    });
    const profile = feedback.some((rule) => rule.preferredMinutes !== null)
      ? await loadProfile(db, c.var.user.userId) : undefined;
    const changes = applyChanges(items.filter((item) => wanted.has(item.id) && item.accepted !== true), Date.now());
    const applied = await db.rpc("fm_apply_call_review", {
      p_call_id: callId,
      p_item_ids: ids,
      ...changes.args,
      p_category_colors: CATEGORY_COLORS,
      p_end_call: true,
    }, z.number().int().nullable());
    if (applied === null) throw new HttpError(409, "call_items_changed");
    if (voice && voiceItem?.accepted === null) await schedulerFor(c.env, c.var.user.userId).setQuestion(0, Date.now());
    const accepted = voice?.effect.context?.accept ? voice.effect.context.id : undefined;
    const structured = voice && accepted ? await replayTime(db, voice.id, "accept", voice.hash) : undefined;
    if (applied === ids.length) {
      for (const rule of feedback) await schedulerFor(c.env, c.var.user.userId).applyMissed(rule, profile && {
        wakeMinutes: profile.wake_minutes, eveningMinutes: profile.evening_call_minutes,
      });
    }
    // 反映は済んでいる。合意した時刻の電話を置けなくても、アプリが次に着信の規則を送るときに置き直す。
    const answers = items.flatMap(item => wanted.has(item.id) && item.item_group === "plan"
      ? questionAnswer.safeParse(item.detail.questionAnswer).data ?? [] : []);
    const answeredTasks = await closeAnswered(db, answers);
    const answered = answeredTasks.size;
    const [{ decomposed, failed }] = await Promise.all([
      planTasks(db, c.env, changes, answeredTasks),
      replanAnswered(db, c.env, [...answeredTasks].filter(id => !changes.assumptions.has(id))),
      syncAgreedStarts(db, c.env, c.var.user.userId).catch(() => undefined),
      ...changes.adopted.map(id => markLinkedTeamTasksDoing(db, id)),
    ]);
    await syncChangedContacts(db, c.env, c.var.user.userId, changes).catch(() => undefined);
    const questionIds = answered ? answers.map(answer => answer.id) : [];
    if (voiceItem?.accepted === null && voice?.effect.question) questionIds.push(voice.effect.question.id);
    if (questionIds.length) await captureNotes(db, c.env, { source: "answer", ids: questionIds });
    if (applied > 0) indexAfterSave(c);
    if (applied > 0 && items.some((item) => item.detail.summaryFromApproval === true)) {
      await summarizeApprovedTasks(db, callId, c.env.TIME_ZONE);
    }
    const total = answered + (voice ? 1 : 0);
    return c.json({ applied, decomposed, decomposeFailed: failed, ...(total ? { answered: total } : {}),
      ...(structured ? { contextId: accepted, structured } : {}) });
  })
  .get("/calls", async (c) => {
    const recent = await c.var.db.select("fm_calls", "select=*&order=started_at.desc&limit=20", callRow);
    return c.json({ calls: recent });
  })
  .get("/calls/pending", async (c) => {
    // 確認画面を閉じた・アプリが落ちた・通話が外から切れたときに、まだ確かめていない項目をあとから出す。
    const since = new Date(Date.now() - PENDING_REVIEW_MS).toISOString();
    const db = c.var.db;
    const items = await db.select("fm_call_items", `select=*&accepted=is.null&created_at=gt.${since}&order=created_at.asc&limit=60`,
      deviceReviewItem(c.req.query("supportsTaskDecisions") === "true"));
    const incompatible = new Set(items.filter((i) => incompatibleReview(c.req, i)).map((i) => i.call_id));
    const callIds = [...new Set(items.map((item) => item.call_id))].filter((id) => !incompatible.has(id));
    const rows = callIds.length > 0 ? await db.select("fm_calls", `select=*&id=in.(${callIds.join(",")})&order=started_at.desc`, callRow) : [];
    return c.json({ calls: rows.map((call) => ({ call, items: items.filter((item) => item.call_id === call.id) })) });
  });
