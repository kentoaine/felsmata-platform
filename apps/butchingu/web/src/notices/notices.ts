import * as z from "zod/mini";
import { ApiError, apiRequest, json, readJson } from "../api";
import { providers } from "../connectors/connectors";
import { groupPath } from "../teams/teams";

const destination = z.strictObject({
  provider: z.enum(providers), revision: z.int().check(z.positive()),
  workspace_name: z.string().check(z.minLength(1)), channel_name: z.string().check(z.minLength(1)),
});
const settings = z.strictObject({
  status: z.enum(["off", "enabled", "destination_changed", "consent_required"]),
  scope: z.enum(["hidden", "overall", "axes"]),
  preview_id: z.string().check(z.regex(/^[a-f0-9]{64}$/u)), preview: z.string().check(z.minLength(1)),
  destinations: z.array(destination).check(z.refine(rows => new Set(rows.map(row => row.provider)).size === rows.length)),
});
const conflict = z.strictObject({ error: z.literal("notice_changed"), current: settings });
export type Notice = z.infer<typeof settings>;

export const getNotice = (groupId: string) => readJson(apiRequest(`${groupPath(groupId)}/notice`), settings);

export async function saveNotice(groupId: string, confirmed: Notice | null) {
  const body = confirmed ? {
    enabled: true, preview_id: confirmed.preview_id, notice_version: "notice-v1", judge_version: "notice-jev-v1",
    targets: Object.fromEntries(confirmed.destinations.map(row => [row.provider, row.revision])),
  } : { enabled: false };
  try {
    const current = await readJson(apiRequest(`${groupPath(groupId)}/notice`, json("PUT", body)), settings);
    return { current, changed: false };
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    const { current } = conflict.parse(await error.response.json());
    return { current, changed: true };
  }
}
