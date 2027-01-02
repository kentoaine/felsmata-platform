import { z } from "zod";
import { HttpError } from "./http";
import { logUpstreamStatus, type DbRpc, type DbTable } from "./upstream-log";

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;
type Endpoint = ({ name: DbTable; query: string } | { name: DbRpc }) & { signal?: AbortSignal };
const PAGE_SIZE = 500;

/**
 * PostgREST への薄い窓口。
 * 利用者のトークン（MCP では公開キー）で呼ぶので、見える範囲は RLS と DB の関数が決める。
 * service role は connector-service.ts で許した RPC に限る。
 */
export class Db {
  constructor(
    private readonly supabaseUrl: string,
    private readonly publishableKey: string,
    private readonly bearer: string = publishableKey,
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
    private readonly failureLog: "upstream" | "oauth_request" = "upstream",
  ) {}

  async select<S extends z.ZodType>(table: DbTable, query: string, row: S, signal?: AbortSignal): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("GET", { name: table, query, signal }));
  }

  async selectAll<S extends z.ZodType>(table: DbTable, query: string, row: S, signal?: AbortSignal): Promise<z.infer<S>[]> {
    const result: z.infer<S>[] = [];
    for (;;) {
      const page = await this.select(table, `${query}&limit=${String(PAGE_SIZE)}&offset=${String(result.length)}`, row, signal);
      result.push(...page);
      if (page.length < PAGE_SIZE) return result;
    }
  }

  async insert<S extends z.ZodType>(table: DbTable, values: object, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("POST", { name: table, query: "select=*" }, values, "return=representation"));
  }

  async upsert<S extends z.ZodType>(
    table: DbTable, onConflict: string, values: object, row: S, columns = "*", signal?: AbortSignal,
  ): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send(
      "POST",
      { name: table, query: `on_conflict=${onConflict}&select=${columns}`, signal },
      values,
      "return=representation,resolution=merge-duplicates",
    ));
  }

  async update<S extends z.ZodType>(
    table: DbTable, filter: string, values: object, row: S, columns = "*", signal?: AbortSignal,
  ): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("PATCH", { name: table, query: `${filter}&select=${columns}`, signal }, values, "return=representation"));
  }

  async remove(table: DbTable, filter: string, returning?: "id" | "task_id"): Promise<void> {
    const query = returning ? `${filter}&select=${returning}` : filter;
    const rows = await this.send("DELETE", { name: table, query }, undefined, returning ? "return=representation" : undefined);
    if (returning && z.array(z.object({ [returning]: z.uuid() })).parse(rows).length === 0) throw new HttpError(404, "not_found");
  }

  async rpc<S extends z.ZodType>(fn: DbRpc, args: object, result: S, signal?: AbortSignal): Promise<z.infer<S>> {
    return result.parse(await this.send("POST", { name: fn, signal }, args));
  }

  private async send(method: string, endpoint: Endpoint, body?: object, prefer?: string): Promise<unknown> {
    const path = "query" in endpoint ? `${endpoint.name}?${endpoint.query}` : `rpc/${endpoint.name}`;
    const response = await this.fetcher(`${this.supabaseUrl}/rest/v1/${path}`, {
      method,
      ...(endpoint.signal ? { signal: endpoint.signal } : {}),
      headers: {
        apikey: this.publishableKey,
        Authorization: `Bearer ${this.bearer}`,
        "Content-Type": "application/json",
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      if (this.failureLog === "upstream") logUpstreamStatus("PostgREST", endpoint.name, response.status);
      if (response.status === 400 && (endpoint.name === "fm_edit_task_node" || endpoint.name === "fm_save_task_tree"
        || endpoint.name === "fm_replace_task_tree")) {
        const cycle = z.object({ code: z.literal("FML01") }).safeParse(await response.json().catch(() => null));
        if (cycle.success) throw new HttpError(409, "link_cycle");
      } else if (endpoint.name === "fm_group_plan_task") {
        const failure = z.object({ code: z.string() }).safeParse(await response.json().catch(() => null));
        if (failure.success && failure.data.code === "22023") throw new HttpError(400, "invalid_input");
        if (failure.success && failure.data.code === "54000") throw new HttpError(429, "rate_limited");
      } else if (endpoint.name.startsWith("fm_group_") && response.status === 400) {
        // PostgREST は既定の表に無い SQLSTATE を 400 で返す。FMC01 は承認していない同意の版で共有を始めようとしたとき、FMC02 は承認した版が許さない範囲を選んだとき。
        const failure = z.object({ code: z.enum(["23514", "FMC01", "FMC02"]) }).safeParse(await response.json().catch(() => null));
        if (failure.success && failure.data.code === "23514") throw new HttpError(400, "invalid_input");
        if (failure.success && failure.data.code === "FMC02") throw new HttpError(409, "share_scope_not_allowed");
        if (failure.success) throw new HttpError(409, "consent_version_not_approved");
      }
      if ((endpoint.name === "fm_group_accept_invite" || endpoint.name === "fm_group_invite_preview") && response.status === 403) {
        const failure = z.object({ message: z.enum(["invite expired", "invite revoked", "app required"]) }).safeParse(await response.json().catch(() => null));
        if (failure.success) throw new HttpError(403, failure.data.message.replace(" ", "_"));
      }
      // iOS は 401 をサインアウト扱いする。Worker のキー設定や上流の JWT 拒否で再サインインを促さないよう 502 を返す。
      if (response.status === 401) throw new HttpError(502, "database_unauthorized");
      if (response.status === 403) throw new HttpError(403, "forbidden");
      if (response.status === 409) throw new HttpError(409, "conflict");
      throw new HttpError(502, "database_error");
    }
    if (response.status === 204) return [];
    return response.json();
  }
}
