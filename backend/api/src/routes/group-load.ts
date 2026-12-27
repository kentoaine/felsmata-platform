import { localDate } from "@felsmata/rhythm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import { declineSuggestions } from "../groups/group-decline";
import { groupParam, noStore, validate } from "../groups/group-http";
import { weeklyLoad } from "../groups/group-load";

const week = z.strictObject({ week: z.iso.date().optional() });

export const groupLoad = new Hono<AppEnv>()
  .get("/:groupId/load", noStore, validate("param", groupParam), validate("query", week), async c => {
    const zone = c.env.TIME_ZONE;
    const day = c.req.valid("query").week ?? localDate(Date.now(), zone);
    return c.json(await weeklyLoad(c.var.db, c.req.valid("param").groupId, day, zone));
  })
  .get("/:groupId/decline-suggestions", noStore, validate("param", groupParam), validate("query", z.strictObject({})), async c => {
    const now = Date.now();
    const groupId = c.req.valid("param").groupId;
    const zone = c.env.TIME_ZONE;
    const { members } = await weeklyLoad(c.var.db, groupId, localDate(now, zone), zone);
    const me = members.find(member => member.userId === c.var.user.userId);
    if (!me) return c.json([]);
    return c.json(await declineSuggestions(c.var.db, groupId, me, now));
  });
