import type { z } from "zod";
import { HttpError } from "./http";

type Fetcher = (input: string, init: RequestInit) => Promise<Response>;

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

  async select<S extends z.ZodType>(table: string, query: string, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("GET", `${table}?${query}`));
  }

  async insert<S extends z.ZodType>(table: string, values: object, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("POST", `${table}?select=*`, values, "return=representation"));
  }

  async upsert<S extends z.ZodType>(table: string, onConflict: string, values: object, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send(
      "POST",
      `${table}?on_conflict=${onConflict}&select=*`,
      values,
      "return=representation,resolution=merge-duplicates",
    ));
  }

  async update<S extends z.ZodType>(table: string, filter: string, values: object, row: S): Promise<z.infer<S>[]> {
    return row.array().parse(await this.send("PATCH", `${table}?${filter}&select=*`, values, "return=representation"));
  }

  async remove(table: string, filter: string): Promise<void> {
    await this.send("DELETE", `${table}?${filter}`);
  }

  async rpc<S extends z.ZodType>(fn: string, args: object, result: S): Promise<z.infer<S>> {
    return result.parse(await this.send("POST", `rpc/${fn}`, args));
  }

  private async send(method: string, path: string, body?: object, prefer?: string): Promise<unknown> {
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
      const failure = await response.json().catch(() => null) as { code?: unknown } | null;
      console.error("db", method, path.split("?")[0], response.status, typeof failure?.code === "string" ? failure.code : "");
    }
    if (response.status === 401 || response.status === 403) throw new HttpError(403, "forbidden");
    if (response.status === 409) throw new HttpError(409, "conflict");
    if (!response.ok) throw new HttpError(502, "database_error");
    if (response.status === 204) return [];
    return response.json();
  }
}
