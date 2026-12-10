import { Errors } from "@fivesheepco/cloudflare-apns2";

const tables = [
  "fm_captures", "fm_tasks", "fm_task_steps", "fm_categories", "fm_profiles", "fm_condition_daily",
  "fm_oura_tokens", "fm_calls", "fm_call_items", "fm_memories", "fm_mcp_grants", "fm_prep_requests",
  "fm_placements", "fm_notion_tokens",
  "fm_group_groups", "fm_group_memberships", "fm_group_invites", "fm_group_tasks", "fm_group_task_types", "fm_group_task_assignments",
  "fm_group_share_preferences",
] as const;
const rpcs = [
  "fm_save_capture", "fm_mcp_auth", "fm_mcp_tasks", "fm_mcp_condition", "fm_mcp_today", "fm_mcp_add_task",
  "fm_mcp_prep_claim", "fm_mcp_prep_complete", "fm_mcp_pairing_offer", "fm_queue_prep_requests",
  "fm_oauth_register_client", "fm_oauth_client", "fm_oauth_begin", "fm_oauth_request", "fm_oauth_approve",
  "fm_oauth_deny", "fm_oauth_exchange", "fm_oauth_refresh", "fm_oauth_revoke",
  "fm_upsert_focus_session", "fm_task_actuals", "fm_complete_task", "fm_set_step_done", "fm_record_placements", "fm_apply_call_items",
  "fm_replace_task_steps",
  "fm_group_issue_invite_link", "fm_group_invite_preview", "fm_group_issue_invite", "fm_group_set_join_approval",
  "fm_group_create", "fm_group_set_membership", "fm_group_approve_membership", "fm_group_accept_invite", "fm_group_assign_task",
  "fm_group_condition_shares", "fm_group_set_share", "fm_group_hide_all_shares",
] as const;

export type DbTable = typeof tables[number];
export type DbRpc = typeof rpcs[number];

type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed";

export function logPlacementFailure(event: PlacementFailure): void {
  console.warn(event);
}

const services = ["PostgREST", "ElevenLabs", "OpenAI", "APNs"] as const;
const resources = [
  ...tables, ...rpcs, "conversation_token", "conversation", "conversations", "chat_completions", "voip_push",
  "decompose_context", "decompose_failed_read",
] as const;

const errorKeys = ["code", "type"] as const;
type ErrorFields = Partial<Record<typeof errorKeys[number] | "reason", unknown>>;

export function apnsReason(value: unknown): string | undefined {
  if (typeof value !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(value)) return undefined;
  const reasons: string[] = [
    ...Object.values(Errors), "UnrelatedKeyIdInToken", "BadEnvironmentKeyIdInToken", "ExpiredToken",
    "NetworkError", "MissingApnsKey",
  ];
  return reasons.includes(value) ? value : undefined;
}

export function logUpstreamStatus(
  service: typeof services[number], name: typeof resources[number], status: number, error?: ErrorFields,
): void {
  if (!services.includes(service) || !Number.isInteger(status)) return;
  const resource = resources.find((known) => known === name) ?? "unknown";
  const identifiers: Partial<Record<keyof ErrorFields, string>> = {};
  if (service === "OpenAI" && resource === "chat_completions") {
    for (const key of errorKeys) {
      const value = error?.[key];
      if (typeof value === "string" && /^[a-zA-Z0-9_.-]+$/.test(value)) identifiers[key] = value.slice(0, 64);
    }
  } else if (service === "APNs" && resource === "voip_push") {
    const reason = apnsReason(error?.reason);
    if (reason !== undefined) identifiers.reason = reason;
  }
  const details = Object.keys(identifiers).length ? [identifiers] : [];
  console.error(service, resource, status, ...details);
}
