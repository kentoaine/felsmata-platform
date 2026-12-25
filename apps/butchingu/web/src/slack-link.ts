import * as z from "zod/mini";

const storageKey = "butchingu.slackLink";
const settings = /^\/t\/([^/]+)\/settings\/?$/u;
const saved = z.strictObject({
  groupId: z.string(), code: z.nullable(z.string().check(z.regex(/^[a-f0-9]{64}$/u))), expiresAt: z.int(),
});
type Link = z.infer<typeof saved>;

export function hasSlackLink(hash: string) {
  return new URLSearchParams(hash.slice(1)).has("slack-link");
}

function fromHash(pathname: string, hash: string): Link | undefined {
  const groupId = settings.exec(pathname)?.[1];
  if (!groupId) return;
  const code = saved.shape.code.safeParse(hash.slice("#slack-link=".length)).data ?? null;
  return { groupId, code, expiresAt: Date.now() + 10 * 60_000 };
}

function initialLink() {
  const { hash, pathname, search } = window.location;
  if (hasSlackLink(hash)) {
    window.history.replaceState(window.history.state, "", pathname + search);
    forgetSavedSlackLink();
    return fromHash(pathname, hash);
  }
  const restored = window.sessionStorage.getItem(storageKey);
  if (!restored) return;
  forgetSavedSlackLink();
  if (!new URLSearchParams(search).has("code")) return;
  try {
    const result = saved.safeParse(JSON.parse(restored));
    if (result.success && result.data.groupId === settings.exec(pathname)?.[1]) return result.data;
  } catch {
    return;
  }
}

let pending: (Link & { userId?: string }) | undefined = initialLink();

export function saveSlackLinkForLogin() {
  if (pending?.code && !pending.userId && pending.expiresAt > Date.now()) window.sessionStorage.setItem(storageKey, JSON.stringify(pending));
}

export function forgetSavedSlackLink() {
  window.sessionStorage.removeItem(storageKey);
}

export function receiveSlackLink(pathname: string, hash: string, userId: string) {
  if (hasSlackLink(hash)) pending = fromHash(pathname, hash);
  else if (hash || pending?.groupId !== settings.exec(pathname)?.[1] || (pending?.userId && pending.userId !== userId)) {
    pending = undefined;
  }
  if (pending) pending.userId = userId;
}

export function takeSlackLink(groupId: string, userId: string) {
  const link = pending;
  pending = undefined;
  if (link?.groupId !== groupId || (link.userId && link.userId !== userId)) return;
  return link.expiresAt > Date.now() ? link.code : null;
}
