import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * SQL そのものの振る舞いは backend/supabase/tests/mcp_oauth.sql が確かめる。
 */
export const SUPABASE_URL = "https://example.supabase.co";
export const USER = "00000000-0000-4000-8000-00000000000a";
export const hash = (text: string) => createHash("sha256").update(text).digest("hex");

interface AuthRequest {
  clientId: string; clientName: string; redirectUri: string; challenge: string; state: string | null;
  attempts: number; userId?: string; codeHash?: string; codeExpiresAt?: number; grantId?: string; expiresAt: number;
}
interface Grant { id: string; userId: string; clientId: string; revoked: boolean }
interface Token { grantId: string; kind: "access" | "refresh"; expiresAt: number; used: boolean }
interface Prep {
  id: string; status: "pending" | "claimed" | "done" | "expired"; claimedGrant?: string;
  result?: string; links?: unknown; nextStep?: string | null;
}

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
  preps: Prep[] = [{ id: "5c1e3f1e-8c8e-4c1a-9a51-6c8a0f0b7a01", status: "pending" }];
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
    return grant;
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
          attempts: 0, expiresAt: Date.now() + 600_000,
        });
        return id;
      }
      case "fm_oauth_request": {
        const r = this.requests.get(text(args, "p_request").toLowerCase());
        return r && r.expiresAt > Date.now()
          ? { client_name: r.clientName, redirect_uri: r.redirectUri, remaining: Math.max(0, 5 - r.attempts) } : null;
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
        const grant = { id: crypto.randomUUID(), userId: r.userId, clientId: r.clientId, revoked: false };
        this.grants.set(grant.id, grant);
        r.grantId = grant.id;
        this.issue(grant.id, args, "p_refresh_hash");
        return { scope: "prep" };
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
        return { scope: "prep" };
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
    switch (name) {
      case "fm_mcp_tasks":
        return [{ id: "t1", title: "統計のレポート", goal: "考察を3段落", due_at: null, load: "normal", steps: [] }];
      case "fm_mcp_condition":
        return { day: args.p_day, level: "steady" };
      case "fm_mcp_today":
        return { date: args.p_day, level: "steady", blocks: [] };
      case "fm_mcp_add_task":
        return "6f0d3c2a-1b2c-4d3e-8f4a-5b6c7d8e9f00";
      case "fm_mcp_prep_claim":
        return this.preps.filter((prep) => prep.status === "pending").map((prep) => {
          prep.status = "claimed";
          prep.claimedGrant = grant.id;
          return { id: prep.id, task: { title: "統計のレポート" }, step: "先行研究を読む", about_the_person: [] };
        });
      case "fm_mcp_prep_complete": {
        const prep = this.preps.find((item) => item.id === args.p_id);
        if (!prep) return "not_found";
        if (prep.status !== "claimed") return prep.status === "done" ? "already_done" : prep.status;
        Object.assign(prep, {
          status: "done", result: args.p_summary, links: args.p_links,
          nextStep: typeof args.p_next_step === "string" && args.p_next_step !== "" ? args.p_next_step : null,
        });
        return "done";
      }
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
