import { returnedFromConnector } from "./connector-callback";
import { createClient } from "@supabase/supabase-js";

function httpBase(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return;
  const url = new URL(value);
  if (["https:", "http:"].includes(url.protocol)) return url.href.replace(/\/+$/, "");
}

const supabaseUrl = httpBase(import.meta.env.VITE_SUPABASE_URL);
const rawKey: unknown = import.meta.env.VITE_SUPABASE_ANON_KEY;
const anonKey = typeof rawKey === "string" ? rawKey.trim() : "";
export const apiBase = httpBase(import.meta.env.VITE_API_BASE_URL);
export const auth = supabaseUrl && anonKey && apiBase
  ? createClient(supabaseUrl, anonKey, { auth: { flowType: "pkce", detectSessionInUrl: !returnedFromConnector } }).auth
  : null;
