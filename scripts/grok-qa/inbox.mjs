import { pathToFileURL } from "node:url";
import { createRedactor } from "../../ops/broker/redact.mjs";
import { get, list, prNumber, repository } from "./github.mjs";

const redact = createRedactor();
const text = value => redact(value ?? "").replace(/\b(?:gh[pousr]_|github_pat_|Bearer +)\S+/gi, "[REDACTED]");
const report = /^FELSMATA-QA #([1-9]\d*) ([a-f0-9]{40}) (PASS|FAIL|BLOCKED|STALE)\r?$/;

export function summarize(pr, entries) {
  const comments = entries.filter(item => item.body).sort((a, b) =>
    (a.created_at ?? a.submitted_at).localeCompare(b.created_at ?? b.submitted_at)).map(item => {
    const result = item.body.split("\n", 1)[0].match(report);
    const qa = result && !item.path && Number(result[1]) === pr.number && item.user?.type === "Bot" &&
      item.user.login === "cursor[bot]" ? { sha: result[2], status: result[3] } : null;
    return { url: item.html_url, path: item.path, author: item.user?.login, body: text(item.body), qa };
  });
  const eligible = pr.state === "open" && pr.head.repo?.full_name === repository && pr.base.repo?.full_name === repository;
  const latest = eligible && comments.findLast(item => item.qa?.sha === pr.head.sha);
  return { pr: pr.number, head: pr.head.sha, state: pr.state, currentReport: latest?.qa ?? null, comments };
}

export async function inbox(number, request) {
  const open = await list("/issues", request);
  const items = open.map(issue => ({
    number: issue.number, title: text(issue.title), url: issue.html_url, pull: Boolean(issue.pull_request),
    body: issue.pull_request ? undefined : text(issue.body)
  }));
  const issues = items.filter(item => !item.pull);
  if (!number) return { issues, pulls: items.filter(item => item.pull) };
  const path = "/pulls/" + number;
  const groups = await Promise.all(["/issues/" + number + "/comments", path + "/reviews", path + "/comments"]
    .map(endpoint => list(endpoint, request)));
  return { issues, ...summarize(await get(path, request), groups.flat()) };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    const number = process.argv.length === 3 ? prNumber(process.argv[2]) : undefined;
    if (process.argv.length > 3) throw new Error("引数は PR 番号 1 件のみです。");
    console.log(JSON.stringify(await inbox(number), null, 2));
  } catch (error) {
    console.error("取得失敗", error.message);
    process.exitCode = 1;
  }
}
