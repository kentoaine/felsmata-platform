import { Errors } from "@fivesheepco/cloudflare-apns2";

const connectorTables = ["fm_group_connector_connections"] as const;
const connectorRpcs = [
  "fm_group_role", "fm_group_connector_begin", "fm_group_connector_state_group", "fm_group_connector_complete",
  "fm_group_connector_set_channel", "fm_group_connector_disconnect", "fm_group_connector_target", "fm_group_connector_line_leave",
  "fm_group_notice", "fm_group_set_notice", "fm_group_notice_candidates", "fm_group_notice_begin",
  "fm_group_notice_send_begin", "fm_group_notice_finish",
  "fm_group_connector_disable", "fm_group_connector_send_begin", "fm_group_connector_send_finish",
  "fm_group_connector_slack_link", "fm_group_connector_slack_uninstall", "fm_group_connector_slack_action",
  "fm_group_connector_slack_linked", "fm_group_connector_slack_unlink", "fm_group_connector_slack_accept",
  "fm_group_connector_slack_event_targets",
  "fm_group_task_notice",
] as const;

const tables = [
  ...connectorTables,
  "fm_captures", "fm_tasks", "fm_task_steps", "fm_task_nodes", "fm_task_questions", "fm_categories", "fm_profiles", "fm_condition_daily",
  "fm_oura_tokens", "fm_calls", "fm_call_items", "fm_memories", "fm_mcp_grants",
  "fm_day_answers", "fm_context_items", "fm_memory_embeddings", "fm_query_embeddings", "fm_task_embeddings", "fm_task_memory_links",
  "fm_group_meetings", "fm_group_meeting_participants",
  "fm_action_history", "fm_placements", "fm_place_prompts", "fm_focus_sessions", "fm_day_assignments", "fm_notion_tokens", "fm_task_phases", "fm_task_kind_weights",
  "fm_group_groups", "fm_group_memberships", "fm_group_invites", "fm_group_tasks", "fm_group_task_types", "fm_group_task_assignments", "fm_group_task_links",
  "fm_group_task_requests",
] as const;
const rpcs = [
  ...connectorRpcs,
  "fm_read_day_proposal", "fm_save_day_proposal",
  "fm_save_capture", "fm_mcp_auth", "fm_mcp_tasks", "fm_mcp_add_task", "fm_mcp_proposal_context", "fm_mcp_propose_tasks",
  "fm_mcp_share_context", "fm_mcp_context_gaps", "fm_mcp_attach_preparation", "fm_answer_day_question", "fm_reply_context", "fm_save_ingestion",
  "fm_mcp_pairing_offer", "fm_mcp_issue_link", "fm_record_day_decision", "fm_mcp_schedule", "fm_mcp_preparation_target",
  "fm_set_preparation_request", "fm_mcp_requested_preparations", "fm_mcp_received_preparations",
  "fm_begin_introduction", "fm_read_introduction", "fm_decide_introduction", "fm_close_introduction",
  "fm_mcp_get_introduction", "fm_mcp_answer_introduction",
  "fm_oauth_register_client", "fm_oauth_client", "fm_oauth_begin", "fm_oauth_request", "fm_oauth_approve",
  "fm_oauth_deny", "fm_oauth_exchange", "fm_oauth_refresh", "fm_oauth_revoke",
  "fm_upsert_focus_session", "fm_task_actuals", "fm_complete_task", "fm_set_step_done", "fm_apply_call_items",
  "fm_replace_task_steps", "fm_replace_task_plan", "fm_apply_call_review",
  "fm_create_open_task", "fm_replace_task_tree", "fm_save_task_tree", "fm_edit_task_node", "fm_set_node_done",
  "fm_task_time_actuals", "fm_action_actuals", "fm_record_action_reaction", "fm_expire_action_reactions", "fm_finish_focus_session", "fm_set_focus_place",
  "fm_claim_embedding", "fm_finish_embedding", "fm_reserve_query_embeddings", "fm_claim_memory_rank",
  "fm_use_memories", "fm_reserve_mcp_embeddings",
  "fm_mcp_intake_memories",
  "fm_finish_memory_rank", "fm_related_task_memories", "fm_memory_search_status",
  "fm_group_issue_invite_link", "fm_group_invite_preview", "fm_group_issue_invite", "fm_group_set_join_approval",
  "fm_group_create", "fm_group_set_membership", "fm_group_approve_membership", "fm_group_accept_invite", "fm_group_assign_task",
  "fm_group_share_task", "fm_group_unshare_task", "fm_group_plan_task",
  "fm_group_request_options", "fm_group_request_task", "fm_group_resolve_task_request",
  "fm_group_distribution_history",
  "fm_group_save_meeting", "fm_group_muripo_context",
  "fm_group_condition_shares", "fm_group_set_share", "fm_group_hide_all_shares", "fm_group_my_shares",
] as const;

export type DbTable = typeof tables[number];
export type DbRpc = typeof rpcs[number];

type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed";

export function logPlacementFailure(event: PlacementFailure): void {
  console.warn(event);
}

const services = ["PostgREST", "ElevenLabs", "OpenAI", "Anthropic", "TypeSafe", "Sarashina", "APNs"] as const;
const resources = [
  ...tables, ...rpcs, "conversation_token", "conversation", "conversations", "chat_completions", "voip_push", "background_push", "alert_push",
  "decompose_context", "decompose_failed_read", "placement_history", "systemone", "messages", "embeddings",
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
  } else if (service === "APNs" && (resource === "voip_push" || resource === "background_push")) {
    const reason = apnsReason(error?.reason);
    if (reason !== undefined) identifiers.reason = reason;
  }
  const details = Object.keys(identifiers).length ? [identifiers] : [];
  console.error(service, resource, status, ...details);
}

const oauthRoutes = ["register", "authorize_get", "authorize_post", "token"] as const;
const oauthResults = ["registered", "page", "approved", "approved_again", "connected", "denied", "issued", "error"] as const;
const oauthErrors = [
  "slow_down", "invalid_client_metadata", "invalid_redirect_uri", "unknown_client_or_redirect", "invalid_request",
  "unsupported_response_type", "invalid_target", "invalid_scope", "bad_form", "expired", "busy", "bad_code", "locked",
  "invalid_client", "invalid_grant", "unsupported_grant_type", "server_error",
] as const;
const oauthGrantTypes = ["authorization_code", "refresh_token", "other"] as const;
const oauthClientKinds = ["registered", "document", "unknown"] as const;
const oauthSchemes = ["basic", "other"] as const;
const oauthGrantReasons = ["not_found", "reused", "expired", "client_mismatch", "redirect_mismatch", "pkce_mismatch"] as const;
const oauthFlags = ["client_id_in_form", "authorization_header", "resource_param", "offline_access"] as const;
const oauthCounts = ["redirect_uris_sent", "redirect_uris_accepted"] as const;

export type OauthRequestEntry = {
  route: typeof oauthRoutes[number];
  status: number;
  result: typeof oauthResults[number];
  error?: typeof oauthErrors[number];
  grant_type?: typeof oauthGrantTypes[number];
  client_kind?: typeof oauthClientKinds[number];
  authorization_scheme?: typeof oauthSchemes[number];
  invalid_grant_reason?: string;
  client_id_in_form?: boolean;
  authorization_header?: boolean;
  resource_param?: boolean;
  offline_access?: boolean;
  redirect_uris_sent?: number;
  redirect_uris_accepted?: number;
};

export function logOauthRequest(entry: OauthRequestEntry): void {
  const { status } = entry;
  if (!Number.isInteger(status) || status < 100 || status > 599) return;
  const word = (allowed: readonly string[], value: unknown): string => allowed.find((known) => known === value) ?? "unknown";
  const record: Record<string, string | number | boolean> = {
    event: "oauth_request", route: word(oauthRoutes, entry.route), status, result: word(oauthResults, entry.result),
  };
  if (entry.error !== undefined) record.error = word(oauthErrors, entry.error);
  if (record.error === "invalid_grant") record.invalid_grant_reason = word(oauthGrantReasons, entry.invalid_grant_reason);
  if (entry.grant_type !== undefined) record.grant_type = word(oauthGrantTypes, entry.grant_type);
  if (entry.client_kind !== undefined) record.client_kind = word(oauthClientKinds, entry.client_kind);
  if (entry.authorization_scheme !== undefined) record.authorization_scheme = word(oauthSchemes, entry.authorization_scheme);
  for (const field of oauthFlags) {
    const value: unknown = entry[field];
    if (value !== undefined) record[field] = value === true;
  }
  for (const field of oauthCounts) {
    const count = entry[field];
    if (count !== undefined && Number.isInteger(count) && count >= 0 && count <= 99) record[field] = count;
  }
  console.log(record);
}

export function logDayHarness(counts: number[], result: "verified" | "rejected" | "error", jev?: {
  calls: number; sameWork?: number; gate?: "candidate" | "confirm"; dayMode?: number; intervene?: number;
}): void {
  const checks: number[] = [];
  for (const count of counts) {
    if (checks.length === 4 || !Number.isSafeInteger(count) || count < 0) return;
    checks.push(count);
  }
  const outcome = result === "verified" || result === "rejected" ? result : "error";
  const probability = (p?: number) => p !== undefined && Number.isFinite(p) && p >= 0 && p <= 1 ? p : undefined;
  const metrics = jev && {
    calls: jev.calls === 1 ? 1 : 0, sameWork: probability(jev.sameWork), dayMode: probability(jev.dayMode),
    intervene: probability(jev.intervene), gate: jev.gate === "confirm" || jev.gate === "candidate" ? jev.gate : undefined,
  };
  console.log({ event: "day_harness_shadow", checks, outcome, ...(metrics && { jev: metrics }) });
}
