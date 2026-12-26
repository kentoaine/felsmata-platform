import * as z from "zod/mini";
import { apiRequest, json, readJson } from "../api";
import { dayMs } from "../day";
import { meetingPath, meetingTimestamp } from "../meetings/meetings";
import { groupPath } from "../teams/teams";

const consentPath = "/v1/groups/muripo/consents";
const versions = { judge: "muripo-jev-v1", generate: "muripo-sarashina-v1" };
const consents = z.strictObject({ judge: z.boolean(), generate: z.boolean() });
export type Consents = z.infer<typeof consents>;
export type Purpose = keyof Consents;
const muripoKind = z.enum(["decline", "reschedule", "async"]);
export const selectedProposal = z.strictObject({ userId: z.string(), meetingId: z.uuid(), suggestion: muripoKind });
export type Kind = z.infer<typeof muripoKind>;
export type Tone = "polite" | "brief";
export const muripoPath = (groupId: string, meetingId: string) =>
  `/t/${encodeURIComponent(groupId)}/meetings/${encodeURIComponent(meetingId)}/muripo`;

const proposal = z.strictObject({
  meetingId: z.uuid(), title: z.string().check(z.regex(/^.{1,120}$/su), z.refine(title => !!title.trim())),
  startsAt: meetingTimestamp, endsAt: meetingTimestamp, suggestion: muripoKind,
  reason: z.enum(["capacity_low", "near_deadline", "week_heavy"]),
}).check(z.refine(({ startsAt, endsAt }) => {
  const duration = Date.parse(endsAt) - Date.parse(startsAt);
  return duration > 0 && duration <= dayMs;
}));
export type DeclineSuggestion = z.infer<typeof proposal>;
const proposals = z.array(z.catch(z.nullable(proposal), null));

export async function declineSuggestions(groupId: string, userId: string, signal: AbortSignal) {
  const request = apiRequest(`${groupPath(groupId)}/decline-suggestions`, { signal }, userId);
  return (await readJson(request, proposals)).filter(row => row !== null);
}

const empty = { source: z.literal("none"), draft: z.null() };
const generated = { decision: z.literal("allowed"), draft: z.string().check(z.minLength(1), z.maxLength(400)) };
const result = z.union([
  z.strictObject({ ...empty, decision: z.literal("denied"), reason: z.literal("denied") }),
  z.strictObject({ ...empty, decision: z.literal("unavailable"), reason: z.enum(["needs_judge_consent", "judge_unavailable", "changed"]) }),
  z.strictObject({ ...empty, decision: z.literal("allowed"), reason: z.literal("needs_generate_consent") }),
  z.strictObject({ ...generated, source: z.literal("sarashina"), reason: z.literal("ready") }),
  z.strictObject({ ...generated, source: z.literal("template"), reason: z.enum(["requested", "disabled", "not_configured", "generation_failed"]) }),
]);
export type DraftResult = z.infer<typeof result>;

export const muripoApi = {
  consents: () => readJson(apiRequest(consentPath), consents),
  setConsent(purpose: Purpose, enabled: boolean) {
    const body = enabled ? { purpose, enabled, version: versions[purpose] } : { purpose, enabled };
    return readJson(apiRequest(consentPath, json("PATCH", body)), consents);
  },
  draft(groupId: string, meetingId: string, kind: Kind, tone: Tone, templateOnly: boolean, signal: AbortSignal) {
    return readJson(apiRequest(`${meetingPath(groupId, meetingId)}/muripo/draft`, {
      ...json("POST", { kind, tone, template_only: templateOnly }), signal,
    }), result);
  },
};
export type MuripoApi = typeof muripoApi;
