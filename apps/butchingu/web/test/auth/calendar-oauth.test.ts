import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const group = crypto.randomUUID();
const userId = crypto.randomUUID();
const loginKey = "sb-auth-auth-token";
const send = vi.fn<typeof fetch>();

function login(id = userId, providers = ["google"]) {
  return {
    user: { id, app_metadata: { provider: providers[0], providers }, identities: providers.map(provider => ({ provider })) },
    access_token: crypto.randomUUID(), refresh_token: crypto.randomUUID(), token_type: "bearer",
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("fetch", send);
  vi.stubEnv("VITE_SUPABASE_URL", "https://auth.example.invalid");
  vi.stubEnv("VITE_SUPABASE_ANON_KEY", "publishable");
  vi.stubEnv("VITE_API_BASE_URL", "https://api.example.invalid");
  localStorage.setItem(loginKey, JSON.stringify(login()));
});

afterEach(async () => {
  await (await import("../../src/auth/auth")).auth?.dispose();
  history.replaceState(null, "", "/");
  sessionStorage.clear();
  localStorage.clear();
  send.mockReset();
  vi.restoreAllMocks();
});

async function returnFromGoogle(query = "?code=example") {
  const { calendarSignIn } = await import("../../src/auth/calendar-oauth");
  const url = new URL(await calendarSignIn(group, userId));
  expect(url.origin + url.pathname).toBe("https://auth.example.invalid/auth/v1/authorize");
  expect(url.searchParams.get("provider")).toBe("google");
  expect(url.searchParams.get("scopes")).toBe("https://www.googleapis.com/auth/calendar.events.owned.readonly");
  expect(url.searchParams.get("code_challenge_method")).toBe("s256");
  expect(url.searchParams.get("redirect_to")).toBe(location.origin + "/calendar/callback");
  expect(url.searchParams.has("access_type")).toBe(false);
  expect(sessionStorage.length).toBe(1);
  await (await import("../../src/auth/auth")).auth?.dispose();
  vi.resetModules();
  history.replaceState(null, "", "/calendar/callback" + query);
  const oauth = await import("../../src/auth/calendar-oauth");
  expect(location.pathname + location.search + location.hash).toBe(`/t/${group}/meetings`);
  expect(sessionStorage.length).toBe(0);
  expect(oauth.returningToMeetings(group)).toBe(true);
  expect(oauth.returningToMeetings(crypto.randomUUID())).toBe(false);
  return oauth;
}

it("SDK の認可コード交換を一度に限り、元のログインを残して Google の認証情報を一度も保存しない", async () => {
  const initial = localStorage.getItem(loginKey);
  const writes = vi.spyOn(Storage.prototype, "setItem");
  const { takeCalendarToken, returningToMeetings } = await returnFromGoogle();
  const response = { ...login(), provider_token: crypto.randomUUID(), provider_refresh_token: crypto.randomUUID() };
  send.mockResolvedValueOnce(Response.json(response));
  expect(await takeCalendarToken(group, userId) === response.provider_token).toBe(true);
  expect(returningToMeetings(group)).toBe(false);
  await expect(takeCalendarToken(group, userId)).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]?.[0]).toBe("https://auth.example.invalid/auth/v1/token?grant_type=pkce");
  expect(writes.mock.calls.some(([, value]) => value.includes(response.provider_token)
    || value.includes(response.provider_refresh_token) || value.includes(response.access_token))).toBe(false);
  expect(localStorage.getItem(loginKey) === initial).toBe(true);
  expect(localStorage.length).toBe(1);
  expect(sessionStorage.length).toBe(0);
});

it.each([["apple"], ["google", "apple"], ["apple", "google"]])("ログイン元が Google に限られないときは開始しない (%#)", async (...providers) => {
  localStorage.setItem(loginKey, JSON.stringify(login(userId, providers)));
  const { calendarSignIn, CalendarAccountError } = await import("../../src/auth/calendar-oauth");
  await expect(calendarSignIn(group, userId)).rejects.toBeInstanceOf(CalendarAccountError);
  expect(sessionStorage.length).toBe(0);
  expect(send).not.toHaveBeenCalled();
});

it("再認証が別人でも別ユーザーのセッションを保存せず、予定は取得しない", async () => {
  const initial = localStorage.getItem(loginKey);
  const { takeCalendarToken, CalendarAccountError } = await returnFromGoogle();
  send.mockResolvedValueOnce(Response.json({ ...login(crypto.randomUUID()), provider_token: crypto.randomUUID() }));
  await expect(takeCalendarToken(group, userId)).rejects.toBeInstanceOf(CalendarAccountError);
  expect(send).toHaveBeenCalledOnce();
  expect(localStorage.getItem(loginKey) === initial).toBe(true);
});

it("古いコールバックや権限がないセッションを使い回さない", async () => {
  const oauth = await returnFromGoogle();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11 * 60_000);
  await expect(oauth.takeCalendarToken(group, userId)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
  now.mockRestore();
  const next = await returnFromGoogle();
  send.mockResolvedValueOnce(Response.json(login()));
  await expect(next.takeCalendarToken(group, userId)).rejects.toThrow();
  expect(send).toHaveBeenCalledOnce();
});

it("交換前に閉じた場合は同じチームに戻っても認証を再開しない", async () => {
  const oauth = await returnFromGoogle();
  oauth.forgetCalendarCallback(group);
  expect(oauth.returningToMeetings(group)).toBe(false);
  await expect(oauth.takeCalendarToken(group, userId)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it.each(["#error=access_denied", "?error=cancelled&code=example", ""])("許可がない場合は交換も取得もしない (%#)", async query => {
  const { takeCalendarToken } = await returnFromGoogle(query);
  await expect(takeCalendarToken(group, userId)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it("戻り先のチームやセッションが変わった場合、コードを交換せず登録も止める", async () => {
  const { takeCalendarToken, CalendarAccountError } = await returnFromGoogle();
  await expect(takeCalendarToken(crypto.randomUUID(), userId)).rejects.toBeInstanceOf(CalendarAccountError);
  const { apiRequest } = await import("../../src/api");
  localStorage.setItem(loginKey, JSON.stringify(login(crypto.randomUUID())));
  await expect(apiRequest("/v1/groups", { method: "POST" }, userId)).rejects.toThrow();
  expect(send).not.toHaveBeenCalled();
});

it("通常の Google ログインでも SDK が保存する前に provider の認証情報を除く", async () => {
  const { auth } = await import("../../src/auth/auth");
  await auth?.signInWithOAuth({ provider: "google", options: { skipBrowserRedirect: true } });
  const writes = vi.spyOn(Storage.prototype, "setItem");
  send.mockResolvedValueOnce(Response.json({ ...login(), provider_token: crypto.randomUUID(), provider_refresh_token: crypto.randomUUID() }));
  const result = await auth?.exchangeCodeForSession("example");
  expect(result?.error).toBeNull();
  expect(writes.mock.calls.some(([key]) => key === loginKey)).toBe(true);
  expect(writes.mock.calls.some(([, value]) => value.includes("provider_token") || value.includes("provider_refresh_token"))).toBe(false);
});
