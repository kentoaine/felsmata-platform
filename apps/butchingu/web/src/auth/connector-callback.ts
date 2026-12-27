import * as z from "zod/mini";

export const callbackPaths = { slack: "/slack/callback", discord: "/connectors/discord/callback" } as const;
export type OAuthProvider = keyof typeof callbackPaths;
const storageKey = "butchingu.connectorCallback";
const savedCallback = z.object({
  provider: z.enum(["slack", "discord"]), code: z.nullable(z.string()), state: z.nullable(z.string()),
});

export function callbackProvider(): OAuthProvider | null {
  const path = window.location.pathname;
  if (path === callbackPaths.slack) return "slack";
  if (path === callbackPaths.discord) return "discord";
  return null;
}

export function forgetConnectorCallback() {
  window.sessionStorage.removeItem(storageKey);
}

function saved() {
  const data = window.sessionStorage.getItem(storageKey);
  if (!data) return null;
  try { return savedCallback.parse(JSON.parse(data)); }
  catch { forgetConnectorCallback(); return null; }
}

export function pendingCallbackPath() {
  const callback = saved();
  return callback ? callbackPaths[callback.provider] : null;
}

// Supabase の PKCE 初期化より先に URL を消す。ログインを挟む間だけ同じタブに code と state を残す。
export function takeConnectorCallback() {
  const provider = callbackProvider();
  if (!provider) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("state") || params.has("error") || params.has("guild_id")) {
    const callback = { provider, code: params.get("code"), state: params.get("state") };
    window.history.replaceState(window.history.state, "", callbackPaths[provider]);
    window.sessionStorage.setItem(storageKey, JSON.stringify(callback));
    return { ...callback, fromUrl: true };
  }
  const callback = saved();
  return callback?.provider === provider ? { ...callback, fromUrl: false } : null;
}

export const returnedFromConnector = takeConnectorCallback()?.fromUrl === true;
