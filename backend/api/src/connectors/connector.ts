import { z } from "zod";
import { HttpError } from "../http";

export const provider = z.enum(["slack", "discord", "line"]);
export type Provider = z.infer<typeof provider>;
export const target = z.object({
  workspace_id: z.string().min(1), channel_id: z.string().nullable(), token_cipher: z.string().nullable(),
  revision: z.number().int().positive(), disabled: z.boolean(),
});
export type Target = z.infer<typeof target> & { groupId: string };
export type Installation = {
  workspaceId: string; workspaceName: string; botUserId?: string; cipher?: string; eventAt?: string;
};
export type Channel = { id: string; name: string };

type OAuth = {
  callback: string;
  authorize: (redirect: string, state: string) => string;
  exchange: (code: string, redirect: string, groupId: string) => Promise<Installation>;
};
type Pairing = { phrase: string; hash: string; friendUrl: string };
export type MessageActions =
  | { kind: "meeting"; reference: string }
  | { kind: "task"; reference: string; slackUserId: string | null };
type Delivery = {
  format: (name: string, text: string, footer?: string) => string;
  post: (row: Target, channel: string, text: string, sendId: string, actions?: MessageActions) => Promise<void>;
};
export type OAuthConnector = Delivery & {
  provider: "slack" | "discord";
  oauth: OAuth;
  channels: (row: Target) => Promise<Channel[]>;
  disconnectWithoutTarget?: boolean;
  disconnect: (row: Target) => Promise<void>;
};
export type ChatConnector = Delivery & {
  provider: "line";
  pair: () => Promise<Pairing>;
};
export type Connector = OAuthConnector | ChatConnector;

export function randomConnectorCode() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
}

export function memberMessage(displayName: string, text: string) {
  return `${displayName.trim() || "メンバー"} さんからの連絡（ブッチングから送信）\n${text}`;
}

export function limitedMessage(name: string, text: string, limit: number) {
  const content = memberMessage(name, text);
  if (content.length > limit) throw new HttpError(400, "message_too_long");
  return content;
}

export class ConnectorRateLimited extends HttpError {
  readonly retryAfter: number;
  constructor(name: Provider, seconds: number) {
    super(429, `${name}_rate_limited`);
    this.retryAfter = Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : 60;
  }
}

/** 送信中のタイムアウトと上流の 5xx は届いたか分からない。転送（3xx）は追わない。どれも自動再送しない。 */
export async function connectorFetch(name: Provider, url: string, init: RequestInit, posting = false) {
  const unavailable = () => new HttpError(502, posting ? `${name}_delivery_unknown` : `${name}_unavailable`);
  const response = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(10000) })
    .catch(() => { throw unavailable(); });
  if (response.status >= 500 || (response.status >= 300 && response.status < 400)) throw unavailable();
  return response;
}
