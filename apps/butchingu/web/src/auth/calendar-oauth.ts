import * as z from "zod/mini";
import { auth, calendarAuth, calendarCallbackPath, googleLogin } from "./auth";

const pendingKey = "butchingu.calendarImport";
const request = z.object({
  userId: z.uuid(), groupId: z.uuid(), startedAt: z.number(), storageKey: z.uuid(),
  verifiers: z.record(z.string(), z.string()),
});

async function checkLogin(userId: string) {
  const session = (await auth?.getSession())?.data.session;
  if (session?.user.id !== userId || !googleLogin(session.user)) throw new CalendarAccountError();
}

export class CalendarAccountError extends Error {}

export async function calendarSignIn(groupId: string, userId: string) {
  await checkLogin(userId);
  const attempt = request.parse({ groupId, userId, startedAt: Date.now(), storageKey: crypto.randomUUID(), verifiers: {} });
  const client = calendarAuth(attempt.storageKey, attempt.verifiers);
  try {
    const { data, error } = await client.signInWithOAuth({
      provider: "google", options: {
        redirectTo: window.location.origin + calendarCallbackPath, skipBrowserRedirect: true,
        scopes: "https://www.googleapis.com/auth/calendar.events.owned.readonly", queryParams: { prompt: "consent" },
      },
    });
    if (error) throw error;
    sessionStorage.setItem(pendingKey, JSON.stringify(attempt));
    return data.url;
  } finally {
    await client.dispose();
  }
}

function takeCallback() {
  if (window.location.pathname !== calendarCallbackPath) return;
  const { search, hash } = window.location;
  const code = /[?#&]error=/.test(search + hash) ? null : new URLSearchParams(search).get("code");
  window.history.replaceState(window.history.state, "", "/");
  const saved = sessionStorage.getItem(pendingKey);
  sessionStorage.removeItem(pendingKey);
  if (!saved) return;
  try {
    const attempt = request.parse(JSON.parse(saved));
    window.history.replaceState(window.history.state, "", `/t/${attempt.groupId}/meetings`);
    return { ...attempt, code };
  } catch { return; }
}

let callback = takeCallback();
export const returningToMeetings = (groupId: string) => callback?.groupId === groupId;

export function forgetCalendarCallback(groupId: string) {
  if (returningToMeetings(groupId)) callback = undefined;
}

export async function takeCalendarToken(groupId: string, userId: string) {
  const attempt = callback;
  callback = undefined;
  if (!attempt?.code || Date.now() - attempt.startedAt > 10 * 60_000) throw new Error("認証を確認できませんでした。");
  if (attempt.userId !== userId || attempt.groupId !== groupId) throw new CalendarAccountError();
  await checkLogin(userId);
  const client = calendarAuth(attempt.storageKey, attempt.verifiers);
  try {
    const { data, error } = await client.exchangeCodeForSession(attempt.code);
    if (error || !data.session.provider_token) throw new Error("カレンダーの権限を確認できませんでした。");
    if (data.session.user.id !== userId || !googleLogin(data.session.user)) throw new CalendarAccountError();
    await checkLogin(userId);
    return data.session.provider_token;
  } finally {
    await client.dispose();
  }
}
