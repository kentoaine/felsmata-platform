import { setTimeout as wait } from "node:timers/promises";

export const repository = "kentoaine/felsmata-platform";
const api = "https://api.github.com/repos/" + repository;

export function prNumber(value) {
  if (!/^[1-9]\d{0,9}$/.test(value)) throw new Error("PR 番号を正の整数で指定してください。");
  return Number(value);
}

export async function get(path, request = fetch) {
  const response = await request(api + path, {
    redirect: "error", cache: "no-store", signal: AbortSignal.timeout(20000),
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

export function eligible(pr) {
  return pr.state === "open" && pr.head.repo?.full_name === repository && pr.base.repo?.full_name === repository;
}

export async function checkHead(sha, current, gitHead, pause = wait) {
  for (const delay of [0, 5000, 15000, 40000]) {
    if (delay) await pause(delay);
    const pr = await current();
    if (!eligible(pr)) throw new Error("BLOCKED: 同じリポジトリの open PR が対象です。");
    if (!/^[0-9a-f]{40}$/.test(sha) || gitHead() !== sha)
      throw new Error("STALE: 検証依頼と現在の Git の head SHA が違います。");
    if (pr.head.sha === sha) return;
  }
  throw new Error("BLOCKED: GitHub API と Git の head が一致しません。");
}
