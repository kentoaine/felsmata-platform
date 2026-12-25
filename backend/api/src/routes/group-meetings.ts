import { atLocal, localDate } from "@felsmata/rhythm";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../auth";
import type { Db } from "../db";
import { groupFilter, groupParam, noStore, one, validate } from "../group-http";
import { HttpError } from "../http";

const uuid = z.uuid();
const itemParam = groupParam.extend({ meetingId: uuid });
const timestamp = z.iso.datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const meetingUrl = z.string().trim().max(2048)
  .regex(/^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::[0-9]{1,5})?(?:[/?#][^\s\\\p{Cc}]*)?$/iu)
  .refine(value => URL.canParse(value) && new URL(value).port !== "0");
const fields = z.strictObject({
  title: z.string().trim().regex(/^.{1,120}$/su),
  start_at: timestamp,
  end_at: timestamp,
  meeting_url: meetingUrl.nullable().optional(),
  participant_ids: z.array(uuid).refine(ids => new Set(ids.map(id => id.toLowerCase())).size === ids.length).optional(),
});
function validDuration({ start_at, end_at }: { start_at?: string; end_at?: string }) {
  if (!start_at || !end_at) return true;
  const duration = Date.parse(end_at) - Date.parse(start_at);
  return duration > 0 && duration <= 86_400_000;
}
const googleEventKey = z.string().regex(/^[0-9a-f]{64}$/);
const create = fields.extend({ google_event_key: googleEventKey.optional() })
  .refine(validDuration).refine(values => !values.google_event_key || !values.participant_ids?.length);
const patch = fields.partial().refine(values => Object.keys(values).length > 0).refine(validDuration);
const query = z.strictObject({
  from: timestamp.optional(), to: timestamp.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
const saved = z.object({ id: uuid });
const attendance = z.enum(["attending", "declined", "async"]).nullable();
const reply = z.strictObject({ attendance, previous: attendance.optional() });
const meeting = z.object({
  id: uuid, group_id: uuid, title: z.string(), start_at: timestamp, end_at: timestamp, meeting_url: meetingUrl.nullable(),
  created_by: uuid, created_at: timestamp, updated_at: timestamp,
  participants: z.array(z.object({ user_id: uuid, attendance: attendance.optional() })),
});
const select = "select=id,group_id,title,start_at,end_at,meeting_url,created_by,created_at,updated_at,participants:fm_group_meeting_participants(*)";
const itemFilter = ({ groupId, meetingId }: z.infer<typeof itemParam>) => `${groupFilter(groupId)}&id=eq.${meetingId}`;

async function saveMeeting(db: Db, groupId: string, meetingId: string | null, values: z.infer<typeof create> | z.infer<typeof patch>) {
  const { participant_ids, ...changes } = values;
  return one(await db.rpc("fm_group_save_meeting", {
    p_group_id: groupId, p_meeting_id: meetingId, p_fields: changes, p_participant_ids: participant_ids,
  }, z.array(saved)));
}

export const groupMeetings = new Hono<AppEnv>()
  .get("/:groupId/meetings", noStore, validate("param", groupParam), validate("query", query), async c => {
    const { from, to, limit, offset } = c.req.valid("query");
    const zone = c.env.TIME_ZONE;
    const start = from ? Date.parse(from) : atLocal(localDate(Date.now(), zone), 0, zone);
    if (to && Date.parse(to) <= start) throw new HttpError(400, "invalid_input");
    const filters = [groupFilter(c.req.valid("param").groupId), `end_at=gt.${new Date(start).toISOString()}`];
    if (to) filters.push(`start_at=lt.${new Date(to).toISOString()}`);
    const params = `${select}&${filters.join("&")}&order=start_at.asc,id.asc&limit=${String(limit + 1)}&offset=${String(offset)}`;
    const rows = await c.var.db.select("fm_group_meetings", params, meeting);
    return c.json({ meetings: rows.slice(0, limit), has_more: rows.length > limit });
  })
  .get("/:groupId/meetings/google-imports", noStore, validate("param", groupParam), validate("query", z.strictObject({})), async c => {
    const filter = groupFilter(c.req.valid("param").groupId);
    const rows = await c.var.db.selectAll("fm_group_meetings",
      `select=google_event_key&${filter}&google_event_key=not.is.null&order=google_event_key.asc`,
      z.object({ google_event_key: googleEventKey }));
    return c.json({ google_event_keys: rows.map(row => row.google_event_key) });
  })
  .get("/:groupId/meetings/:meetingId", noStore, validate("param", itemParam), async c => {
    const filter = itemFilter(c.req.valid("param"));
    return c.json(one(await c.var.db.select("fm_group_meetings", `${select}&${filter}`, meeting)));
  })
  .post("/:groupId/meetings", validate("param", groupParam), validate("json", create), async c =>
    c.json(await saveMeeting(c.var.db, c.req.valid("param").groupId, null, c.req.valid("json")), 201))
  .put("/:groupId/meetings/:meetingId/attendance", noStore, validate("param", itemParam),
    validate("query", z.strictObject({})), validate("json", reply), async c => {
      const { groupId, meetingId } = c.req.valid("param");
      const filter = `${groupFilter(groupId)}&meeting_id=eq.${meetingId}&user_id=eq.${c.var.user.userId}`;
      const { attendance: answer, previous } = c.req.valid("json");
      const condition = previous === undefined ? "" : "&attendance=" + (previous === null ? "is.null" : "eq." + previous);
      return c.json(one(await c.var.db.update("fm_group_meeting_participants", filter + condition, { attendance: answer },
        z.object({ attendance }), "attendance")));
    })
  .patch("/:groupId/meetings/:meetingId", validate("param", itemParam), validate("json", patch), async c => {
    const { groupId, meetingId } = c.req.valid("param");
    return c.json(await saveMeeting(c.var.db, groupId, meetingId, c.req.valid("json")));
  })
  .delete("/:groupId/meetings/:meetingId", validate("param", itemParam), async c => {
    await c.var.db.remove("fm_group_meetings", itemFilter(c.req.valid("param")), "id");
    return c.body(null, 204);
  });
