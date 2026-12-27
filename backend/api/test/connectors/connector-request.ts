import { expect, vi } from "vitest";
import { z } from "zod";
import { env, fakeDb, request, web } from "../groups/group-request";

export const groupId = crypto.randomUUID();
export const list = `/v1/groups/${groupId}/connectors`;
export const discord = list + "/discord";
export const line = list + "/line";
export const chat = "C" + "a".repeat(32);
export const guild = { id: "123456", name: "Server" };
export const expiration = new Date(Date.now() + 600000).toISOString();
export const credentials = {
  DISCORD_CLIENT_ID: "client", DISCORD_CLIENT_SECRET: "client-fixture", DISCORD_BOT_TOKEN: "bot-fixture",
  LINE_CHANNEL_SECRET: "channel-fixture", LINE_CHANNEL_ACCESS_TOKEN: "access-fixture", LINE_BOT_BASIC_ID: "@example",
  SUPABASE_SERVICE_ROLE_KEY: "service-fixture", BUTCHINGU_WEB_ORIGINS: web,
};
export const target = { workspace_id: guild.id, channel_id: "789", token_cipher: null, revision: 3, disabled: false };
export const sending = { result: "send", channel_name: "sample", revision: 3, disabled: false };
export const send = (method: string, path: string, body?: object, extra: object = {}) =>
  request(method, path, body, { bindings: { ...credentials, ...extra }, origin: web });

export function mockConnector(rows: Record<string, unknown> = {}, ...responses: Response[]) {
  const db = fakeDb(new Map(Object.entries({
    "rpc/fm_group_role": "owner", "rpc/fm_group_connector_begin": expiration,
    "rpc/fm_group_connector_state_group": groupId, "rpc/fm_group_connector_disconnect": true,
    "rpc/fm_group_connector_send_begin": [sending], "rpc/fm_group_connector_send_finish": null,
    fm_profiles: [], fm_group_connector_connections: [], ...rows,
  })));
  const dbFetch = fetch;
  const service = vi.fn((url: URL, init: RequestInit) => {
    expect(new Headers(init.headers).get("apikey")).toBe(credentials.SUPABASE_SERVICE_ROLE_KEY);
    const name = url.pathname.split("/").at(-1);
    if (name === "fm_group_connector_target") return Response.json(rows.target ?? [target]);
    if (name === "fm_group_connector_complete") return Response.json("complete" in rows ? rows.complete : groupId);
    return new Response(null, { status: 204 });
  });
  const provider = vi.fn((url: URL, init: RequestInit) => {
    expect(["https://discord.com", "https://api.line.me"]).toContain(url.origin);
    expect(init.redirect).toBe("manual");
    const response = responses.shift();
    return response ? Promise.resolve(response) : Promise.reject(new Error("Timeout"));
  });
  vi.stubGlobal("fetch", (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.origin !== env.SUPABASE_URL) return provider(url, init);
    if (new Headers(init.headers).get("Authorization") === `Bearer ${credentials.SUPABASE_SERVICE_ROLE_KEY}`) {
      return Promise.resolve(service(url, init));
    }
    return dbFetch(input, init);
  });
  return { db, service, provider };
}

type Calls = { mock: { calls: [URL, RequestInit][] } };
export function bodyOf(calls: Calls, suffix: string) {
  const body = calls.mock.calls.find(([url]) => url.pathname.endsWith(suffix))?.[1].body;
  if (typeof body !== "string") throw new Error("missing request");
  return z.record(z.string(), z.unknown()).parse(JSON.parse(body));
}
