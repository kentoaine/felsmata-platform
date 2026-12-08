import type { z } from "zod";
import { HttpError } from "./http";
import { logUpstreamStatus, type DbRpc, type DbTable } from "./upstream-log";

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;
type Endpoint = { name: DbTable; query: string } | { name: DbRpc };

/**
 * PostgREST への薄い窓口。サービスキーは持たない。
 * 利用者のトークン（MCP では公開キー）で呼ぶので、見える範囲は RLS と DB の関数が決める。
 */
export class Db {
  constructor(
    private readonly supabaseUrl: string,
    private readonly publishableKey: string,
    private readonly bearer: string = publishableKey,
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
  ) {}

  async select<S extends z.ZodType>(table: DbTable, query: string, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("GET", { name: table, query }));
  }

  async insert<S extends z.ZodType>(table: DbTable, values: object, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("POST", { name: table, query: "select=*" }, values, "return=representation"));
  }

  async upsert<S extends z.ZodType>(table: DbTable, onConflict: string, values: object, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send(
      "POST",
      { name: table, query: `on_conflict=${onConflict}&select=*` },
      values,
      "return=representation,resolution=merge-duplicates",
    ));
  }

  async update<S extends z.ZodType>(table: DbTable, filter: string, values: object, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("PATCH", { name: table, query: `${filter}&select=*` }, values, "return=representation"));
  }

  async remove(table: DbTable, filter: string): Promise<void> {
    await this.send("DELETE", { name: table, query: filter });
  }

  async rpc<S extends z.ZodType>(fn: DbRpc, args: object, result: S): Promise<z.infer<S>> {
    return result.parse(await this.send("POST", { name: fn }, args));
  }

  private async send(method: string, endpoint: Endpoint, body?: object, prefer?: string): Promise<unknown> {
    const path = "query" in endpoint ? `${endpoint.name}?${endpoint.query}` : `rpc/${endpoint.name}`;
    const response = await this.fetcher(`${this.supabaseUrl}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: this.publishableKey,
        Authorization: `Bearer ${this.bearer}`,
        "Content-Type": "application/json",
        ...(prefer ? { Prefer: prefer } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok) {
      logUpstreamStatus("PostgREST", endpoint.name, response.status);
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
