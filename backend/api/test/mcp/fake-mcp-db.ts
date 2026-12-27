import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * SQL そのものの振る舞いは backend/supabase/tests/mcp_oauth.sql が確かめる。
 */
export const SUPABASE_URL = "https://example.supabase.co";
export const USER = "00000000-0000-4000-8000-00000000000a";
export const hash = (text: string) => createHash("sha256").update(text).digest("hex");

interface AuthRequest {
  clientId: string; clientName: string; redirectUri: string; challenge: string; state: string | null; scope: string;
  attempts: number; userId?: string; codeHash?: string; codeExpiresAt?: number; grantId?: string; expiresAt: number;
}
interface Grant { id: string; userId: string; clientId: string; revoked: boolean; scope: string }
interface Token { grantId: string; kind: "access" | "refresh"; expiresAt: number; used: boolean }

type Args = Record<string, unknown>;
const text = (args: Args, key: string) => {
  const value = args[key];
  if (typeof value !== "string") throw new Error(`missing ${key}`);
  return value;
};

export class FakeMcpDb {
  clients = new Map<string, { client_name: string; redirect_uris: string[] }>();
  pairing = new Map<string, { userId: string; expiresAt: number }>();
  requests = new Map<string, AuthRequest>();
  grants = new Map<string, Grant>();
  tokens = new Map<string, Token>();
  calls: { name: string; args: Args }[] = [];

  offerPairing(code: string, userId = USER) {
    this.pairing.set(hash(code), { userId, expiresAt: Date.now() + 600_000 });
  }

  expireCodes() {
    for (const request of this.requests.values()) request.codeExpiresAt = Date.now() - 1;
  }

  private grantFor(tokenHash: string): Grant | null {
    const token = this.tokens.get(tokenHash);
    const grant = token ? this.grants.get(token.grantId) : undefined;
    if (!token || !grant || token.kind !== "access" || token.expiresAt <= Date.now() || grant.revoked) return null;
    return ["schedule", "schedule context"].includes(grant.scope) ? grant : null;
  }

  private issue(grantId: string, args: Args, refreshKey: string) {
    this.tokens.set(text(args, "p_access_hash"), { grantId, kind: "access", expiresAt: Date.now() + 3_600_000, used: false });
    this.tokens.set(text(args, refreshKey), { grantId, kind: "refresh", expiresAt: Date.now() + 86_400_000, used: false });
  }

  rpc(name: string, args: Args): unknown {
    this.calls.push({ name, args });
    switch (name) {
      case "fm_oauth_register_client": {
        const uris = args.p_redirect_uris;
        this.clients.set(text(args, "p_client_id"), {
          client_name: text(args, "p_client_name"), redirect_uris: Array.isArray(uris) ? uris.map(String) : [],
        });
        return null;
      }
      case "fm_oauth_client":
        return this.clients.get(text(args, "p_client_id")) ?? null;
      case "fm_oauth_begin": {
        const id = crypto.randomUUID();
        this.requests.set(id, {
          clientId: text(args, "p_client_id"), clientName: text(args, "p_client_name"), redirectUri: text(args, "p_redirect_uri"),
          challenge: text(args, "p_challenge"), state: typeof args.p_state === "string" ? args.p_state : null,
          attempts: 0, expiresAt: Date.now() + 600_000, scope: text(args, "p_scope"),
        });
        return id;
      }
      case "fm_oauth_request": {
        const r = this.requests.get(text(args, "p_request").toLowerCase());
        return r && r.expiresAt > Date.now()
          ? { client_name: r.clientName, redirect_uri: r.redirectUri, scope: r.scope, remaining: Math.max(0, 5 - r.attempts) } : null;
      }
      case "fm_oauth_approve": {
        const r = this.requests.get(text(args, "p_request").toLowerCase());
        if (!r || r.expiresAt <= Date.now()) return { status: "expired" };
        if (r.attempts >= 5) return r.codeHash ? { status: "expired" } : { status: "locked", client_name: r.clientName };
        r.attempts += 1;
        const codeHash = text(args, "p_code_hash");
        if (r.codeHash) {
          if (r.codeHash !== codeHash) return { status: "expired" };
          if (r.grantId) {
            const grant = this.grants.get(r.grantId);
            return grant && !grant.revoked ? { status: "connected", client_name: r.clientName } : { status: "expired" };
          }
          if ((r.codeExpiresAt ?? 0) <= Date.now()) return { status: "expired" };
          return { status: "ok", redirect_uri: r.redirectUri, state: r.state, repeat: true };
        }
        const offer = this.pairing.get(text(args, "p_pairing_hash"));
        if (!offer || offer.expiresAt <= Date.now()) {
          return r.attempts >= 5 ? { status: "locked", client_name: r.clientName }
            : { status: "bad_code", client_name: r.clientName, remaining: 5 - r.attempts };
        }
        this.pairing.delete(text(args, "p_pairing_hash"));
        r.userId = offer.userId;
        r.codeHash = codeHash;
        r.codeExpiresAt = Date.now() + 120_000;
        return { status: "ok", redirect_uri: r.redirectUri, state: r.state, repeat: false };
      }
      case "fm_oauth_deny": {
        const id = text(args, "p_request").toLowerCase();
        const r = this.requests.get(id);
        if (!r || r.codeHash || r.expiresAt <= Date.now()) return null;
        this.requests.delete(id);
        return { redirect_uri: r.redirectUri, state: r.state };
      }
      case "fm_oauth_exchange": {
        const r = [...this.requests.values()].find((item) => item.codeHash === text(args, "p_code_hash"));
        if (!r?.userId) return { error: "invalid_grant", reason: "not_found" };
        if (r.grantId) {
          const used = this.grants.get(r.grantId);
          if (used) used.revoked = true;
          return { error: "invalid_grant", reason: "reused" };
        }
        let reason: string | undefined;
        if ((r.codeExpiresAt ?? 0) <= Date.now()) reason = "expired";
        else if (r.clientId !== args.p_client_id) reason = "client_mismatch";
        else if (r.redirectUri !== args.p_redirect_uri) reason = "redirect_mismatch";
        else if (r.challenge !== args.p_challenge) reason = "pkce_mismatch";
        if (reason) {
          r.codeExpiresAt = Date.now() - 1;
          return { error: "invalid_grant", reason };
        }
        const grant = { id: crypto.randomUUID(), userId: r.userId, clientId: r.clientId, revoked: false, scope: r.scope };
        this.grants.set(grant.id, grant);
        r.grantId = grant.id;
        this.issue(grant.id, args, "p_refresh_hash");
        return { scope: grant.scope };
      }
      case "fm_oauth_refresh": {
        const token = this.tokens.get(text(args, "p_refresh_hash"));
        const grant = token ? this.grants.get(token.grantId) : undefined;
        if (!token || !grant || token.kind !== "refresh" || grant.clientId !== args.p_client_id || grant.revoked) {
          return { error: "invalid_grant" };
        }
        if (token.used) {
          grant.revoked = true;
          return { error: "invalid_grant" };
        }
        token.used = true;
        this.issue(grant.id, args, "p_new_refresh_hash");
        return { scope: grant.scope };
      }
      case "fm_oauth_revoke": {
        const token = this.tokens.get(text(args, "p_token_hash"));
        const grant = token ? this.grants.get(token.grantId) : undefined;
        if (grant) grant.revoked = true;
        return null;
      }
      case "fm_mcp_auth":
        return this.grantFor(text(args, "p_token_hash")) !== null;
      default:
        return this.tool(name, args);
    }
  }

  private tool(name: string, args: Args): unknown {
    const grant = this.grantFor(text(args, "p_token_hash"));
    if (!grant) throw new Error("invalid mcp token");
    const id = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const item = { title: "統計のレポート", goal: "考察を3段落", updated_at: "2026-12-15T06:35:00+09:00", load: "normal" };
    const planned = "2026-12-16T09:00:00+09:00";
    const due = "2026-12-18T17:00:00+09:00";
    const serverTime = "2026-12-15T07:00:00.123456+09:00";
    switch (name) {
      case "fm_mcp_tasks":
        return args.p_updated_since === serverTime ? [] : [{
          ...item, id, planned_at: planned, due_at: due, steps: [{ title: "校正", minutes: 25, done: false, step_id: id }],
          nodes: [
            {
              id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", parent_id: null, title: "文章を整える", done_criteria: "誤字を確認した",
              is_action: false, position: 0, done: false, phase_key: "proof", kind: "other", easeToday: true, minutes: 10, ai_assist: "prep", after: [],
            },
            {
              id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", parent_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              title: "校正", done_criteria: null, is_action: true, position: 0, done: false,
              origin: "ai", minutes: 90, ai_assist: "prep", after: [], started_at: planned, axes: {}, reason_key: "internal",
              place: "work", minutes_source: "observed", prep_requested: true, received_at: planned, demand_emotional: 3,
            },
          ],
        }];
      case "fm_mcp_schedule": {
        const work = {
          ...item, task_id: id, due_at: due, eased: false, axes: {}, reason_key: "internal", category: "sample",
          external_id: id, kind: "other", phase: "作図", ready_by: planned,
        };
        const preparations = grant.scope === "schedule context" ? [{
          task_id: id, action_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", title: item.title,
          step: "校正", start: planned, requested: true, axes: {}, load: "heavy",
        }] : [];
        const base = { preparations, server_time: serverTime, plan_date: "2026-12-15", computed_at: item.updated_at, level: "steady", memories: [], wake_minutes: 480 };
        if (args.p_updated_since === serverTime) return {
          ...base, timed: [], by_day: [], deadlines: [],
          removed: [{ id: id + ":2026-12-17", task_id: id, reason: "rescheduled", updated_at: "2026-12-15T08:00:00+09:00", title: item.title }],
          server_time: "2026-12-15T12:00:00+09:00",
        };
        return {
          ...base, timed: [{ ...work, id: "planned:" + id, start: planned, end: null, step: "校正" }],
          by_day: [{ ...work, id: id + ":2026-12-17", date: "2026-12-17", action_count: 0, minutes: 15, next_step: "校正" }],
          deadlines: [{ ...work, id: "deadline:" + id, remaining_actions: 2, remaining_minutes: 55, next_step: "校正",
            outlook: "short", today_minutes: 40, shortage_minutes: 10, estimated: false }],
          removed: [],
        };
      }
      case "fm_mcp_add_task":
        return "6f0d3c2a-1b2c-4d3e-8f4a-5b6c7d8e9f00";
      default:
        throw new Error(`unknown rpc ${name}`);
    }
  }
}

/** Supabase への fetch はこの偽物に、それ以外は `others` に回す。 */
export function fakeFetch(db: FakeMcpDb, others: (url: string) => Response | null = () => null) {
  return (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : input.toString();
    const prefix = `${SUPABASE_URL}/rest/v1/rpc/`;
    if (!url.startsWith(prefix)) return Promise.resolve(others(url) ?? new Response(null, { status: 404 }));
    const args = z.record(z.string(), z.unknown()).parse(JSON.parse(typeof init?.body === "string" ? init.body : "{}"));
    try {
      return Promise.resolve(Response.json(db.rpc(url.slice(prefix.length), args)));
    } catch {
      return Promise.resolve(Response.json({ code: "28000" }, { status: 403 }));
    }
  };
}
