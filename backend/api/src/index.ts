import { Hono, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "./auth";
import { sendConditionNotices } from "./groups/condition-notices";
import type { Env } from "./env";
import { butchinguWebOrigin, noStore } from "./groups/group-http";
import { HttpError } from "./http";
import { catchUpMemoryIndex } from "./memory/memory-background";
import { oauth } from "./mcp/oauth";
import { calls } from "./routes/calls";
import { callReview } from "./routes/call-review";
import { callBrain } from "./routes/call-brain";
import { callTools } from "./routes/call-tools";
import { context } from "./routes/context";
import { focusSessions } from "./routes/focus-sessions";
import { groupLoad } from "./routes/group-load";
import { groupMeetings } from "./routes/group-meetings";
import { consentPath, draftPath, groupMuripo } from "./routes/group-muripo";
import { groupMyTasks } from "./routes/group-my-tasks";
import { groupNotices } from "./routes/group-notices";
import { groups } from "./routes/groups";
import { groupConnectors, lineWebhook } from "./routes/group-connectors";
import { groupShares } from "./routes/group-shares";
import { groupSlack, slackLinkPath, slackWebhook } from "./routes/group-slack";
import { groupTasks } from "./routes/group-tasks";
import { ingestions } from "./routes/ingestions";
import { agentIntroductions } from "./routes/agent-introductions";
import { mcp } from "./routes/mcp";
import { memories } from "./routes/memories";
import { notion, notionCallback } from "./routes/notion";
import { oura } from "./routes/oura";
import { placeSuggestions } from "./routes/place-suggestions";
import { plan } from "./routes/plan";
import { reactions } from "./routes/reactions";
import { profile } from "./routes/profile";
import { schedule } from "./routes/schedule";
import { taskLinks } from "./routes/task-links";
import { taskCorrections } from "./routes/task-corrections";
import { tasks } from "./routes/tasks";
import { expireActionReactions } from "./connectors/connector-service";
import { sweepConversations } from "./calls/voice-cleanup";

export { CallScheduler } from "./calls/scheduling/scheduler";
export { CallBrain } from "./calls/brain/call-brain";

const groupApi = new Hono<AppEnv>()
  .route("/", groupLoad)
  .route("/", groupMeetings)
  .route("/", groupMuripo)
  .route("/", groupMyTasks)
  .route("/", groupShares)
  .route("/", groupNotices)
  .route("/", groupConnectors)
  .route("/", groupSlack)
  .route("/", groups)
  .route("/", groupTasks)
  .onError((error, c) => {
    if (error instanceof HTTPException && error.status === 400) return c.json({ error: "invalid_input" }, 400);
    throw error;
  });

/**
 * WEB には本人のデータのうち、個人タスクの追加に要る読み書きと、本人の今日の目安の読み取りだけを開く
 * （12-11 の決定 F）。パスごとに許す方法を決め、それ以外（PATCH・DELETE・/tasks/:id/*）は閉じたままにする。
 */
function ownDataForWeb(methods: string[]): MiddlewareHandler<AppEnv> {
  const allowed = cors({ origin: butchinguWebOrigin, allowHeaders: ["Authorization", "Content-Type"], allowMethods: methods });
  return (c, next) => {
    const { method } = c.req;
    const requested = method === "OPTIONS" ? c.req.header("Access-Control-Request-Method") : method;
    return requested !== undefined && methods.includes(requested) ? allowed(c, next) : next();
  };
}

const v1 = new Hono<AppEnv>()
  .use(`/groups${consentPath}`, noStore)
  .use(`/groups${draftPath}`, noStore)
  .use(`/groups${slackLinkPath}`, noStore)
  .use("/groups/*", cors({
    origin: butchinguWebOrigin,
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
  }))
  .use("/tasks", ownDataForWeb(["GET", "POST"]))
  .use("/tasks/estimate", ownDataForWeb(["POST"]))
  .use("/task-kinds", ownDataForWeb(["GET"]))
  .use("/condition/today", ownDataForWeb(["GET"]))
  .use(requireUser)
  .route("/groups", groupApi)
  .route("/", profile)
  .route("/", tasks)
  .route("/", taskLinks)
  .route("/", taskCorrections)
  .route("/", focusSessions)
  .route("/", plan)
  .route("/", reactions)
  .route("/", placeSuggestions)
  .route("/", calls)
  .route("/", callReview)
  .route("/", memories)
  .route("/", context)
  .route("/", agentIntroductions)
  .route("/", ingestions)
  .route("/", schedule)
  .route("/", oura)
  .route("/", notion);

export const app = new Hono<AppEnv>()
  .get("/health", (c) => c.json({ ok: true }))
  .route("/", oauth)
  .route("/", mcp)
  .route("/", notionCallback)
  .route("/", lineWebhook)
  .route("/slack", slackWebhook)
  .route("/", callBrain)
  .route("/", callTools)
  .route("/v1", v1)
  .onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.code }, error.status);
    if (error instanceof z.ZodError) return c.json({ error: "unexpected_data" }, 502);
    return c.json({ error: "internal_error" }, 500);
  });

export default {
  fetch: app.fetch,
  scheduled: (_controller, env, ctx) => {
    ctx.waitUntil(expireActionReactions(env));
    ctx.waitUntil(sweepConversations(env));
    ctx.waitUntil(sendConditionNotices(env));
    ctx.waitUntil(catchUpMemoryIndex(env));
  },
} satisfies ExportedHandler<Env>;
