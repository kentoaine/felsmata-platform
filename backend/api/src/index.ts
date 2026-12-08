import { Hono } from "hono";
import { z } from "zod";
import { requireUser, type AppEnv } from "./auth";
import { HttpError } from "./http";
import { calls } from "./routes/calls";
import { focusSessions } from "./routes/focus-sessions";
import { mcp } from "./routes/mcp";
import { notion, notionCallback } from "./routes/notion";
import { oura } from "./routes/oura";
import { plan } from "./routes/plan";
import { profile } from "./routes/profile";
import { schedule } from "./routes/schedule";
import { tasks } from "./routes/tasks";

export { CallScheduler } from "./scheduler";

const v1 = new Hono<AppEnv>()
  .use(requireUser)
  .route("/", profile)
  .route("/", tasks)
  .route("/", focusSessions)
  .route("/", plan)
  .route("/", calls)
  .route("/", schedule)
  .route("/", oura)
  .route("/", notion);

const app = new Hono<AppEnv>()
  .get("/health", (c) => c.json({ ok: true }))
  .route("/", mcp)
  .route("/", notionCallback)
  .route("/v1", v1)
  .onError((error, c) => {
    if (error instanceof HttpError) return c.json({ error: error.code }, error.status);
    if (error instanceof z.ZodError) return c.json({ error: "unexpected_data" }, 502);
    return c.json({ error: "internal_error" }, 500);
  });

export default app;
