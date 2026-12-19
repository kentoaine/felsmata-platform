import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const internal = /^(?:docs|company|context|pitch|archive|outputs|発表動画|apps\/[^/]+\/(?:mocks|assets|docs))[/]/i;
const privateFile = /(?:^|\/)(?:履歴\/|\.local-secrets\/|\.env(?:\..*)?$|\.dev\.vars(?:\..*)?$|apikey\.txt$)|\.(?:key|p8|pem|p12|mobileprovision|ipa|pptx?|mov|mp4|m4a|wav|xlsx?|pdf)$/i;

export function isPrivatePath(path) {
  const name = path.normalize("NFC");
  if (internal.test(name)) return true;
  if (/(?:^|\/)\.env\.example$/.test(name)) return false;
  if (privateFile.test(name)) return true;
  if (/\.xcconfig$/i.test(name)) return !name.endsWith(".example.xcconfig");
  if (/\.(?:md|markdown|mdx)$/i.test(name)) {
    return !/(?:^|\/)README\.md$/.test(name) &&
      !["AGENTS.md", "CLAUDE.md", "backend/agent/system-prompt.md"].includes(name);
  }
  return false;
}

export function checkOrigins(webHeaders, apiConfig) {
  const connect = webHeaders.match(/\bconnect-src\s+([^;]+)/)?.[1].trim().split(/\s+/);
  const origins = apiConfig.match(/^BUTCHINGU_WEB_ORIGINS\s*=\s*"([^"]+)"\s*$/m)?.[1];
  return connect?.join(" ") === "'self' __SUPABASE_ORIGIN__ https://felsmata-api.felsmata.workers.dev https://www.googleapis.com/calendar/v3/calendars/primary/events"
    && origins === "https://butchingu-web.felsmata.workers.dev";
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" }).split("\0");
  const count = files.filter(isPrivatePath).length;
  if (count) throw new Error(`資料または非公開の設定が ${count} 件含まれています。追跡対象を確認してください。`);
  const read = path => readFileSync(resolve(root, path), "utf8");
  if (!checkOrigins(read("apps/butchingu/web/public/_headers"), read("backend/api/wrangler.toml"))) {
    throw new Error("Web と API の接続許可先を確認してください。");
  }
}
