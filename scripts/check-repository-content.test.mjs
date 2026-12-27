import assert from "node:assert/strict";
import test from "node:test";
import { checkOrigins, isPrivatePath, missingLocalLinks } from "./check-repository-content.mjs";

test("開発手順のリンク先をファイルとディレクトリの移動後にも確認する", () => {
  const document = "apps/README.md";
  const files = ["apps/web/src/tasks/Tasks.tsx", "backend/README.md", "backend/api/src/tasks/list.ts"];
  const links = [
    "[タスク](web/src/tasks/)", "[API](../backend/README.md#手順)", "[一覧](../backend/api/src/tasks/list.ts)",
    "[目次](#目次)", "[外部](https://example.org/)", "`[例](example)`", "```\n[例](code)\n```",
    "[移動前](web/src/Tasks.tsx)", "[大文字](web/src/Tasks/)", "[途中](web/src/task)", "[設定](web/.env)",
  ];
  assert.deepEqual(missingLocalLinks(document, links.join("\n"), files), [
    "apps/README.md → web/src/Tasks.tsx",
    "apps/README.md → web/src/Tasks/",
    "apps/README.md → web/src/task",
    "apps/README.md → web/.env",
  ]);
});

test("開発手順、実行時の指示文、設定例とアプリ内の画像を許可する", () => {
  for (const path of [
    "README.md", "apps/butchingu/README.md", "AGENTS.md", "CLAUDE.md",
    "backend/agent/system-prompt.md", "apps/butchingu/web/.env.example",
    "apps/felsmata/ios/Config/App.example.xcconfig", "apps/felsmata/ios/Resources/icon.png",
  ]) assert.equal(isPrivatePath(path), false, path);
});

test("ローカル設定、資料、録画、旧アプリのモックの再混入を拒否する", () => {
  for (const path of [
    "docs/README.md", "Company/plan.md", "apps/felsmata/mocks/index.html",
    "apps/butchingu/docs/spec.json", "apps/felsmata/assets/face.png", "notes.md",
    "memo/履歴/export.txt", "deck.PPTX", "recording.MP4", "report.pdf", "private.p8",
    ".env.local", "backend/api/.dev.vars", "apps/felsmata/ios/Config/App.xcconfig",
  ]) assert.equal(isPrivatePath(path), true, path);
});

test("Web と API は指定の接続先のみを許可する", () => {
  const calendar = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
  const web = `connect-src 'self' __SUPABASE_ORIGIN__ https://felsmata-api.felsmata.workers.dev ${calendar};`;
  const api = 'BUTCHINGU_WEB_ORIGINS = "https://butchingu-web.felsmata.workers.dev"';
  assert.equal(checkOrigins(web, api), true);
  assert.equal(checkOrigins(web.replace(";", " https://other.invalid;"), api), false);
  for (const broader of ["https://www.googleapis.com", "https://*.googleapis.com", "https://www.googleapis.com/calendar/"]) {
    assert.equal(checkOrigins(web.replace(calendar, broader), api), false);
  }
  assert.equal(checkOrigins(web, api.replace(/"$/, ',https://other.invalid"')), false);
  assert.equal(checkOrigins("", ""), false);
});
