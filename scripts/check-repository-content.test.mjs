import assert from "node:assert/strict";
import test from "node:test";
import { checkOrigins, isPrivatePath } from "./check-repository-content.mjs";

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
