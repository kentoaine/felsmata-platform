const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);
export const PAIRING_INPUT_LIMIT = 40;

const problems = {
  code: "コードが違うか、期限が切れています。アプリで新しいコードを出してください。",
  locked: "試せる回数を超えました。",
  expired: "この画面の期限が切れました。",
  busy: "試す間隔が短すぎます。1分ほど待ってから入れてください。",
  request: "接続の依頼が正しくありません。",
} as const;

/** 色は design-harness の tokens（text.primary / text.secondary / surface / surface.muted / border / action.fill）。 */
const STYLE = `:root{--text:#0B1B2B;--text2:#536673;--surface:#FFFFFF;--muted:#F8FAFF;--border:#D9E4E8;--fill:#108263;--on-fill:#FFFFFF}
body{margin:0;font-family:-apple-system,"Hiragino Sans",sans-serif;background:var(--muted);color:var(--text);line-height:1.8}
main{max-width:26rem;margin:0 auto;padding:2.5rem 1.25rem}
h1{font-size:1.4rem;line-height:1.4;margin:0 0 1rem}
.card{background:var(--surface);border:1px solid var(--border);border-radius:20px;padding:1.25rem;margin:1rem 0}
ul{margin:.25rem 0;padding-left:1.2rem}
label{display:block;font-weight:700;margin-bottom:.5rem}
label.prep{display:flex;gap:.6rem;align-items:center;margin:1rem 0 0;min-height:44px}
input[name=prep]{flex-shrink:0;width:1.25rem;height:1.25rem;margin:0;accent-color:var(--fill)}
input[name=code]{box-sizing:border-box;width:100%;font-size:1.5rem;letter-spacing:.12em;text-align:center;padding:.75rem;border:2px solid var(--border);border-radius:12px;text-transform:uppercase;color:var(--text)}
button{width:100%;margin-top:1rem;font-size:1.1rem;font-weight:700;border-radius:12px;padding:.9rem}
.submitting{opacity:.65;pointer-events:none}
.approve{color:var(--on-fill);background:var(--fill);border:0}.deny{color:var(--text);background:transparent;border:1px solid var(--border)}
.problem{color:var(--text);font-weight:700}.note{font-size:.9rem;color:var(--text2)}`;

const SUBMIT_SCRIPT = `const form = document.querySelector("form");
let timer;
function reset() {
  clearTimeout(timer);
  form.classList.remove("submitting");
}
form.addEventListener("submit", (event) => {
  if (form.classList.contains("submitting")) {
    event.preventDefault();
    return;
  }
  form.classList.add("submitting");
  timer = setTimeout(reset, 5000);
});
window.addEventListener("pageshow", (event) => {
  if (event.persisted) reset();
});`;

function page(title: string, body: string, status: number, redirectOrigin?: string): Response {
  const nonce = redirectOrigin ? btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))) : "";
  const script = nonce ? `<script nonce="${nonce}">${SUBMIT_SCRIPT}</script>` : "";
  const policy = redirectOrigin ? `script-src 'nonce-${nonce}'; form-action 'self' ${redirectOrigin}` : "form-action 'none'";
  const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${title}</title><style>${STYLE}</style></head><body><main>${body}</main>${script}</body></html>`;
  return new Response(html, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; ${policy}; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}

/** 認可画面。誰として許可するかは、本人の iPhone に出た確認コードで決める。 */
export function authorizePage(input: {
  clientName: string; redirect: URL; request: string; problem?: "code" | "busy"; remaining?: number;
}): Response {
  const name = escapeHtml(input.clientName);
  const problem = input.problem
    ? `<p class="problem" role="alert">${problems[input.problem]}${input.remaining === undefined ? "" : `（あと${String(input.remaining)}回）`}</p>`
    : "";
  return page("FELSMATA を AI につなぐ", `<h1>「${name}」に今後の作業予定とタスクを共有しますか</h1>
<p class="note">戻り先: ${escapeHtml(input.redirect.host)}</p>
<div class="card"><strong>読み取れるもの</strong><ul>
<li>作業の日付・時刻・分数と、変更や完了</li><li>タスクの題名・ゴール・締切・一歩</li></ul>
<strong>追加できるもの</strong><ul><li>Inbox へのタスク候補と出どころ（定期的な提案も、あなたが確認するまで計画には入りません）</li></ul>
<p class="note">心拍などの健康の数値、余裕の段階、通話の内容は渡しません。</p>
<p class="note">接続はアプリの「設定 → AI エージェント」からいつでも取り消せます。</p></div>
<form method="post" action="/oauth/authorize" class="card">${problem}
<label for="code">FELSMATA アプリに出ている確認コード</label>
<input id="code" name="code" inputmode="text" autocomplete="one-time-code" autocapitalize="characters" maxlength="${String(PAIRING_INPUT_LIMIT)}" placeholder="XXXXX-XXXXX" required autofocus>
<input type="hidden" name="request" value="${escapeHtml(input.request)}">
<label class="prep"><input type="checkbox" name="prep" value="1" aria-describedby="prep-note" autocomplete="off">下調べを許可する（任意）</label>
<p class="note" id="prep-note">この AI は、受け入れたタスクの出どころ（抜粋・リンクを含む）と、ほかの AI が保存した下調べも読めます。要点と資料のリンクを保存・上書きできます。チームには共有しません。</p>
<button class="approve" type="submit" name="action" value="approve">許可する</button>
<button class="deny" type="submit" name="action" value="deny" formnovalidate>許可しない</button>
<p class="note">コードはアプリの「設定 → AI エージェント」で出せます。10分で切れ、1回だけ使えます。</p></form>`,
  input.problem ? 400 : 200, input.redirect.origin);
}

function appName(name?: string): string {
  return name ? `「${escapeHtml(name)}」` : "つなごうとしていた AI アプリ";
}

export function problemPage(problem: "request" | "expired" | "locked", name?: string): Response {
  return page("FELSMATA を AI につなぐ",
    `<h1>つなげませんでした</h1><p class="problem" role="alert">${problems[problem]}${appName(name)}でもう一度つなぎ直してください。</p>`, 400);
}

export function connectedPage(name: string): Response {
  return page("FELSMATA への接続", `<h1>許可済みです</h1><p>${appName(name)}に戻ってください。この画面は閉じてかまいません。</p>`, 200);
}
