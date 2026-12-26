import { z } from "zod";
import type { Db } from "../db";

// 他人に見せる段階だけを扱う。点数・回復の軸・実測値は、DB から来ても strictObject が拒んで 502 になる。
const uuid = z.uuid();
const timestamp = z.iso.datetime({ offset: true });
const level = z.enum(["good", "steady", "low"]);
const band = z.enum(["high", "mid", "low"]).nullable();

const unshared = { level: z.null(), sleep_band: z.null(), schedule_band: z.null(), updated_at: z.null() };
const conditionRow = z.discriminatedUnion("state", [
  z.strictObject({ user_id: uuid, state: z.literal("hidden"), ...unshared }),
  z.strictObject({ user_id: uuid, state: z.literal("waiting"), ...unshared }),
  // updated_at は本人が直接書ける。読めない時刻の1行で全員の応答を止めないよう、toMember で waiting にする。
  z.strictObject({ user_id: uuid, state: z.literal("shared"), level, sleep_band: band, schedule_band: band, updated_at: z.string() }),
]);

function toMember(row: z.infer<typeof conditionRow>) {
  if (row.state !== "shared") return { user_id: row.user_id, state: row.state };
  if (!timestamp.safeParse(row.updated_at).success) return { user_id: row.user_id, state: "waiting" as const };
  const { sleep_band: sleep, schedule_band: schedule } = row;
  // 関数は範囲を返さない。軸の段階が両方とも無いときは、総合だけの共有と同じ形で返す。
  const axes = sleep === null && schedule === null ? null : { sleep, schedule };
  return { user_id: row.user_id, state: row.state, level: row.level, axes, updated_at: row.updated_at };
}

export async function loadGroupConditions(db: Db, groupId: string) {
  const rows = await db.rpc("fm_group_condition_shares", { p_group_id: groupId }, z.array(conditionRow));
  return rows.map(toMember);
}
