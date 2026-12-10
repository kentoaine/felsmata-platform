// Supabase の PKCE 初期化より先に Slack の code をアドレス欄から取り除く。
export function takeSlackCallback() {
  if (window.location.pathname !== "/slack/callback") return null;
  const params = new URLSearchParams(window.location.search);
  window.history.replaceState(window.history.state, "", "/slack/callback");
  return { code: params.get("code"), state: params.get("state") };
}

export const slackCallback = takeSlackCallback();
