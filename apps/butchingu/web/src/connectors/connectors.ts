import * as z from "zod/mini";
import { ApiError, apiErrorCode, apiRequest, json, readJson } from "../api";
import { callbackPaths, type OAuthProvider } from "../auth/connector-callback";
import type { Kind } from "../muripo/muripo";
import { groupPath } from "../teams/teams";

export const providers = ["slack", "discord", "line"] as const;
const provider = z.enum(providers);
export type Provider = z.infer<typeof provider>;
export const labels = { slack: "Slack", discord: "Discord", line: "LINE" };
export const connectionStates = {
  disconnected: "未接続", active: "接続済み", reconnect_required: "再接続が必要", not_configured: "サーバー未設定",
};
export function channelLabel(name: Provider, channel: string | null) {
  return channel ? (name === "line" ? channel : "#" + channel) : "未設定";
}

const path = (groupId: string) => `${groupPath(groupId)}/connectors` as const;
const slackLinkPath = (groupId: string) => `${groupPath(groupId)}/slack/link` as const;
const slackLink = z.strictObject({ linked: z.boolean() });
const slackCode = z.strictObject({ code: z.string().check(z.regex(/^\S+$/u)), expires_at: z.iso.datetime({ offset: true }) });
const destination = z.object({ channel_name: z.nullable(z.string()), revision: z.int().check(z.positive()) });
const connection = z.union([
  z.object({ provider, connected: z.literal(false), status: z.enum(["disconnected", "not_configured"]) }),
  z.object({ provider, connected: z.literal(true), workspace_name: z.string(), ...destination.shape,
    status: z.enum(["active", "reconnect_required"]) }),
]);
const limit = z.int().check(z.nonnegative());
const listing = z.object({
  owner: z.boolean(),
  connectors: z.array(connection).check(z.length(providers.length), z.refine(rows =>
    providers.every(name => rows.some(row => row.provider === name)))),
  message_limits: z.optional(z.object({ slack: limit, discord: limit, line: limit })),
});
const sendError = z.object({
  error: z.string(), destination: z.optional(z.nullable(destination)), retry_after: z.optional(z.number()),
});
const channelList = z.object({
  channels: z.array(z.object({ id: z.string(), name: z.string() })), revision: z.number(), selected_id: z.nullable(z.string()),
});
const pairing = z.object({ phrase: z.string(), friend_url: z.url(), expires_at: z.string() });
export type Connection = z.infer<typeof connection>;
export type MessageTarget = Extract<Connection, { connected: true }> & { status: "active"; channel_name: string };
export type MeetingMessage = { sendId: string; meetingId: string; kind: Kind; text: string };
export type SlackCode = z.infer<typeof slackCode>;
export type SendResult =
  | { status: "sent" }
  | { status: "unknown"; final: boolean }
  | { status: "changed"; current: Connection }
  | { status: "waiting"; until: number; final: boolean }
  | { status: "failed" | "retry"; message: string };
export type ChannelList = z.infer<typeof channelList>;
export type Pairing = z.infer<typeof pairing>;
const authorization = {
  slack: "https://slack.com/oauth/v2/authorize",
  discord: "https://discord.com/oauth2/authorize",
};

export const connectors = {
  async getSlackLink(groupId: string, userId: string) {
    const response = await apiRequest(slackLinkPath(groupId), { cache: "no-store" }, userId);
    if (response.status !== 200) throw new Error("Slack の本人連携を確認できませんでした。");
    return slackLink.parse(await response.json());
  },
  async issueSlackCode(groupId: string, userId: string) {
    const response = await apiRequest(slackLinkPath(groupId), { method: "POST" }, userId);
    if (response.status !== 200) throw new Error("連携コードを発行できませんでした。");
    return slackCode.parse(await response.json());
  },
  async unlinkSlack(groupId: string, userId: string) {
    const response = await apiRequest(slackLinkPath(groupId), { method: "DELETE" }, userId);
    if (response.status !== 204) throw new Error("Slack の本人連携を確認できませんでした。");
  },
  list(groupId: string, include?: "message_limits") {
    return readJson(apiRequest(`${path(groupId)}${include ? "?include=" + include : ""}`), listing);
  },
  async send(groupId: string, target: MessageTarget, message: MeetingMessage, userId: string): Promise<SendResult> {
    const { provider, revision } = target;
    const uncertain = { status: "unknown", final: false } as const;
    try {
      const response = await apiRequest(`${path(groupId)}/${provider}/messages`, json("POST", { ...message, revision }), userId);
      return response.status === 204 ? { status: "sent" } : uncertain;
    } catch (failure) {
      if (!(failure instanceof ApiError)) return uncertain;
      const { response } = failure;
      const data = sendError.safeParse(await response.json().catch(() => null)).data;
      const code = data?.error;
      if (response.status === 409 && data?.error === `${provider}_destination_changed`) {
        return { status: "changed", current: data.destination
          ? { ...target, ...data.destination } : { provider, connected: false, status: "disconnected" } };
      }
      if (code === `${provider}_reconnect_required`) return { status: "changed", current: { ...target, status: "reconnect_required" } };
      if (code === `${provider}_not_configured`) return { status: "changed", current: { provider, connected: false, status: "not_configured" } };
      if (response.status === 429 && code !== "line_monthly_limit") {
        const seconds = data?.retry_after ?? Number(response.headers.get("Retry-After"));
        const wait = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60;
        return { status: "waiting", until: Date.now() + wait * 1000, final: code === `${provider}_rate_limited` };
      }
      if (response.status === 401) return { status: "retry", message: "ログインし直してください。" };
      if (response.status === 403) return { status: "retry", message: "チームの状態と参加権限を owner に確認してください。" };
      if (code === `${provider}_delivery_unknown`) return { status: "unknown", final: true };
      if (code === `${provider}_request_failed`) {
        return { status: "failed", message: `${labels[provider]} に送れませんでした。owner に投稿先と Bot の権限を確認してもらってください。` };
      }
      if (!code || code === `${provider}_send_in_progress`
          || (response.status >= 500 && code !== `${provider}_unavailable` && code !== "invalid_slack_token")) return uncertain;
      return { status: response.status === 400 ? "retry" : "failed", message: connectorProblem(provider, code) };
    }
  },
  async read(groupId: string, name: Provider, signal?: AbortSignal) {
    const current = await readJson(apiRequest(`${path(groupId)}/${name}`, { signal }), connection);
    if (current.provider !== name) throw new Error("接続先を確認できません。");
    return current;
  },
  async install(groupId: string, name: Provider) {
    const response = apiRequest(`${path(groupId)}/${name}/install`, { method: "POST" });
    if (name === "line") {
      const data = await readJson(response, pairing);
      const target = new URL(data.friend_url);
      if (target.origin !== "https://line.me" || !/^\/R\/ti\/p\/%40[a-zA-Z0-9._-]+$/u.test(target.pathname)
          || !Number.isFinite(Date.parse(data.expires_at))) throw new Error("LINE の設定を確認できません。");
      return data;
    }
    const { url } = await readJson(response, z.object({ url: z.url() }));
    const target = new URL(url);
    if (target.origin + target.pathname !== authorization[name]) throw new Error("認可先が不明です。");
    return url;
  },
  complete(name: OAuthProvider, code: string, state: string) {
    return readJson(apiRequest(`/v1/groups/connectors/${name}/complete`, json("POST", { code, state })), z.object({ group_id: z.uuid() }));
  },
  channels(groupId: string, name: OAuthProvider) {
    return readJson(apiRequest(`${path(groupId)}/${name}/channels`), channelList);
  },
  async setChannel(groupId: string, name: OAuthProvider, id: string, revision: number) {
    await apiRequest(`${path(groupId)}/${name}/channel`, json("PUT", { channel_id: id, revision }));
  },
  async disconnect(groupId: string, name: Provider, revision: number) {
    try {
      await apiRequest(`${path(groupId)}/${name}?revision=${revision}`, { method: "DELETE" });
      return "";
    } catch (error) {
      const code = await apiErrorCode(error);
      if (name === "discord" && (code === "discord_leave_failed" || code === "discord_rate_limited")) {
        return connectorProblem(name, "discord_leave_failed");
      }
      throw error;
    }
  },
};

export function connectorProblem(provider: Provider, code: string | null) {
  const label = labels[provider];
  switch (code) {
    case "slack_redirect_mismatch":
    case "discord_redirect_mismatch": {
      const name = code === "slack_redirect_mismatch" ? "slack" : "discord";
      const setting = name === "slack" ? "OAuth & Permissions の Redirect URLs" : "OAuth2 の Redirects";
      return `管理者が ${labels[name]} の ${setting} に ${window.location.origin}${callbackPaths[name]} を登録してください。`;
    }
    case "invalid_origin": return "いつも使うブッチングのアドレスから開き直してください。";
    case "forbidden": return "チームの owner がコネクタから操作してください。";
    case "conflict": return "接続が変わりました。最新の投稿先を確認してください。";
    case "invalid_slack_token": return "管理者が Slack の暗号化鍵を確認してください。";
    case "slack_identity_mismatch": return "owner が Slack のワークスペースを確認し、もう一度追加してください。";
    case "discord_guild_missing": return "管理者が Discord の Bot 設定で Requires OAuth2 Code Grant を有効にしてください。";
    case "discord_leave_failed": return "接続を解除しました。Discord の管理者が Bot の退出を確認してください。";
    case "line_monthly_limit": return "LINE の月間通数を確認し、管理者が利用枠を見直してください。";
    case "line_pairing_required": return "owner が新しい合言葉で投稿先をつないでください。";
    case "message_too_long": return "表示名と会議情報を含めると上限を超えます。文面を短くしてください。";
    case "rate_limited":
    case `${provider}_rate_limited`: return "操作が続きました。少し待ってからお試しください。";
    case `${provider}_not_configured`: return `管理者がサーバーに ${label} の接続設定を追加してください。`;
    case `${provider}_app_misconfigured`: return `管理者が ${label} のアプリ ID とサーバーの設定を照合してください。`;
    case `${provider}_code_expired`: return `${label} の許可が切れました。owner がもう一度追加してください。`;
    case `${provider}_reconnect_required`: return `owner が ${label} の Bot の権限を確認し、再接続してください。`;
    case `${provider}_unavailable`: return `${label} に届きませんでした。少し待ってからお試しください。`;
    case `${provider}_delivery_unknown`: return `送信結果が不明です。再送の前に ${label} の投稿先を確認してください。`;
    case `invalid_${provider}_channel`: return "候補を読み直し、Bot が参加できるチャンネルを選んでください。";
    default: return `${label} の操作を完了できませんでした。接続の状態を確認してください。`;
  }
}
