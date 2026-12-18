import * as z from "zod/mini";
import { apiErrorCode, apiRequest, json, readJson } from "./api";
import { callbackPaths, type OAuthProvider } from "./connector-callback";

export const providers = ["slack", "discord", "line"] as const;
const provider = z.enum(providers);
export type Provider = z.infer<typeof provider>;
export const labels = { slack: "Slack", discord: "Discord", line: "LINE" };

const path = (groupId: string) => `/v1/groups/${encodeURIComponent(groupId)}/connectors` as const;
const connection = z.union([
  z.object({ provider, connected: z.literal(false), status: z.enum(["disconnected", "not_configured"]) }),
  z.object({ provider, connected: z.literal(true), workspace_name: z.string(), channel_name: z.nullable(z.string()),
    revision: z.number(), status: z.enum(["active", "reconnect_required"]) }),
]);
const channelList = z.object({
  channels: z.array(z.object({ id: z.string(), name: z.string() })), revision: z.number(), selected_id: z.nullable(z.string()),
});
const pairing = z.object({ phrase: z.string(), friend_url: z.url(), expires_at: z.string() });
export type Connection = z.infer<typeof connection>;
export type ChannelList = z.infer<typeof channelList>;
export type Pairing = z.infer<typeof pairing>;
const authorization = {
  slack: "https://slack.com/oauth/v2/authorize",
  discord: "https://discord.com/oauth2/authorize",
};

export const connectors = {
  list(groupId: string) {
    return readJson(apiRequest(path(groupId)), z.object({ owner: z.boolean(), connectors: z.array(connection) }));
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
