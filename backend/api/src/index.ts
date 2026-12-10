import { Hono, type Context, type MiddlewareHandler } from "hono";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import { z } from "zod";
import { requireUser, type AppEnv } from "./auth";
import type { Env } from "./env";
import { HttpError } from "./http";
import { oauth } from "./oauth";
import { calls } from "./routes/calls";
import { focusSessions } from "./routes/focus-sessions";
import { groups } from "./routes/groups";
import { groupShares } from "./routes/group-shares";
import { groupTasks } from "./routes/group-tasks";
import { mcp } from "./routes/mcp";
import { memories } from "./routes/memories";
import { notion, notionCallback } from "./routes/notion";
import { oura } from "./routes/oura";
import { plan } from "./routes/plan";
import { profile } from "./routes/profile";
import { schedule } from "./routes/schedule";
import { tasks } from "./routes/tasks";
import { sweepConversations } from "./voice-cleanup";

export { CallScheduler } from "./scheduler";

// `/shares` は groupParam（UUID だけを通す）の `/:groupId` より先に登録する。
const groupApi = new Hono<AppEnv>().route("/", groupShares).route("/", groups).route("/", groupTasks).onError((error, c) => {
  if (error instanceof HTTPException && error.status === 400) return c.json({ error: "invalid_input" }, 400);
  throw error;
});

/** ブッチングの WEB として登録した https の Origin だけを許す（BUTCHINGU_WEB_ORIGINS、カンマ区切り）。 */
function butchinguWebOrigin(origin: string, c: Context<AppEnv>): string | null {
  if (!origin.startsWith("https://")) return null;
  const allowed = c.env.BUTCHINGU_WEB_ORIGINS?.split(",").some((entry) => entry.trim() === origin);
  return allowed ? origin : null;
}

const ownTasksReadCors = cors({ origin: butchinguWebOrigin, allowHeaders: ["Authorization"], allowMethods: ["GET"] });

/** WEB には本人のタスクの読み取り（GET とそのプリフライト）だけを開き、書き込みは iOS だけに残す。 */
const ownTasksRead: MiddlewareHandler<AppEnv> = (c, next) => {
  const { method } = c.req;
  const isRead = method === "GET" || (method === "OPTIONS" && c.req.header("Access-Control-Request-Method") === "GET");
  return isRead ? ownTasksReadCors(c, next) : next();
};

const v1 = new Hono<AppEnv>()
  .use("/groups/*", cors({
    origin: butchinguWebOrigin,
    allowHeaders: ["Authorization", "Content-Type"],
    allowMethods: ["GET", "POST", "PATCH", "DELETE"],
  }))
  .use("/tasks", ownTasksRead)
  .use(requireUser)
  .route("/groups", groupApi)
  .route("/", profile)
  .route("/", tasks)
  .route("/", focusSessions)
  .route("/", plan)
  .route("/", calls)
  .route("/", memories)
  .route("/", schedule)
  .route("/", oura)
  .route("/", notion);

export const app = new Hono<AppEnv>()
  .get("/health", (c) => c.json({ ok: true }))
  .route("/", oauth)
  .route("/", mcp)
  .route("/", notionCallback)
  .route("/v1", v1)
  .onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.code }, error.status);
    if (error instanceof z.ZodError) return c.json({ error: "unexpected_data" }, 502);
    return c.json({ error: "internal_error" }, 500);
  });

/** 定期実行では、通話の記録を ElevenLabs に残さないよう、終わった会話を消す（wrangler.toml の triggers）。 */
export default {
  fetch: app.fetch,
  scheduled: (_controller, env, ctx) => {
    ctx.waitUntil(sweepConversations(env));
  },
} satisfies ExportedHandler<Env>;
