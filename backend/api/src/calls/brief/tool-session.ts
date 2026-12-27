import type { FreeWindow } from "@felsmata/rhythm";
import type { ToolMaterial, ToolRequest } from "./tools";

export interface ToolSource {
  material: ToolMaterial;
  accessToken: string;
  consent: boolean;
}

interface SealedSource {
  iv: Uint8Array;
  data: ArrayBuffer;
}

export interface ToolSession {
  source: SealedSource;
  refs: string[];
  busy: FreeWindow[];
  requests: Map<string, number>;
}

const encoder = new TextEncoder();

async function toolKey(token: string) {
  const raw = await crypto.subtle.digest("SHA-256", encoder.encode(token));
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function parameters(callId: string, iv: Uint8Array) {
  return { name: "AES-GCM", iv, additionalData: encoder.encode("call-tools:" + callId) };
}

export async function sealTools(token: string, callId: string, source: ToolSource): Promise<ToolSession> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(parameters(callId, iv), await toolKey(token), encoder.encode(JSON.stringify(source)));
  return { source: { iv, data }, refs: source.material.tasks.map(t => t.ref), busy: [], requests: new Map() };
}

export async function openTools(token: string, callId: string, source: SealedSource): Promise<ToolSource> {
  const data = await crypto.subtle.decrypt(parameters(callId, source.iv), await toolKey(token), source.data);
  return JSON.parse(new TextDecoder().decode(data)) as ToolSource;
}

export function recordRequest(tools: ToolSession, request: ToolRequest, elapsed: number) {
  if (request.name === "task_detail" || !tools.refs.includes(request.task)) return elapsed;
  const key = JSON.stringify(request);
  const previous = tools.requests.get(key);
  if (previous !== undefined) return previous;
  for (const span of request.busy) {
    if (tools.busy.some(other => other.start === span.start && other.end === span.end)) continue;
    if (tools.busy.length >= 60) return;
    tools.busy.push(span);
    tools.requests.clear();
  }
  if (tools.requests.size >= 64) return;
  tools.requests.set(key, elapsed);
  return elapsed;
}
