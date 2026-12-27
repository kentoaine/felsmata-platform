import { githubEnvSecrets, loadCatalog } from "../secrets/catalog.mjs";

export const cloudKeys = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"];
const db = ["SUPABASE_DB_URL"];
const policies = new Map(Object.entries({
  "secrets:status": [[], []],
  "secrets:sync-github": [githubEnvSecrets(), []],
  "secrets:sync-worker": [cloudKeys, ["allowPartial", "only"]],
  "db:migrate-plan": [db, []],
  "db:migrate-baseline": [db, ["through"]],
  "db:migrate-apply": [db, []],
  "worker:deploy-api": [cloudKeys, []],
  "worker:deploy-web": [[...cloudKeys, "SUPABASE_PUBLISHABLE_KEY"], []],
  "deploy:backend": [[], ["withoutWeb"]],
  "agent:sync-elevenlabs": [["ELEVENLABS_API_KEY"], ["withPrompt"]],
  "agent:sync-call-brain": [["ELEVENLABS_API_KEY", "CALL_BRAIN_SECRET"], []]
}));
const textFlags = ["through", "only"];

export function workerSecretSpecs(only) {
  const specs = loadCatalog().filter(s => s.target === "worker-secret");
  if (only === undefined) return specs;
  const names = String(only).split(",");
  const picked = names.map(name => specs.find(s => s.name === name));
  if (picked.includes(undefined) || new Set(names).size !== names.length) throw new Error("--only に Worker 用の鍵名をカンマ区切りで指定してください。");
  return picked;
}

export function validateOperation(operation, options) {
  const policy = policies.get(operation);
  if (!policy) throw new Error("未許可の操作です。");
  const [keys, flags] = policy;
  if (Object.keys(options).some(flag => !flags.includes(flag) || (!textFlags.includes(flag) && typeof options[flag] !== "boolean"))) throw new Error("操作の引数が不正です。");
  if (operation === "db:migrate-baseline" && !/^\d{14}$/.test(options.through ?? "")) throw new Error("--through に14桁の版を指定してください。");
  if (operation === "secrets:sync-worker") workerSecretSpecs(options.only);
  return [...keys];
}

export async function requestedKeys(operation, options, vault) {
  const keys = validateOperation(operation, options);
  if (operation === "secrets:status") {
    const present = await vault.status(cloudKeys);
    if (present.every(item => item.present)) return [...cloudKeys];
  }
  if (operation === "secrets:sync-worker") {
    for (const spec of workerSecretSpecs(options.only)) {
      if (await vault.has(spec.name)) keys.push(spec.name);
      else if (options.only || spec.required || !options.allowPartial) throw new Error(spec.name + " が未登録です。");
    }
  }
  return keys;
}

// SQL 本文の位置を保ったまま、コメント・関数本体・引用符を解釈する。
export function sqlViews(sql) {
  const spans = /--[^\n]*|\/\*|(?:\b[Ee])?'|"|\$(?:[A-Za-z_]\w*)?\$/g;
  let index = 0, policy = "", top = "";
  for (let match; (match = spans.exec(sql));) {
    const plain = sql.slice(index, match.index);
    top += plain;
    policy += plain;
    const token = match[0];
    let end = spans.lastIndex;
    if (token === "/*") {
      const delimiters = /\/\*|\*\//g;
      delimiters.lastIndex = end;
      let depth = 1;
      while (depth) {
        const marker = delimiters.exec(sql);
        if (!marker) throw new Error("SQL コメントが閉じていません。");
        depth += marker[0] === "/*" ? 1 : -1;
      }
      end = delimiters.lastIndex;
    } else if (token.startsWith("$")) {
      const closing = sql.indexOf(token, end);
      if (closing < 0) throw new Error("SQL 関数本体が閉じていません。");
      const body = sql.slice(end, closing);
      policy += body + "\n" + body.replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ");
      end = closing + token.length;
    } else if (token.endsWith("'") || token === '"') {
      const quote = token.at(-1);
      let closed = false;
      while (end < sql.length) {
        const char = sql[end++];
        if (token.length === 2 && char === "\\") end++;
        else if (char === quote) {
          if (sql[end] === quote) end++;
          else { closed = true; break; }
        }
      }
      if (!closed) throw new Error("SQL の引用符が閉じていません。");
      policy += sql.slice(match.index, end);
    }
    top += " ".repeat(end - match.index);
    policy += " ";
    spans.lastIndex = end;
    index = end;
  }
  return { policy: policy + sql.slice(index), top: top + sql.slice(index) };
}

export function inspectMigrationSql(migrations) {
  for (const { sql } of migrations) {
    const views = sqlViews(sql);
    const source = views.policy.replaceAll('"', "");
    if (/\b(?:felsmata_|bt_|supabase_migrations\b)|\bdrop\s+(?:database\b|schema\s+(?:if\s+exists\s+)?public\b)|\btruncate\s|\balter\s+role\b/i.test(source))
      throw new Error("旧テーブルまたは保護対象の SQL 操作を検出しました。");
    if (views.top.includes("\\") || /\bcopy\b[^;]*\bprogram\b/i.test(source)) throw new Error("外部コマンドを含む SQL は実行できません。");
  }
}
