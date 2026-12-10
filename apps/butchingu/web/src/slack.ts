import * as z from "zod/mini";
import { apiRequest, readJson } from "./api";

const path = (groupId: string) => `/v1/groups/${encodeURIComponent(groupId)}/slack` as const;
const connection = z.union([
  z.object({ connected: z.literal(false) }),
  z.object({ workspace_name: z.string(), channel_name: z.nullable(z.string()), status: z.enum(["active", "reconnect_required"]) }),
]);
const channel = z.object({ id: z.string(), name: z.string() });
export type Connection = z.infer<typeof connection>;
export type Channel = z.infer<typeof channel>;

function json(method: string, body: object) {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export const slack = {
  connection(groupId: string) {
    return readJson(apiRequest(path(groupId)), connection);
  },
  async install(groupId: string) {
    const { url } = await readJson(apiRequest(`${path(groupId)}/install`, { method: "POST" }), z.object({ url: z.url() }));
    const target = new URL(url);
    if (target.origin !== "https://slack.com" || target.pathname !== "/oauth/v2/authorize") throw new Error("認可先が不明です。");
    return url;
  },
  complete(code: string, state: string) {
    return readJson(apiRequest("/v1/groups/slack/complete", json("POST", { code, state })), z.object({ group_id: z.uuid() }));
  },
  async channels(groupId: string) {
    return (await readJson(apiRequest(`${path(groupId)}/channels`), z.object({ channels: z.array(channel) }))).channels;
  },
  async setChannel(groupId: string, selected: Channel) {
    await apiRequest(`${path(groupId)}/channel`, json("PUT", { channel_id: selected.id, channel_name: selected.name }));
  },
  async disconnect(groupId: string) {
    await apiRequest(path(groupId), { method: "DELETE" });
  },
};
