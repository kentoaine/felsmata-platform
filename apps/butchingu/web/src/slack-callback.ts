const storageKey = "butchingu.slackCallback";

type SlackCallback = { code: string | null; state: string | null; fromUrl: boolean };

// Supabase の PKCE 初期化より先に Slack の code をアドレス欄から取り除く。
// ログインしていなければ Google のログインをはさむので、code と state をタブの中にだけ残し、戻ってきたら使う。
export function takeSlackCallback(): SlackCallback | null {
  if (window.location.pathname !== "/slack/callback") return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("state")) {
    const callback = { code: params.get("code"), state: params.get("state") };
    window.history.replaceState(window.history.state, "", "/slack/callback");
    window.sessionStorage.setItem(storageKey, JSON.stringify(callback));
    return { ...callback, fromUrl: true };
  }
  const saved = window.sessionStorage.getItem(storageKey);
  if (!saved) return null;
  const callback = JSON.parse(saved) as { code: string | null; state: string | null };
  return { code: callback.code, state: callback.state, fromUrl: false };
}

/** 接続を終えた（成功でも失敗でも）ら、残した code を消す。同じ code は Slack で2回使えない。 */
export function forgetSlackCallback() {
  window.sessionStorage.removeItem(storageKey);
}

/** ログインから `/` に戻ってきたとき、まだ終えていない Slack の接続があるか。 */
export function hasPendingSlackCallback() {
  return window.sessionStorage.getItem(storageKey) !== null;
}

export const slackCallback = takeSlackCallback();
