import { localIso } from "@felsmata/rhythm";
import { z } from "zod";
import type { Db } from "./db";
import type { Env } from "./env";
import { one } from "./group-http";
import { HttpError } from "./http";
import { askChoice } from "./jev";
import { axisBand } from "./models";
import { currentConsents, muripoConsent } from "./muripo-consent";
import { draftStyle, insertMeeting, template } from "./muripo-text";
import { composeMuripo } from "./sarashina";

const stage = z.strictObject({
  level: z.enum(["good", "steady", "low"]), sleep: axisBand.optional(), schedule: axisBand.optional(),
});
const baseline = z.array(stage).max(7);
const timestamp = z.iso.datetime({ offset: true });
const context = muripoConsent.extend({
  title: z.string(), start_at: timestamp, end_at: timestamp, participant_count: z.number().int().nonnegative(),
  today: stage.nullable(), baseline,
});
export const draftInput = z.strictObject({
  kind: draftStyle.shape.kind.default("decline"), tone: draftStyle.shape.tone.default("polite"),
  template_only: z.boolean().default(false),
});
const judgement = {
  state: z.strictObject({
    today: stage, baseline,
    meeting: z.strictObject({
      start: z.iso.time({ precision: -1 }), minutes: z.number().int().min(1).max(1440), participants: context.shape.participant_count,
    }),
  }),
  timeoutMs: 8000,
  questions: {
    allow_generate: {
      instructions: "本人がこの会議への参加が難しいと申告した。過去の段階（古い順）と今日の余裕を比べ、連絡文を自動で下書きしてよいか。low は余裕が少ない側。欠測は補わない。",
      criteria: { yes: "今日の余裕と会議の負担から、下書きで支えるのが適切。", no: "自動の下書きが適切といえる材料が足りない。" },
    },
    decline_reasonable: {
      instructions: "本人の普段と今日の余裕、会議の時刻、長さ、人数から、この会議の辞退は妥当か。診断や参加の強制はしない。",
      criteria: { yes: "本人の申告に沿って辞退を相談するのが妥当。", no: "辞退が妥当と判断できない。" },
    },
  },
};

export async function makeMuripoDraft(
  db: Db, env: Env, groupId: string, meetingId: string, { kind, tone, template_only }: z.infer<typeof draftInput>,
) {
  async function read() {
    const row = one(await db.rpc("fm_group_muripo_context", {
      p_group_id: groupId, p_meeting_id: meetingId,
    }, z.array(context).max(1)));
    if (Date.parse(row.end_at) <= Date.now()) throw new HttpError(409, "meeting_ended");
    return { ...row, consent: currentConsents(row), enabled: env.MURIPO_SARASHINA_ENABLED === "true" };
  }
  const initial = await read();
  const empty = { source: "none", draft: null } as const;
  const unavailable = { ...empty, decision: "unavailable" } as const;
  if (!initial.consent.judge) return { ...unavailable, reason: "needs_judge_consent" };
  const { today, baseline, start_at, end_at, participant_count } = initial;
  // cause は判定できない理由の種類だけを返す。段階の中身や欠けた値は返さない。
  if (!today) return { ...unavailable, reason: "judge_unavailable", cause: "no_today_record" };
  const start = Date.parse(start_at);
  const choice = await askChoice(env, judgement, () => ({
    today, baseline, meeting: {
      start: localIso(start, env.TIME_ZONE).slice(11, 16),
      minutes: Math.ceil((Date.parse(end_at) - start) / 60_000), participants: participant_count,
    },
  }));
  if (!choice) return { ...unavailable, reason: "judge_unavailable", cause: "judge_failed" };
  if (choice.allow_generate !== "yes" || choice.decline_reasonable !== "yes") {
    return { ...empty, decision: "denied", reason: "denied" };
  }

  const changed = async () => JSON.stringify(await read()) !== JSON.stringify(initial);
  if (await changed()) return { ...unavailable, reason: "changed" };
  const style = { kind, tone };
  const fallback = (reason: "requested" | "disabled" | "not_configured" | "generation_failed") => ({
    decision: "allowed", source: "template", reason, draft: insertMeeting(template(style), initial.title),
  });
  if (template_only) return fallback("requested");
  if (!initial.enabled) return fallback("disabled");
  if (!initial.consent.generate) return { ...empty, decision: "allowed", reason: "needs_generate_consent" };
  if (!env.SARASHINA_API_KEY?.trim()) return fallback("not_configured");
  const draft = await composeMuripo(env, style);
  if (await changed()) return { ...unavailable, reason: "changed" };
  if (!draft) return fallback("generation_failed");
  return { decision: "allowed", source: "sarashina", reason: "ready", draft: insertMeeting(draft, initial.title) };
}
