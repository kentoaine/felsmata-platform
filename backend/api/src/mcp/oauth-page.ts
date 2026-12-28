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
html,body,main,section,form,input,button{box-sizing:border-box}
body{margin:0;font:1rem/1.65 -apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif;background:var(--muted);color:var(--text);overflow-wrap:anywhere}
main{max-width:53rem;margin:0 auto;padding:clamp(1.5rem,4vw,4rem) 1.25rem}
header{display:flex;align-items:center;gap:.55rem;font-weight:750;letter-spacing:.06em}
header svg{width:1.75rem;height:1.75rem;color:var(--fill)}
h1{font-size:clamp(1.32rem,3vw,1.6rem);line-height:1.5;text-wrap:pretty;margin:1.5rem 0 .5rem}
h2,label{display:block;font-size:1.05rem;line-height:1.42;font-weight:700;margin:0}
p{margin:.4rem 0}
code{font-size:.93em;color:var(--text);font-family:ui-monospace,monospace}
section{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr);margin:1.6rem 0;overflow:hidden;background:var(--surface);border:1px solid var(--border);border-radius:20px}
section>div,form{padding:1.65rem;min-width:0}
form{border-left:1px solid var(--border)}
ul{margin:.4rem 0 1.4rem;padding-left:1.2rem}li+li{margin-top:.3rem}
input[name=code]{width:100%;margin:.75rem 0 .25rem;font:600 clamp(1.15rem,4vw,1.4rem)/1.5 ui-monospace,monospace;letter-spacing:.08em;text-align:center;padding:.65rem .25rem;border:1px solid var(--text2);border-radius:12px;text-transform:uppercase;color:var(--text);background:var(--surface)}
button{width:100%;min-height:48px;margin-top:1rem;font:inherit;font-weight:600;border-radius:12px;padding:.7rem;cursor:pointer}
:is(input,button):focus-visible{outline:3px solid var(--fill);outline-offset:3px}
.submitting{opacity:.65;pointer-events:none}
.approve{color:var(--on-fill);background:var(--fill);border:1px solid var(--fill)}
.deny{color:var(--text);background:transparent;border:1px solid var(--border);margin-top:.65rem}
.problem{font-weight:700;margin:0 0 1rem}
.note{font-size:.9rem;color:var(--text2)}.accent{margin:.7rem 0 0;font-size:.95rem;font-weight:600}
.foot{padding-top:.85rem;border-top:1px solid var(--border)}
@media(max-width:44rem){main{max-width:32rem;padding:1.25rem 1rem}section{grid-template-columns:1fr;margin:1rem 0}section>div,form{padding:1.15rem}form{border-left:0;border-top:1px solid var(--border)}h1{margin-top:1rem}ul{margin-bottom:1rem}}`;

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
  clientName: string; redirect: URL; request: string; writesContext: boolean; problem?: "code" | "busy"; remaining?: number;
}): Response {
  const name = escapeHtml(input.clientName);
  const problem = input.problem
    ? `<p class="problem" role="alert">${problems[input.problem]}${input.remaining === undefined ? "" : `（あと${String(input.remaining)}回）`}</p>`
    : "";
  const context = input.writesContext
    ? "<li>暮らし・進め方・進行中の仕事の候補（あなたが確認するまで計画にも通話にも使いません）</li><li>タスクに添える下準備の要約、資料のリンク、作業を再開するURLやコマンド</li>" : "";
  const access = input.writesContext
    ? "初回の対話は8問と深掘り最大3問。1問につき最大12件です。"
      + "「AI の利用」に同意すると、自由文の答えをOpenAIに送って読み取ります。"
      + "回答が終わると、用件は候補としてサーバーに保存されます。iPhoneで見送れます。"
      + "読み上げ時は問いと伏せ字処理後の答えをElevenLabsに送ります。通話時は同意がある場合だけ、反映した「あなたのこと」も送ります。"
    : "この許可では初回の対話や下準備はできません。";
  return page("FELSMATA を AI につなぐ", `<header>
<svg viewBox="0 0 28 28" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round">
<path d="M3 12 Q14 0 25 12 M7 20 Q14 27 21 20"/><circle cx="14" cy="13" r="2" fill="currentColor"/></svg>FELSMATA</header>
<h1>「${name}」に今後の作業予定とタスクを共有しますか？</h1>
<p class="note">接続先のAIと戻り先を確認してください。<br>戻り先　<code>${escapeHtml(input.redirect.origin)}</code></p>
<section aria-label="接続の許可"><div>
<h2>読み取れるもの</h2><ul>
<li>作業の日付・時刻・分数と、変更や完了</li><li>タスクの題名・ゴール・締切・一歩</li></ul>
<h2>追加できるもの</h2><ul><li>Inbox へのタスク候補と出どころ。定期提案も本人の確認後に計画に入ります。</li>${context}</ul>
<p class="accent">${access}</p>
<p class="note">タスクの完了・締切・予定は書き換えられません。接続先のAIには、心拍などの健康の数値、余裕の段階、通話の内容は渡しません。</p>
</div>
<form method="post" action="/oauth/authorize">${problem}
<label for="code">iPhoneの確認コード</label>
<p class="note" id="code-help">FELSMATAの「AIと始める」または「設定 → AI エージェント」で表示できます。コードはAIに伝えないでください。</p>
<input id="code" name="code" inputmode="text" autocomplete="one-time-code" autocapitalize="characters" aria-describedby="code-help" spellcheck="false" maxlength="${String(PAIRING_INPUT_LIMIT)}" placeholder="XXXXX-XXXXX" required>
<input type="hidden" name="request" value="${escapeHtml(input.request)}">
<p class="note">10分間有効・1回限り</p>
<p class="note">今回の操作後も許可は続きます。iPhoneの「設定 → AI エージェント」で解除できます。</p>
<button class="approve" type="submit" name="action" value="approve">許可する</button>
<button class="deny" type="submit" name="action" value="deny" formnovalidate>許可しない</button>
<p class="note foot">許可したら、iPhoneで「接続を確認」を押してください。</p></form></section>`,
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
