import { zValidator } from "@hono/zod-validator";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { introductionInstructions, introductionPrompt } from "../agent-introduction";
import { requireUser, type AppEnv } from "../auth";
import { Db } from "../db";
import { validate } from "../group-http";
import { sha256Hex } from "../hash";
import { indexAfterSave, reserveMcpQueries } from "../memory-background";
import { SERVER_INSTRUCTIONS, toolList, toolReply } from "../mcp-tools";
import { runTool } from "../tool-run";
import { FULL_SCOPE, linkClient, MCP_PATH, newPairingCode, newSecret, resourceMetadataUrl, resourceUrl } from "../oauth";

/** 2026-07-28 からは要求ごとに版を名乗る（modern）。それより前は initialize で決める（legacy）。両方を受ける。 */
const MODERN_VERSIONS = ["2026-07-28"];
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
const SERVER_INFO = { name: "felsmata", title: "FELSMATA の作業予定とタスク", version: "2.2.0" };
const capabilities = { tools: {}, prompts: {} };
const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const LIST_TTL_MS = 3_600_000;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const HEADER_MISMATCH = -32020;
const UNSUPPORTED_VERSION = -32022;

type RpcId = string | number;

const message = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const toolCall = z.object({ name: z.string(), arguments: z.record(z.string(), z.unknown()).default({}) });
const issuedLink = z.union([
  z.object({ connectionId: z.uuid(), expiresAt: z.iso.datetime({ offset: true }) }),
  z.object({ error: z.literal("limit") }),
]);

function rpcError(c: Context<AppEnv>, id: RpcId | null, code: number, text: string, status: 200 | 400 | 403 | 404 = 200, data?: unknown) {
  return c.json({ jsonrpc: "2.0", id, error: { code, message: text, ...(data === undefined ? {} : { data }) } }, status);
}

function challenge(c: Context<AppEnv>, origin: string, error?: "invalid_token" | "insufficient_scope") {
  c.header("WWW-Authenticate",
    `Bearer resource_metadata="${resourceMetadataUrl(origin)}", scope="${FULL_SCOPE}"${error ? `, error="${error}"` : ""}`);
}

function unauthorized(c: Context<AppEnv>, origin: string, presented: boolean) {
  challenge(c, origin, presented ? "invalid_token" : undefined);
  return c.json({ error: presented ? "invalid_token" : "unauthorized" }, 401);
}

/** Mcp-Name は `=?base64?…?=` で包まれて届くことがある。 */
function headerValue(value: string | undefined): string | undefined {
  const wrapped = value === undefined ? null : /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value);
  if (!wrapped) return value;
  const bytes = Uint8Array.from(atob(wrapped[1] ?? ""), (char) => char.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export const mcp = new Hono<AppEnv>()
  .on(["GET", "DELETE"], MCP_PATH, (c) => c.body(null, 405, { Allow: "POST" }))
  .post(MCP_PATH, async (c) => {
    const { origin, searchParams } = new URL(c.req.url);
    const sentOrigin = c.req.header("Origin");
    if (sentOrigin !== undefined && sentOrigin !== origin) return rpcError(c, null, INVALID_REQUEST, "origin not allowed", 403);

    const authorization = c.req.header("Authorization");
    const keys = searchParams.getAll("k");
    const usingLink = authorization === undefined && keys.length > 0;
    const token = usingLink ? (keys.length === 1 ? keys[0] : undefined) : /^Bearer\s+(\S+)$/iu.exec(authorization ?? "")?.[1];
    if (usingLink) c.header("Cache-Control", "no-store");
    if (!token || !/^fma_[A-Za-z0-9_-]{43}$/u.test(token)) {
      return usingLink ? c.notFound() : unauthorized(c, origin, authorization !== undefined);
    }
    const tokenHash = await sha256Hex(token);
    const db = new Db(c.env.SUPABASE_URL, c.env.SUPABASE_PUBLISHABLE_KEY);
    if (!await db.rpc("fm_mcp_auth", { p_token_hash: tokenHash }, z.boolean())) {
      return usingLink ? c.notFound() : unauthorized(c, origin, true);
    }

    const body: unknown = await c.req.json().catch(() => undefined);
    if (body === undefined) return rpcError(c, null, PARSE_ERROR, "Parse error", 400);
    const parsed = message.safeParse(body);
    if (!parsed.success) return rpcError(c, null, INVALID_REQUEST, "Invalid Request", 400);
    const { id, method, params = {} } = parsed.data;
    if (method === undefined || id === undefined) return c.body(null, 202);

    const headerVersion = c.req.header("MCP-Protocol-Version");
    const meta = z.object({ [META_VERSION]: z.string() }).safeParse(params._meta);
    const modern = method !== "initialize" && meta.success;
    if (modern) {
      const requested = meta.data[META_VERSION];
      if (headerVersion !== requested) return rpcError(c, id, HEADER_MISMATCH, "MCP-Protocol-Version does not match _meta", 400);
      if (!MODERN_VERSIONS.includes(requested)) {
        return rpcError(c, id, UNSUPPORTED_VERSION, "Unsupported protocol version", 400, { supported: SUPPORTED_VERSIONS, requested });
      }
      if (c.req.header("Mcp-Method") !== method) return rpcError(c, id, HEADER_MISMATCH, "Mcp-Method does not match method", 400);
      if ((method === "tools/call" || method === "prompts/get") && headerValue(c.req.header("Mcp-Name")) !== params.name) {
        return rpcError(c, id, HEADER_MISMATCH, "Mcp-Name does not match params.name", 400);
      }
    } else if (method !== "initialize" && headerVersion !== undefined && !LEGACY_VERSIONS.includes(headerVersion)) {
      const status = MODERN_VERSIONS.includes(headerVersion) ? HEADER_MISMATCH : UNSUPPORTED_VERSION;
      return rpcError(c, id, status, "Unsupported protocol version", 400, { supported: SUPPORTED_VERSIONS, requested: headerVersion });
    }

    const reply = (result: Record<string, unknown>) => c.json({
      jsonrpc: "2.0", id,
      result: modern ? { resultType: "complete", ...result, _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO } } : result,
    });
    const cacheable = modern ? { ttlMs: LIST_TTL_MS, cacheScope: "private" } : {};
    const notFound = () => rpcError(c, id, METHOD_NOT_FOUND, "Method not found", modern ? 404 : 200);

    switch (method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : "";
        return reply({
          protocolVersion: LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0],
          capabilities,
          serverInfo: SERVER_INFO,
          instructions: SERVER_INSTRUCTIONS,
        });
      }
      case "ping":
        return modern ? notFound() : reply({});
      case "server/discover":
        return reply({
          supportedVersions: SUPPORTED_VERSIONS, capabilities, instructions: SERVER_INSTRUCTIONS, ...cacheable,
        });
      case "prompts/list":
        return reply({ prompts: [introductionPrompt], ...cacheable });
      case "prompts/get": {
        if (params.name !== introductionPrompt.name || !z.strictObject({}).optional().safeParse(params.arguments).success) {
          return rpcError(c, id, INVALID_PARAMS, "Invalid params");
        }
        return reply({
          description: introductionPrompt.description,
          messages: [{ role: "user", content: { type: "text", text: "FELSTUNING の初回の対話を始めてください。\n" + introductionInstructions } }],
        });
      }
      case "tools/list":
        return reply({ tools: toolList(), ...cacheable });
      case "tools/call": {
        const call = toolCall.safeParse(params);
        if (!call.success) return rpcError(c, id, INVALID_PARAMS, "Invalid params");
        const result = await runTool(call.data.name, call.data.arguments, {
          surface: "mcp", maxEffect: "write", db, tokenHash, env: c.env, reserveQueries: reserveMcpQueries(c.env, tokenHash),
          onCreated: taskId => { indexAfterSave(c, taskId); },
        });
        if (result.kind === "respond_to_model" && result.code === "unknown_tool") {
          return rpcError(c, id, INVALID_PARAMS, `Unknown tool: ${call.data.name}`);
        }
        if (result.kind === "blocked" && result.code === "insufficient_scope") {
          challenge(c, origin, "insufficient_scope");
          return rpcError(c, id, INVALID_REQUEST, "insufficient_scope: この操作には schedule と context の許可が必要です。FELSMATA につなぎ直して、本人に許可してもらってください。", 403);
        }
        return reply(toolReply(result));
      }
      default:
        return notFound();
    }
  })
  .get("/v1/mcp/connections", requireUser, async (c) => {
    const grants = await c.var.db.select(
      "fm_mcp_grants",
      `select=id,client_name,redirect_host,created_at,last_used_at,last_schedule_read_at,scope&scope=like.schedule*&revoked_at=is.null&order=created_at.desc`,
      z.object({
        id: z.uuid(), client_name: z.string(), redirect_host: z.string(), created_at: z.string(), last_used_at: z.string().nullable(),
        last_schedule_read_at: z.string().nullable(), scope: z.string(),
      }),
    );
    c.header("Cache-Control", "no-store");
    const connections = grants.map(({ scope, ...grant }) => {
      const canPrepare = scope === FULL_SCOPE;
      return { ...grant, can_prepare: canPrepare, can_queue_preparation: canPrepare, can_introduce: canPrepare };
    });
    return c.json({ serverUrl: resourceUrl(new URL(c.req.url).origin), connections });
  })
  .post("/v1/mcp/links", requireUser, validate("json", z.strictObject({ client: linkClient })), async (c) => {
    c.header("Cache-Control", "no-store");
    const key = newSecret("fma_");
    const link = await c.var.db.rpc("fm_mcp_issue_link", {
      p_client: c.req.valid("json").client, p_token_hash: await sha256Hex(key),
    }, issuedLink);
    if ("error" in link) return c.json({ error: "rate_limited" }, 429);
    const url = resourceUrl(new URL(c.req.url).origin) + "?k=" + key;
    return c.json({ ...link, url }, 201);
  })
  .post("/v1/mcp/pairing", requireUser, async (c) => {
    const code = newPairingCode();
    const expiresAt = await c.var.db.rpc("fm_mcp_pairing_offer", { p_code_hash: await sha256Hex(code) }, z.string());
    c.header("Cache-Control", "no-store");
    return c.json({ code: `${code.slice(0, 5)}-${code.slice(5)}`, expiresAt }, 201);
  })
  .delete("/v1/mcp/connections/:id", requireUser, zValidator("param", z.object({ id: z.uuid() })), async (c) => {
    await c.var.db.update("fm_mcp_grants", `id=eq.${c.req.valid("param").id}`, { revoked_at: new Date().toISOString() },
      z.object({ id: z.uuid() }));
    return c.body(null, 204);
  });
