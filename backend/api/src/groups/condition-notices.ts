import { localDate, localMinuteOfDay } from "@felsmata/rhythm";
import { provider, type Connector, type Provider } from "../connectors/connector";
import { configure, noticeService, reconnect } from "../connectors/connector-service";
import type { Env } from "../env";
import { HttpError } from "../http";
import { askChoice } from "../ai/jev";
import { conditionNoticeText, noticeCandidate, noticeQuestion, type NoticeKey, type NoticeResult } from "./notice";

type Service = NonNullable<ReturnType<typeof noticeService>>;
type Batch = { env: Env; service: Service; connectors: ReadonlyMap<Provider, Connector> };
const batchSize = 4;

function noticeDay(env: Env) {
  const now = Date.now();
  const minute = localMinuteOfDay(now, env.TIME_ZONE);
  return minute >= 8 * 60 && minute < 21 * 60 ? localDate(now, env.TIME_ZONE) : undefined;
}

async function deliver({ env, service, connectors }: Batch, key: NoticeKey, name: Provider, revision: number, factsRevision: string) {
  let result: NoticeResult = "skipped";
  try {
    const connector = connectors.get(name);
    if (!connector || noticeDay(env) !== key.day) return result;
    const [row] = await service.prepare(key, name, revision, factsRevision);
    if (!row?.channel_id || row.disabled || row.revision !== revision || noticeDay(env) !== key.day) return result;
    const text = conditionNoticeText(row.display_name, "low");
    try {
      await connector.post({ ...row, groupId: key.group_id }, row.channel_id, text, crypto.randomUUID());
      result = "sent";
    } catch (error) {
      result = error instanceof HttpError && error.status === 429 ? "rate_limited"
        : error instanceof HttpError && error.code === `${name}_delivery_unknown` ? "unknown" : "failed";
      if (reconnect(error, name)) await service.disable(name, key.group_id, revision);
    }
    return result;
  } finally {
    await service.finish(key, name, result);
  }
}

export async function sendConditionNotices(env: Env) {
  const counts = { sent: 0, skipped: 0, failed: 0, rate_limited: 0, unknown: 0 };
  const service = noticeService(env);
  if (!service || !env.TYPESAFE_API_KEY?.trim()) return counts;
  const day = noticeDay(env);
  if (!day) return counts;
  const rows = await service.candidates(day).catch(() => {
    counts.failed++;
    return [];
  });
  if (!rows.length) return counts;
  const connectors = new Map<Provider, Connector>();
  for (const name of provider.options) {
    const connector = await configure(env, name).catch(() => undefined);
    if (connector) connectors.set(name, connector);
  }
  for (const row of rows.slice(0, batchSize)) {
    if (noticeDay(env) !== day) break;
    const candidate = noticeCandidate.safeParse(row);
    if (!candidate.success) { counts.failed++; continue; }
    const key = { ...candidate.data, day };
    try {
      const [decision] = await service.begin(key);
      if (!decision) continue;
      const canPost = provider.options.some(name => decision.targets[name] !== undefined && connectors.has(name));
      if (!canPost || noticeDay(env) !== day || await askChoice(env, noticeQuestion, () => decision.facts) !== "allow") {
        await service.finish(key, null, "skipped");
        counts.skipped++;
        continue;
      }
      for (const name of provider.options) {
        const revision = decision.targets[name];
        if (revision === undefined) continue;
        const result = await deliver({ env, service, connectors }, key, name, revision, decision.facts_revision)
          .catch(() => "failed" as const);
        counts[result]++;
      }
    } catch {
      counts.failed++;
    }
  }
  return counts;
}
