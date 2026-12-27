import { z } from "zod";
import type { Env } from "../env";
import { logUpstreamStatus } from "../upstream-log";

const CONVERSATIONS = "https://api.elevenlabs.io/v1/convai/conversations";
const PAGE_SIZE = 30;
const MAX_PAGES = 3;
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const TERMINAL = new Set(["done", "failed"]);

type VoiceEnv = Pick<Env, "ELEVENLABS_API_KEY" | "ELEVENLABS_AGENT_ID" | "ELEVENLABS_SUMMARY_AGENT_ID"
  | "ELEVENLABS_CALL_BRAIN_AGENT_ID" | "ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID">;
type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

const page = z.object({
  conversations: z.array(z.object({ conversation_id: z.string(), agent_id: z.string(), status: z.string() })),
  has_more: z.boolean(),
  next_cursor: z.string().nullish(),
});

function request(env: VoiceEnv, fetcher: Fetcher, url: string, method: "GET" | "DELETE"): Promise<Response> {
  // 転送先で鍵を渡さないよう、リダイレクトはたどらない。
  return fetcher(url, { method, headers: { "xi-api-key": env.ELEVENLABS_API_KEY }, redirect: "manual" });
}

/**
 * 通話の記録（文字起こしを含む）を ElevenLabs から消す。本文は読まない。
 * 消せなかったものは定期の掃除（sweepConversations）が拾う。
 */
export async function deleteConversation(env: VoiceEnv, conversationId: string, fetcher: Fetcher = (input, init) => fetch(input, init)): Promise<boolean> {
  if (!ID.test(conversationId)) return false;
  const response = await request(env, fetcher, `${CONVERSATIONS}/${encodeURIComponent(conversationId)}`, "DELETE")
    .catch(() => null);
  await response?.body?.cancel();
  const status = response?.status ?? 0;
  // 別の掃除が先に消していれば 404 になる。消えていることに変わりはない。
  if ([200, 204, 404].includes(status)) return true;
  logUpstreamStatus("ElevenLabs", "conversation", status);
  return false;
}

/**
 * このエージェントの終わった会話を古い順に集めてから消す。消しながら一覧をめくると順番がずれるので、先に集める。
 * 一覧には本文を含めない要求を出し、id・エージェント・状態だけを読む。
 */
async function collectConversations(env: VoiceEnv, fetcher: Fetcher, agentId: string, ids: Set<string>) {
  let cursor: string | null | undefined;
  for (let index = 0; index < MAX_PAGES; index++) {
    const url = new URL(CONVERSATIONS);
    url.searchParams.set("agent_id", agentId);
    url.searchParams.set("summary_mode", "exclude");
    url.searchParams.set("sort_direction", "asc");
    url.searchParams.set("page_size", String(PAGE_SIZE));
    if (cursor) url.searchParams.set("cursor", cursor);
    const response = await request(env, fetcher, url.toString(), "GET").catch(() => null);
    if (!response?.ok) {
      await response?.body?.cancel();
      logUpstreamStatus("ElevenLabs", "conversations", response?.status ?? 0);
      break;
    }
    const parsed = page.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
      logUpstreamStatus("ElevenLabs", "conversations", response.status);
      break;
    }
    for (const row of parsed.data.conversations) {
      // 一覧の絞り込みが効かなくても、別のエージェントの会話と、まだ続いている会話には触れない。
      if (row.agent_id === agentId && TERMINAL.has(row.status) && ID.test(row.conversation_id)) ids.add(row.conversation_id);
    }
    cursor = parsed.data.next_cursor;
    if (!parsed.data.has_more || !cursor) break;
  }
}

export async function sweepConversations(env: VoiceEnv, fetcher: Fetcher = (input, init) => fetch(input, init)): Promise<{ deleted: number; failed: number }> {
  const agents = new Set([env.ELEVENLABS_AGENT_ID, env.ELEVENLABS_SUMMARY_AGENT_ID,
    env.ELEVENLABS_CALL_BRAIN_AGENT_ID, env.ELEVENLABS_SHORT_CALL_BRAIN_AGENT_ID].map(value => value?.trim()));
  const ids = new Set<string>();
  for (const agent of agents) {
    if (agent && ID.test(agent)) await collectConversations(env, fetcher, agent, ids);
  }
  let deleted = 0;
  for (const id of ids) {
    if (await deleteConversation(env, id, fetcher)) deleted++;
  }
  return { deleted, failed: ids.size - deleted };
}
