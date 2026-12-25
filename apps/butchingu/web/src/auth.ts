import "./slack-link";
import { returnedFromConnector } from "./connector-callback";
import { createClient, type SupportedStorage, type User } from "@supabase/supabase-js";

function httpBase(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  if (["https:", "http:"].includes(url.protocol)) return url.href.replace(/\/+$/, "");
}

const supabaseUrl = httpBase(import.meta.env.VITE_SUPABASE_URL);
const rawKey: unknown = import.meta.env.VITE_SUPABASE_ANON_KEY;
const anonKey = typeof rawKey === "string" ? rawKey.trim() : "";
export const apiBase = httpBase(import.meta.env.VITE_API_BASE_URL);
export const calendarCallbackPath = "/calendar/callback";

function withoutProviderTokens(value: string) {
  if (!value.includes('"provider_token"') && !value.includes('"provider_refresh_token"')) return value;
  const session: unknown = JSON.parse(value);
  if (typeof session !== "object" || !session) return value;
  if ("provider_token" in session) delete session.provider_token;
  if ("provider_refresh_token" in session) delete session.provider_refresh_token;
  return JSON.stringify(session);
}

const loginStorage: SupportedStorage = {
  getItem(key) {
    const stored = localStorage.getItem(key);
    if (!stored) return stored;
    const clean = withoutProviderTokens(stored);
    if (clean !== stored) localStorage.setItem(key, clean);
    return clean;
  },
  setItem(key, value) { localStorage.setItem(key, withoutProviderTokens(value)); },
  removeItem(key) { localStorage.removeItem(key); },
};

export const auth = supabaseUrl && anonKey && apiBase
  ? createClient(supabaseUrl, anonKey, { auth: {
    flowType: "pkce", storage: loginStorage,
    detectSessionInUrl: !returnedFromConnector && window.location.pathname !== calendarCallbackPath,
  } }).auth
  : null;

export function googleLogin(user: User) {
  const providers: unknown = user.app_metadata?.providers;
  return !user.is_anonymous && user.app_metadata?.provider === "google"
    && (!providers || Array.isArray(providers) && providers.every(provider => provider === "google"))
    && user.identities?.length === 1 && user.identities[0]?.provider === "google";
}

export function calendarAuth(storageKey: string, verifiers: Record<string, string>) {
  if (!supabaseUrl || !anonKey) throw new Error("設定が必要です");
  return createClient(supabaseUrl, anonKey, { auth: {
    flowType: "pkce", autoRefreshToken: false, detectSessionInUrl: false, storageKey,
    storage: {
      getItem(key) { return verifiers[key] ?? null; },
      setItem(key, value) { if (key.endsWith("-code-verifier")) verifiers[key] = value; },
      removeItem(key) { delete verifiers[key]; },
    },
  } }).auth;
}
