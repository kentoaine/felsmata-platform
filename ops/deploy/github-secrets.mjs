import { execute } from "../broker/process.mjs";
import { getSecretSpec, githubEnvSecrets, validateSecretValue } from "../secrets/catalog.mjs";

export function githubDestination({
  repo = process.env.FELSMATA_GITHUB_REPO || "kentoaine/felsmata-platform",
  envName = process.env.FELSMATA_GITHUB_ENV || "production"
} = {}) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[\w.-]+$/.test(envName))
    throw new Error("GitHub のリポジトリ名または Environment 名が不正です。");
  return { repo, envName };
}

export async function syncGitHubSecrets({ secrets, execImpl = execute, ...options }) {
  const { repo, envName } = githubDestination(options);
  const names = githubEnvSecrets();
  const entries = names.map(name => [name, validateSecretValue(getSecretSpec(name), secrets[name])]);
  for (const [name, input] of entries) {
    try { await execImpl("gh", ["secret", "set", name, "--env", envName, "--repo", repo], { input }); }
    catch { throw new Error(name + " の GitHub 同期に失敗しました。"); }
  }
  return { synced: names, repo, envName };
}

export async function listGitHubSecrets({ execImpl = execute, ...options } = {}) {
  const { repo, envName } = githubDestination(options);
  const { stdout } = await execImpl("gh", ["secret", "list", "--env", envName, "--repo", repo, "--json", "name"]);
  const rows = JSON.parse(stdout);
  if (!Array.isArray(rows) || !rows.every(row => typeof row?.name === "string" && /^[\w]+$/.test(row.name)))
    throw new Error("GitHub の鍵一覧が不正です。");
  return rows.map(row => row.name);
}
