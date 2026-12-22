export const repository = "kentoaine/felsmata-platform";
const api = "https://api.github.com/repos/" + repository;

export function prNumber(value) {
  if (!/^[1-9]\d{0,9}$/.test(value)) throw new Error("PR 番号を正の整数で指定してください。");
  return Number(value);
}

export async function get(path, request = fetch) {
  const response = await request(api + path, {
    redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { "User-Agent": "felsmata-qa", Accept: "application/vnd.github+json" }
  });
  if (!response.ok) throw new Error("GitHub API HTTP " + response.status);
  return response.json();
}

export async function list(path, request) {
  const items = [];
  for (let page = 1; ; page++) {
    const batch = await get(path + "?per_page=100&page=" + page, request);
    if (!Array.isArray(batch)) throw new Error("GitHub の一覧を取得できませんでした。");
    items.push(...batch);
    if (batch.length < 100) return items;
  }
}

export function checkHead(pr, sha) {
  if (pr.state !== "open" || pr.head.repo?.full_name !== repository || pr.base.repo?.full_name !== repository)
    throw new Error("BLOCKED: 同じリポジトリの open PR が対象です。");
  if (!/^[0-9a-f]{40}$/.test(sha) || pr.head.sha !== sha)
    throw new Error("STALE: 検証依頼と現在の head SHA が違います。");
}
