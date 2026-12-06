import { createMiddleware } from "hono/factory";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { Db } from "./db";
import type { Env } from "./env";
import { HttpError } from "./http";

export interface AuthedUser {
  userId: string;
  accessToken: string;
}

export interface AppEnv {
  Bindings: Env;
  Variables: { user: AuthedUser; db: Db };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const jwksByUrl = new Map<string, JWTVerifyGetKey>();

function supabaseJwks(supabaseUrl: string): JWTVerifyGetKey {
  const url = `${supabaseUrl}/auth/v1/.well-known/jwks.json`;
  let keys = jwksByUrl.get(url);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(url));
    jwksByUrl.set(url, keys);
  }
  return keys;
}

export async function verifySupabaseJwt(
  token: string,
  options: { supabaseUrl: string; keys?: JWTVerifyGetKey },
): Promise<AuthedUser> {
  const keys = options.keys ?? supabaseJwks(options.supabaseUrl);
  const { payload } = await jwtVerify(token, keys, {
    issuer: `${options.supabaseUrl}/auth/v1`,
    audience: "authenticated",
    algorithms: ["ES256", "RS256"],
  }).catch(() => {
    throw new HttpError(401, "invalid_token");
  });
  if (payload.role !== "authenticated" || typeof payload.sub !== "string" || !UUID.test(payload.sub)) {
    throw new HttpError(401, "invalid_token");
  }
  if (payload.is_anonymous === true) throw new HttpError(403, "anonymous_not_allowed");
  return { userId: payload.sub.toLowerCase(), accessToken: token };
}

/** 本人のトークンを検証し、そのトークンのまま DB を読む。RLS が本人の行だけに絞る。 */
export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  const match = /^Bearer\s+(\S+)$/i.exec(c.req.header("Authorization") ?? "");
  const token = match?.[1];
  if (!token) throw new HttpError(401, "missing_token");
  const user = await verifySupabaseJwt(token, { supabaseUrl: c.env.SUPABASE_URL });
  c.set("user", user);
  c.set("db", new Db(c.env.SUPABASE_URL, c.env.SUPABASE_PUBLISHABLE_KEY, user.accessToken));
  await next();
});
