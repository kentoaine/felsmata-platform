const tables = [
  "fm_captures", "fm_tasks", "fm_task_steps", "fm_categories", "fm_profiles", "fm_condition_daily",
  "fm_oura_tokens", "fm_calls", "fm_call_items", "fm_memories", "fm_mcp_keys", "fm_prep_requests",
  "fm_placements", "fm_notion_tokens",
] as const;
const rpcs = [
  "fm_save_capture", "fm_mcp_tasks", "fm_mcp_condition", "fm_mcp_add_task", "fm_mcp_prep_requests", "fm_mcp_prep_done",
  "fm_upsert_focus_session", "fm_complete_task", "fm_set_step_done", "fm_record_placements", "fm_apply_call_items",
] as const;

export type DbTable = typeof tables[number];
export type DbRpc = typeof rpcs[number];

type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed";

export function logPlacementFailure(event: PlacementFailure): void {
  console.warn(event);
}

const services = ["PostgREST", "ElevenLabs", "OpenAI", "APNs"] as const;
const resources = [...tables, ...rpcs, "conversation_token", "conversation", "conversations", "chat_completions", "voip_push"] as const;

const errorKeys = ["code", "type"] as const;
type ErrorFields = Partial<Record<typeof errorKeys[number], unknown>>;

export function logUpstreamStatus(
  service: typeof services[number], name: typeof resources[number], status: number, error?: ErrorFields,
): void {
  if (!services.includes(service) || !Number.isInteger(status)) return;
  const resource = resources.find((known) => known === name) ?? "unknown";
  const identifiers: Partial<Record<typeof errorKeys[number], string>> = {};
  if (service === "OpenAI" && resource === "chat_completions") {
    for (const key of errorKeys) {
      const value = error?.[key];
      if (typeof value === "string" && /^[a-zA-Z0-9_.-]+$/.test(value)) identifiers[key] = value.slice(0, 64);
    }
  }
  const details = Object.keys(identifiers).length ? [identifiers] : [];
  console.error(service, resource, status, ...details);
}
