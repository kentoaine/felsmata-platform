const originSlot = " __SUPABASE_ORIGIN__";
const httpsWithAuthority = /^https:\/\/[^/\\?#]/i;
const invalidUrlCharacters = /[\s\\\p{Cc}]/u;
const concreteCspHostname = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.?$/i;

export function renderHeaders(template: string, supabaseUrl: unknown): string {
  if (supabaseUrl === undefined) return template.replace(originSlot, "");

  const url = typeof supabaseUrl === "string" && httpsWithAuthority.test(supabaseUrl)
    && !invalidUrlCharacters.test(supabaseUrl) ? URL.parse(supabaseUrl) : null;
  if (!url || !concreteCspHostname.test(url.hostname)) {
    throw new Error("VITE_SUPABASE_URL must be an absolute HTTPS URL with a concrete hostname");
  }
  return template.replace(originSlot, ` ${url.origin}`);
}
