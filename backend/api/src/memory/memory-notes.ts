import { z } from "zod";
import { hasAIConsent, hasStoredAIConsent } from "../ai/ai-consent";
import { contextText } from "./context-items";
import type { Db } from "../db";
import type { Env } from "../env";
import { withinDeadline } from "../http";
import { captureFor } from "./memory-capture";
import { intake, localStatements, MAX_INTAKE, type Seed } from "./memory-intake";
import { knownAtIntake, memoryKey } from "./memory-matching";
import type { ProfileRow } from "../models";
import { logUpstreamStatus } from "../upstream-log";

const closed = z.object({
  id: z.uuid(), question: z.string(), answer: z.string(), closed_at: z.iso.datetime({ offset: true }),
});

export const methodQuestion = /どこから|先に|最初|始め|順番|進め方|手順/u;

function reusableMethod({ question, answer, closed_at }: z.infer<typeof closed>): Seed[] {
  if (!contextText(question) || !contextText(answer) || !methodQuestion.test(question)
    || /今[回日週月]|明日|来週|締[切め]|\d+(?:枚|本|個|頁|ページ|日|時|分)|未定|わからない|決めない|そのまま|どちらでも/u.test(answer.normalize("NFKC"))) return [];
  const statement = answer.endsWith("から") ? answer + "始める" : answer;
  if (!/から始め|を先に|を最初に|から進め|分けて|まとめて|ずつ|順番/u.test(statement)) return [];
  return [{ kind: "work_style", statement, structured: null, basis: "inferred", observed_at: closed_at, evidence: question + " → " + answer }];
}

type Notes = { source: "manual"; profile: ProfileRow } | { source: "answer"; ids: string[] };

export async function captureNotes(db: Db, env: Env, notes: Notes) {
  try {
    const profile = notes.source === "manual" ? notes.profile : undefined;
    const ids = notes.source === "answer" ? [...new Set(notes.ids)].sort().slice(0, MAX_INTAKE) : [];
    if (!profile?.life_context.trim() && !ids.length) return;
    const key = profile ? profile.user_id + ":" + memoryKey(profile.life_context) : ids.join(",");
    const capture = await captureFor(db, notes.source, notes.source + ":" + key);
    if (await capture.processed()) return;
    const answers = profile ? [] : await db.select("fm_task_questions",
      `select=id,question,answer,closed_at&id=in.(${ids.join(",")})&answer=not.is.null&closed_at=not.is.null&order=id.asc`, closed);
    const candidates = profile ? localStatements(profile.life_context) : answers.flatMap(reusableMethod);
    if (!candidates.length) return;
    const [known, consent] = await Promise.all([
      knownAtIntake(db), profile ? hasAIConsent(profile) : withinDeadline(1000, signal => hasStoredAIConsent(db, signal)),
    ]);
    const results = await intake(env, {
      candidates, known, consent: !!consent, observedAt: new Date().toISOString(),
    });
    await capture.save(results.flatMap(row => row.status === "pending" ? [row.item] : []),
      results.flatMap(row => row.status === "task" ? [row.task] : []));
  } catch {
    logUpstreamStatus("PostgREST", "fm_save_ingestion", 0);
  }
}
