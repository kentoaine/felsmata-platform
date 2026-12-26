import { z } from "zod";
import { connectorFetch, ConnectorRateLimited, limitedMessage, type OAuthConnector } from "./connector";
import type { Env } from "../env";
import { HttpError } from "../http";

const api = "https://discord.com/api/v10";
const snowflake = z.string().regex(/^[0-9]{1,20}$/u);
const guild = z.object({ id: snowflake, name: z.string().min(1) });
const channels = z.array(z.object({
  type: z.number().int(), id: snowflake, name: z.string().nullish(), guild_id: snowflake.optional(),
}));
const oauthErrors = new Map([
  ["invalid_grant", "discord_code_expired"], ["invalid_client", "discord_app_misconfigured"],
  ["invalid_redirect_uri", "discord_redirect_mismatch"],
]);

async function discordRequest(url: string, init: RequestInit, operation: "oauth" | "bot" | "post" | "leave") {
  const response = await connectorFetch("discord", url, init, operation === "post");
  if (response.ok) return response;
  const error = z.object({ code: z.number().optional(), error: z.string().optional(), retry_after: z.number().optional() })
    .safeParse(await response.json().catch(() => null)).data;
  if (response.status === 429) {
    throw new ConnectorRateLimited("discord", error?.retry_after ?? Number(response.headers.get("Retry-After")));
  }
  if (operation === "oauth") {
    throw new HttpError(502, oauthErrors.get(error?.error ?? "") ?? "discord_request_failed");
  }
  const code = error?.code;
  if (operation === "leave" && response.status === 404 && code === 10004) return response;
  if (response.status === 401 || (response.status === 403 && (code === 50001 || code === 50013))
      || (response.status === 404 && (code === 10003 || code === 10004))) {
    throw new HttpError(409, "discord_reconnect_required");
  }
  throw new HttpError(502, "discord_request_failed");
}

export function discordConnector(env: Env): OAuthConnector {
  const { DISCORD_CLIENT_ID: id, DISCORD_CLIENT_SECRET: secret, DISCORD_BOT_TOKEN: token } = env;
  if (!id || !secret || !token) throw new HttpError(503, "discord_not_configured");
  const bot = { Authorization: `Bot ${token}` };
  return {
    provider: "discord",
    oauth: {
      callback: "/connectors/discord/callback",
      authorize(redirect, state) {
        const url = new URL("https://discord.com/oauth2/authorize");
        url.search = new URLSearchParams({
          client_id: id, scope: "bot", permissions: String((1 << 10) | (1 << 11)), response_type: "code",
          state, redirect_uri: redirect,
        }).toString();
        return url.href;
      },
      async exchange(code, redirect) {
        const response = await discordRequest("https://discord.com/api/oauth2/token", {
          method: "POST", headers: { Authorization: `Basic ${btoa(`${id}:${secret}`)}` },
          body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect }),
        }, "oauth");
        const grant = z.object({ guild }).safeParse(await response.json().catch(() => null));
        if (!grant.success) throw new HttpError(502, "discord_guild_missing");
        return { workspaceId: grant.data.guild.id, workspaceName: grant.data.guild.name };
      },
    },
    async channels(row) {
      const id = snowflake.parse(row.workspace_id);
      const response = await discordRequest(`${api}/guilds/${id}/channels`, { headers: bot }, "bot");
      return channels.parse(await response.json().catch(() => null))
        .flatMap(ch => ch.type === 0 && ch.name && (ch.guild_id === undefined || ch.guild_id === id)
          ? [{ id: ch.id, name: ch.name }] : []);
    },
    format: (name, text, footer = "") => limitedMessage(name, text + footer, 2000),
    async post(_row, channel, content) {
      await discordRequest(`${api}/channels/${snowflake.parse(channel)}/messages`, {
        method: "POST", headers: { ...bot, "Content-Type": "application/json" },
        body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      }, "post");
    },
    async disconnect(row) {
      try {
        await discordRequest(`${api}/users/@me/guilds/${snowflake.parse(row.workspace_id)}`, {
          method: "DELETE", headers: bot,
        }, "leave");
      } catch (error) {
        if (error instanceof ConnectorRateLimited) throw error;
        throw new HttpError(502, "discord_leave_failed");
      }
    },
  };
}
