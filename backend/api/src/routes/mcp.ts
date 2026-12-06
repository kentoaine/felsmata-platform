import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { requireUser, type AppEnv } from "../auth";
import { Db } from "../db";
import type { Env } from "../env";
import { HttpError } from "../http";

const PROTOCOL_VERSION = "2025-06-18";

const rpcRequest = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).default({}),
});

interface Tool {
  description: string;
  input: z.ZodObject;
  run: (db: Db, key: string, args: Record<string, unknown>) => Promise<unknown>;
}

const noInput = z.object({});
const addTaskInput = z.object({
  title: z.string().min(1).max(120).describe("タスクの名前"),
  due_at: z.iso.datetime({ offset: true }).optional().describe("締切。ISO 8601、オフセット付き"),
});
const claimInput = z.object({ agent: z.string().min(1).max(40).describe("依頼を引き受けるエージェントの名前") });
const doneInput = z.object({
  id: z.uuid(),
  result: z.string().min(1).max(4000).describe("集めた資料の場所と要点"),
});

const TOOLS: Record<string, Tool> = {
  list_tasks: {
    description: "本人が抱えているタスクと、25分ごとの一歩、ゴール、締切を返す。",
    input: noInput,
    run: (db, key) => db.rpc("fm_mcp_tasks", { p_key: key }, z.unknown()),
  },
  get_condition_level: {
    description: "今日の余裕の段階（low / steady / good）だけを返す。健康の数値は返さない。",
    input: noInput,
    run: (db, key) => db.rpc("fm_mcp_condition", { p_key: key }, z.unknown()),
  },
  add_task: {
    description: "本人の Inbox にタスクの候補を入れる。本人が確認するまで計画には入らない。",
    input: addTaskInput,
    run: (db, key, args) => {
      const input = addTaskInput.parse(args);
      return db.rpc("fm_mcp_add_task", { p_key: key, p_title: input.title, p_due_at: input.due_at ?? null }, z.unknown());
    },
  },
  claim_prep_requests: {
    description: "これから始まる作業の下ごしらえの依頼を受け取る。受け取った依頼は、作業の開始までに complete_prep_request で結果を返す。",
    input: claimInput,
    run: (db, key, args) => db.rpc("fm_mcp_prep_requests", { p_key: key, p_agent: claimInput.parse(args).agent }, z.unknown()),
  },
  complete_prep_request: {
    description: "下ごしらえの結果（集めた資料と要点）を返す。",
    input: doneInput,
    run: (db, key, args) => {
      const input = doneInput.parse(args);
      return db.rpc("fm_mcp_prep_done", { p_key: key, p_id: input.id, p_result: input.result }, z.unknown());
    },
  },
};

async function handle(env: Env, key: string, request: z.infer<typeof rpcRequest>): Promise<unknown> {
  switch (request.method) {
    case "initialize":
      return {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: "felsmata", version: "0.2.0" },
        instructions: "FELSMATA が握っているのは、本人のタスクと今日の余裕の段階。資料集めや下書きはあなたの側で行い、結果だけを返す。",
      };
    case "ping":
      return {};
    case "tools/list":
      return {
        tools: Object.entries(TOOLS).map(([name, tool]) => ({
          name, description: tool.description, inputSchema: z.toJSONSchema(tool.input),
        })),
      };
    case "tools/call": {
      const call = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) }).parse(request.params);
      const tool = TOOLS[call.name];
      if (!tool) throw new HttpError(404, "unknown_tool");
      const db = new Db(env.SUPABASE_URL, env.SUPABASE_PUBLISHABLE_KEY);
      const result = await tool.run(db, key, call.arguments);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    }
    default:
      throw new HttpError(404, "unknown_method");
  }
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

const keyRow = z.object({
  id: z.uuid(),
  label: z.string(),
  created_at: z.string(),
  last_used_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
});

export const mcp = new Hono<AppEnv>()
  .post("/mcp", async (c) => {
    const key = /^Bearer\s+(fm_[A-Za-z0-9]{40})$/.exec(c.req.header("Authorization") ?? "")?.[1];
    if (!key) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "接続キーが必要です" } }, 401);
    const parsed = rpcRequest.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } }, 400);
    const request = parsed.data;
    if (request.id === undefined) return c.body(null, 202);
    try {
      return c.json({ jsonrpc: "2.0", id: request.id, result: await handle(c.env, key, request) });
    } catch (error) {
      const message = error instanceof HttpError ? error.code : "invalid params";
      return c.json({ jsonrpc: "2.0", id: request.id, error: { code: -32602, message } });
    }
  })
  .get("/v1/mcp/keys", requireUser, async (c) => {
    const keys = await c.var.db.select("fm_mcp_keys", "select=*&revoked_at=is.null&order=created_at.desc", keyRow);
    return c.json({ keys });
  })
  .post("/v1/mcp/keys", requireUser, zValidator("json", z.object({ label: z.string().trim().min(1).max(40) })), async (c) => {
    const random = crypto.getRandomValues(new Uint8Array(30));
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const key = `fm_${[...random, ...crypto.getRandomValues(new Uint8Array(10))].map((byte) => alphabet[byte % alphabet.length]).join("")}`;
    const [row] = await c.var.db.insert("fm_mcp_keys", { label: c.req.valid("json").label, key_hash: await sha256Hex(key) }, keyRow);
    return c.json({ key, row, endpoint: new URL("/mcp", c.req.url).toString() }, 201);
  })
  .delete("/v1/mcp/keys/:id", requireUser, zValidator("param", z.object({ id: z.uuid() })), async (c) => {
    await c.var.db.update("fm_mcp_keys", `id=eq.${c.req.valid("param").id}`, { revoked_at: new Date().toISOString() }, keyRow);
    return c.body(null, 204);
  });
