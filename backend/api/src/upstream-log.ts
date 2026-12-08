const tables = [
  "fm_captures", "fm_tasks", "fm_task_steps", "fm_categories", "fm_profiles", "fm_condition_daily",
  "fm_oura_tokens", "fm_calls", "fm_call_items", "fm_memories", "fm_mcp_keys", "fm_prep_requests",
  "fm_placements",
] as const;
const rpcs = [
  "fm_save_capture", "fm_mcp_tasks", "fm_mcp_condition", "fm_mcp_add_task", "fm_mcp_prep_requests", "fm_mcp_prep_done",
  "fm_upsert_focus_session", "fm_complete_task", "fm_set_step_done", "fm_record_placements",
] as const;

export type DbTable = typeof tables[number];
export type DbRpc = typeof rpcs[number];

type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed";

export function logPlacementFailure(event: PlacementFailure): void {
  console.warn(event);
}

const services = ["PostgREST", "ElevenLabs", "OpenAI", "APNs"] as const;
const resources = [...tables, ...rpcs, "conversation_token", "conversation", "chat_completions", "voip_push"] as const;

export function logUpstreamStatus(service: typeof services[number], name: typeof resources[number], status: number): void {
  if (!services.includes(service) || !Number.isInteger(status)) return;
  const resource = resources.find((known) => known === name) ?? "unknown";
  console.error(service, resource, status);
}
