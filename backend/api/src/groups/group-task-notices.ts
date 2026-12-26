import type { Context } from "hono";
import type { AppEnv } from "../auth";
import { provider } from "../connectors/connector";
import { configure, reconnect, taskNoticeService } from "../connectors/connector-service";
import { teamWebUrl } from "./group-http";
import { referenceTitle } from "./muripo-text";

export function notifyTaskRequest(c: Context<AppEnv>, groupId: string, requestId: string) {
  const { env } = c;
  const service = taskNoticeService(env);
  if (!service) return;
  const requestedBy = c.var.user.userId;
  const team = teamWebUrl(env, groupId);
  c.executionCtx.waitUntil(Promise.allSettled(provider.options.map(async name => {
    const connector = await configure(env, name);
    const [row] = await service.claim(groupId, requestId, requestedBy, name);
    if (!row?.channel_id || row.disabled) return;
    const title = referenceTitle(row.title, "タスク");
    const due = row.due_at ? "（期限 " + row.due_at + "）" : "";
    const text = "メンバー " + row.recipient + " さんへの担当依頼です。\n「" + title + "」" + due
      + (team ? "\n" + team + "/tasks" : "");
    try {
      await connector.post({ ...row, groupId }, row.channel_id, text, row.action_id,
        { kind: "task", reference: row.action_id, slackUserId: row.slack_user_id });
    } catch (error) {
      if (reconnect(error, name)) await service.disable(name, groupId, row.revision);
    }
  })));
}
