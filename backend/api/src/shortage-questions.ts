import { addDays, atLocal, decideDay, localDate, localMinuteOfDay, tryChange, type DayDecision } from "@felsmata/rhythm";
import { reviewAfterPreparation } from "./action-works";
import { hasAIConsent } from "./ai-consent";
import { deadlineLabel } from "./answer-deadline";
import { MINUTE } from "./day-projection";
import type { Candidate, Choice, QuestionInput } from "./day-questions";
import { subject } from "./question-text";

export function shortageQuestions({ day, input, state, decision }: QuestionInput): Candidate[] {
  const { now, timeZone } = day.engine;
  const today = localDate(now, timeZone);
  const legacy = decision.capacity.source === "legacy";
  return decision.outlooks.flatMap(({ taskId, dueAt, remedies, shortageMinutes }): Candidate[] => {
    const task = day.open.find(t => t.id === taskId);
    if (!task?.updated_at || !remedies.length) return [];
    const tested = (kind: "prep" | "move" | "deadline") => {
      const offer = decision.alternatives.find(a => a.taskId === taskId && a.kind === kind);
      if (legacy || !offer) return;
      const trial = tryChange(day.engine, offer);
      if (!trial.violations.length) return trial;
    };
    const target = { id: task.id, updated_at: task.updated_at };
    const improves = (after: DayDecision) =>
      after.outlooks.some(row => row.taskId === taskId && row.shortageMinutes < shortageMinutes);
    const choices: Choice[] = [];
    if (remedies.includes("prep") && state.preparationGrant && hasAIConsent(input.profile)) {
      const work = day.engine.tasks.find(t => t.id === taskId);
      const prep = tested("prep");
      for (const action of work?.actions ?? []) {
        if (!legacy && prep?.actionId !== action.id) continue;
        if (action.aiAssist !== "prep" || day.engine.agreed.some(b => b.actionId === action.id)) continue;
        const review = reviewAfterPreparation(task, action);
        if (review.minutes >= action.minutes) continue;
        choices.push({
          id: "prep-" + action.id,
          label: `${subject(action.title)}の下準備をAIに頼む。届いたら自分で確認する`,
          effect: { task: { ...target, nodes: [{ id: action.id, prep_requested: true }] } },
          applicable: after => {
            if (!after.blocks.some(b => b.actionId === action.id)) return false;
            if (prep) return improves(prep.decision);
            const tasks = day.engine.tasks.map(t => t === work ? { ...t, actions: t.actions.map(a => a === action ? review : a) } : t);
            return improves(decideDay({ ...day.engine, tasks }));
          },
        });
      }
    }
    if (remedies.includes("move")) {
      const move = tested("move");
      const laterThan = Math.max(dueAt, now + 24 * 60 * MINUTE);
      for (const other of day.open) {
        if (other.id === taskId || !other.updated_at || !other.planned_at || Date.parse(other.planned_at) < now
          || (other.due_at && Date.parse(other.due_at) <= laterThan)
          || !decision.blocks.some(b => b.taskId === other.id && b.agreed && b.start < dueAt && (legacy || b.actionId === move?.actionId))) continue;
        choices.push({
          id: "move-" + other.id, label: subject(other.title) + "の開始指定を外して後に回す",
          effect: { task: { id: other.id, updated_at: other.updated_at, planned_at: null } },
          applicable: after => improves(after) && !after.outlooks.some(row => row.taskId === other.id && row.shortageMinutes > 0)
            && (!move || !after.blocks.some(b => b.actionId === move.actionId)),
        });
      }
    }
    const proposed = legacy
      ? atLocal(addDays(dueAt < now ? today : localDate(dueAt, timeZone), 1), localMinuteOfDay(dueAt, timeZone), timeZone)
      : tested("deadline")?.input.tasks.find(t => t.id === taskId)?.dueAt;
    if (proposed) choices.push({
      id: "ask-" + String(proposed), label: `締切を相談して${deadlineLabel(proposed, timeZone)}に決まった`,
      effect: { task: { ...target, due_at: new Date(proposed).toISOString() } },
    });
    if (!choices.length) return [];
    choices.push({ id: "decline", label: "このままにする", effect: {} });
    const name = subject(task.title);
    return [{
      id: "shortage-" + taskId + "-" + String(dueAt), topic: "shortage", taskId, dueAt, choices,
      expiresAt: dueAt > now ? dueAt : undefined,
      text: dueAt <= now ? `${name}の締切が過ぎているけど、どうする？` : `${name}は余裕をみると締切まで${String(shortageMinutes)}分足りないけど、どうする？`,
    }];
  });
}
