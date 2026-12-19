import * as z from "zod/mini";
import { apiRequest, json, readJson } from "./api";
import { meetingPath } from "./meetings";

const consentPath = "/v1/groups/muripo/consents";
const versions = { judge: "muripo-jev-v1", generate: "muripo-sarashina-v1" };
const consents = z.strictObject({ judge: z.boolean(), generate: z.boolean() });
export type Consents = z.infer<typeof consents>;
export type Purpose = keyof Consents;
export type Kind = "decline" | "reschedule" | "async";
export type Tone = "polite" | "brief";

const empty = { source: z.literal("none"), draft: z.null() };
const generated = { decision: z.literal("allowed"), draft: z.string().check(z.minLength(1), z.maxLength(400)) };
const result = z.union([
  z.strictObject({ ...empty, decision: z.literal("denied"), reason: z.literal("denied") }),
  z.strictObject({ ...empty, decision: z.literal("unavailable"), reason: z.enum(["needs_judge_consent", "changed"]) }),
  z.strictObject({
    ...empty, decision: z.literal("unavailable"), reason: z.literal("judge_unavailable"),
    cause: z.optional(z.enum(["no_today_record", "judge_failed"])),
  }),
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
