import { z } from "zod";
import { target, type Connector, type Installation, type Provider } from "./connector";
import { Db } from "../db";
import { discordConnector } from "./discord";
import type { Env } from "../env";
import { HttpError } from "../http";
import { lineConnector } from "./line";
import { intakeMemories } from "../memory/memory-matching";
import { embeddingJob, rankingJob } from "../memory/memory-ranking";
import { noticeDecision, type NoticeKey, type NoticeResult } from "../groups/notice";
import { EMBEDDING_MODEL } from "../ai/sarashina";
import { revokedSlackTargets, slackConnector, slackEventTargets, slackResult, slackUserId, type SlackAction } from "./slack";

type Channel = { revision: number; id: string; name: string };
const noticeTarget = z.strictObject({ ...target.shape, display_name: z.string() });
const taskNotice = z.strictObject({
  ...target.shape, title: z.string().min(1), due_at: z.iso.date().nullable(), recipient: z.string().regex(/^[0-9a-f]{8}$/u),
  slack_user_id: slackUserId.nullable(), action_id: z.uuid(),
});
const noticeArgs = ({ group_id, user_id, day }: NoticeKey) => ({ p_group_id: group_id, p_user_id: user_id, p_day: day });
type IntroductionTurn = { p_token_hash: string; p_id: string; p_question: string; p_follow_up: number; p_digest: string };
type MemoryScope = { userId?: string; taskId?: string };
const memoryArgs = (scope: MemoryScope) => ({ p_user_id: scope.userId ?? null, p_task_id: scope.taskId ?? null });

function serviceDb(env: Env) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!key) return;
  const db = new Db(env.SUPABASE_URL, key);
  const disable = (name: Provider, groupId: string, revision: number) =>
    db.rpc("fm_group_connector_disable", { p_group_id: groupId, p_provider: name, p_revision: revision },
      z.unknown(), AbortSignal.timeout(5000));
  return {
    expireReactions: () => db.rpc("fm_expire_action_reactions", {}, z.unknown(), AbortSignal.timeout(5000)),
    introduction: {
      prepare: (turn: IntroductionTurn) =>
        db.rpc("fm_mcp_get_introduction", turn, z.unknown(), AbortSignal.timeout(5000)),
      answer: (turn: IntroductionTurn, items: object[], dropped: { invalid: number; duplicate: number }, queries?: object) =>
        db.rpc("fm_mcp_answer_introduction", {
          ...turn, p_items: items, p_dropped: dropped, p_queries: queries ?? null,
        }, z.unknown(), AbortSignal.timeout(5000)),
    },
    memory: {
      claimEmbedding: (scope: MemoryScope, signal: AbortSignal) =>
        db.rpc("fm_claim_embedding", memoryArgs(scope), embeddingJob.nullable(), signal),
      finishEmbedding: (ticket: string, embedding: number[] | null, signal: AbortSignal) =>
        db.rpc("fm_finish_embedding", { p_ticket: ticket, p_model: EMBEDDING_MODEL,
          p_embedding: embedding && JSON.stringify(embedding) }, z.boolean(), signal),
      readIntake: (tokenHash: string, signal: AbortSignal) =>
        db.rpc("fm_mcp_intake_memories", { p_token_hash: tokenHash }, intakeMemories.nullable(), signal),
      reserveQueries: (tokenHash: string, count: number, signal: AbortSignal) =>
        db.rpc("fm_reserve_mcp_embeddings", { p_count: count, p_token_hash: tokenHash },
          z.object({ count: z.int().min(1).max(count), display_name: z.string() }).nullable(), signal),
      claimRank: (scope: MemoryScope, signal: AbortSignal) =>
        db.rpc("fm_claim_memory_rank", memoryArgs(scope), rankingJob.nullable(), signal),
      finishRank: (ticket: string, scores: number[], signal: AbortSignal) =>
        db.rpc("fm_finish_memory_rank", { p_ticket: ticket, p_scores: scores }, z.boolean(), signal),
    },
    connector: (name: Provider) => ({
      target: async (groupId: string) => {
        const [row] = await db.rpc("fm_group_connector_target", { p_group_id: groupId, p_provider: name }, target.array());
        return row ? { ...row, groupId } : null;
      },
      disable: (groupId: string, revision: number) => disable(name, groupId, revision),
      complete: (userId: string | null, hash: string, installed: Installation) =>
        db.rpc("fm_group_connector_complete", {
          p_provider: name, p_user_id: userId, p_state_hash: hash, p_workspace_id: installed.workspaceId,
          p_workspace_name: installed.workspaceName, p_bot_user_id: installed.botUserId ?? null,
          p_token_cipher: installed.cipher ?? null, p_event_at: installed.eventAt ?? null,
        }, z.uuid().nullable()),
      setChannel: async (userId: string, groupId: string, channel: Channel) => {
        await db.rpc("fm_group_connector_set_channel", { p_provider: name, p_user_id: userId, p_group_id: groupId,
          p_revision: channel.revision, p_channel_id: channel.id, p_channel_name: channel.name }, z.unknown());
      },
      lineLeave: async (workspaceId: string, eventAt: string) => {
        await db.rpc("fm_group_connector_line_leave", { p_workspace_id: workspaceId, p_event_at: eventAt }, z.unknown());
      },
    }),
    slack: {
      async uninstall(workspaceId: string, eventId: string, botUserIds: string[] | null) {
        const event = { p_workspace_id: workspaceId, p_event_id: eventId };
        const targets = await db.rpc("fm_group_connector_slack_event_targets", { ...event, p_bot_user_ids: botUserIds },
          slackEventTargets.nullable(), AbortSignal.timeout(2300));
        if (!targets) return;
        const revoked = await revokedSlackTargets(env, workspaceId, targets);
        await db.rpc("fm_group_connector_slack_uninstall", { ...event, p_revoked: revoked }, z.unknown(), AbortSignal.timeout(2300));
      },
      accept: (workspaceId: string, userId: string, codeHash: string) =>
        db.rpc("fm_group_connector_slack_accept", {
          p_workspace_id: workspaceId, p_slack_user_id: userId, p_code_hash: codeHash,
        }, z.enum(["linked", "invalid", "limited"]), AbortSignal.timeout(2300)),
      act: (input: SlackAction) =>
        db.rpc("fm_group_connector_slack_action", {
          p_workspace_id: input.workspaceId, p_channel_id: input.channelId, p_slack_user_id: input.userId,
          p_action: input.action, p_reference: input.action === "command" ? null : input.reference,
          p_action_at: input.action === "command" ? null : input.actionAt,
        }, slackResult, AbortSignal.timeout(2300)),
    },
    taskNotices: {
      disable,
      claim: (groupId: string, requestId: string, requestedBy: string, name: Provider) =>
        db.rpc("fm_group_task_notice", {
          p_group_id: groupId, p_request_id: requestId, p_requested_by: requestedBy, p_provider: name,
        }, taskNotice.array().max(1), AbortSignal.timeout(5000)),
    },
    notices: {
      disable,
      candidates: (day: string) =>
        db.rpc("fm_group_notice_candidates", { p_day: day }, z.array(z.unknown()), AbortSignal.timeout(5000)),
      begin: (key: NoticeKey) =>
        db.rpc("fm_group_notice_begin", noticeArgs(key), noticeDecision.array().max(1), AbortSignal.timeout(5000)),
      prepare: (key: NoticeKey, name: Provider, revision: number, factsRevision: string) =>
        db.rpc("fm_group_notice_send_begin", { ...noticeArgs(key), p_provider: name,
          p_revision: revision, p_facts_revision: factsRevision }, noticeTarget.array().max(1), AbortSignal.timeout(5000)),
      finish: (key: NoticeKey, name: Provider | null, result: NoticeResult) =>
        db.rpc("fm_group_notice_finish", { ...noticeArgs(key), p_provider: name, p_result: result },
          z.unknown(), AbortSignal.timeout(5000)),
    },
  };
}

export function connectorService(env: Env, name: Provider) {
  const service = serviceDb(env);
  if (!service) throw new HttpError(503, `${name}_not_configured`);
  return service.connector(name);
}

export function slackService(env: Env) {
  const service = serviceDb(env);
  if (!service) throw new HttpError(503, "slack_not_configured");
  return service.slack;
}

export async function expireActionReactions(env: Env) {
  await serviceDb(env)?.expireReactions();
}

export function noticeService(env: Env) {
  return serviceDb(env)?.notices;
}

export function taskNoticeService(env: Env) {
  return serviceDb(env)?.taskNotices;
}

export function introductionService(env: Env) {
  return serviceDb(env)?.introduction;
}

export function memoryService(env: Env) {
  return serviceDb(env)?.memory;
}

export async function configure(env: Env, name: Provider): Promise<Connector> {
  switch (name) {
    case "slack": return slackConnector(env);
    case "discord": return discordConnector(env);
    case "line": return lineConnector(env);
  }
}

export function reconnect(error: unknown, name: Provider) {
  return error instanceof HttpError && error.code === `${name}_reconnect_required`;
}
