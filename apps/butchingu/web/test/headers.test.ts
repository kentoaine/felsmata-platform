import { expect, it } from "vitest";
import { renderHeaders } from "../headers";

const template = "connect-src 'self' __SUPABASE_ORIGIN__ https://api.example.invalid;";

it("HTTPS の接続先を1件だけ追加する", () => {
  expect(renderHeaders(template, "https://auth.example.invalid"))
    .toBe("connect-src 'self' https://auth.example.invalid https://api.example.invalid;");
});

it("資格情報、パス、クエリ、フラグメントを除き、ポートを保持する", () => {
  const url = "https://user:pass@auth.example.invalid:8443/path?query=value#fragment";
  expect(renderHeaders(template, url))
    .toBe("connect-src 'self' https://auth.example.invalid:8443 https://api.example.invalid;");
});

it("未設定なら self と API だけを残す", () => {
  expect(renderHeaders(template, undefined)).toBe("connect-src 'self' https://api.example.invalid;");
});

it.each([
  "http://auth.example.invalid", "", "/relative", "https:///auth.example.invalid",
  "https://*.example.invalid", "https://auth;extra.example.invalid", "https://auth.example.invalid:bad",
])("無効な設定は値を含まないエラーにする (%#)", value => {
  expect(() => renderHeaders(template, value))
    .toThrow(new Error("VITE_SUPABASE_URL must be an absolute HTTPS URL with a concrete hostname"));
});
