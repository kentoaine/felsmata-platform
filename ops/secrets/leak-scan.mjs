import { lstat, readFile, readlink } from "node:fs/promises";
import { join } from "node:path";
import { execute } from "../broker/process.mjs";

const contentRules = [
  ["private-key", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
  ["anthropic-token", /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ["openai-token", /\bsk-(?!ant-)(?:proj-|live-|svcacct-)?[A-Za-z0-9_-]{20,}\b/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["supabase-token", /\bsbp_[A-Za-z0-9]{20,}\b/],
  ["supabase-secret", /\bsb_secret_[A-Za-z0-9_-]{20,}\b/],
  ["slack-token", /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/],
  ["github-token", /\bghp_[A-Za-z0-9]{30,}\b/],
  ["github-pat", /\bgithub_pat_[A-Za-z0-9_]{30,}\b/],
  ["postgres-password", /postgres(?:ql)?:\/\/[^:\s/]+:[^@\s]{8,}@(?!(?:localhost|127\.0\.0\.1|example\.invalid)(?![\w.-]))/i]
];

export function scanContent(file, content) {
  const findings = [];
  if (/(^|\/)\.env(\..+)?$/.test(file) && !/(^|\/)\.env\.(example|sample|template)$/.test(file))
    findings.push({ file, rule: "env-file" });
  if (/\.(p8|pem|key|p12|mobileprovision)$/i.test(file)) findings.push({ file, rule: "key-file" });
  if (/(^|\/)App\.xcconfig$/.test(file)) findings.push({ file, rule: "app-xcconfig" });
  if (Buffer.isBuffer(content) ? content.includes(0) : content.includes("\0")) return findings;
  const text = content.toString();
  for (const [rule, pattern] of contentRules) {
    if (pattern.test(text)) findings.push({ file, rule });
  }
  return findings;
}

async function trackedContent(repoRoot, file) {
  const path = join(repoRoot, file);
  try {
    const stat = await lstat(path);
    // Git はシンボリックリンク自体の文字列を追跡する。
    return stat.isSymbolicLink() ? await readlink(path) : await readFile(path);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const { stdout } = await execute("git", ["cat-file", "blob", `:${file}`], { cwd: repoRoot });
    return stdout;
  }
}

export async function scanTrackedFiles(repoRoot) {
  const { stdout } = await execute("git", ["ls-files", "-z"], { cwd: repoRoot });
  const findings = [];
  for (const file of stdout.split("\0").filter(Boolean)) {
    findings.push(...scanContent(file, await trackedContent(repoRoot, file)));
  }
  return findings;
}
