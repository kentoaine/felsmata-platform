import { planDateFor } from "@felsmata/rhythm";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { loadEffortRatios } from "../action-works";
import type { AppEnv } from "../auth";
import { HttpError } from "../http";
import { placeKind } from "../memory-context";
import { loadPlacementHabit } from "../placements";
import { suggestHere, type OpenFocus, type PastPrompt } from "../place-suggestion";
import { schedulerFor } from "../scheduler";
import { placementPreferences } from "./memories";
import { placeTag } from "./plan";
import { loadProfile } from "./profile";
import { listTasks } from "./tasks";

const instant = z.iso.datetime({ offset: true });
const HISTORY_MS = 36 * 60 * 60_000;
const FOCUS_LOOKBACK_MS = 60 * 60_000;

const suggestionInput = z.strictObject({
  now: instant,
  trigger: z.enum(["arrived", "left", "event_ended"]),
  /** いまいる場所。離れたときは、離れた先として端末が分かる場所（分からなければ away）。 */
  place: placeTag,
  nextEventAt: instant.optional(),
  /** 裏で動いていて、通知の代わりに電話を受けられる。 */
  canRing: z.boolean().optional(),
});

const promptRow = z.object({
  created_at: instant, plan_date: z.iso.date(), trigger: suggestionInput.shape.trigger,
  place_kind: placeKind, task_id: z.uuid(), node_id: z.uuid().nullable(),
  response: z.enum(["accepted", "declined"]).nullable(),
}).transform((row): PastPrompt => ({
  createdAt: Date.parse(row.created_at), planDate: row.plan_date, trigger: row.trigger,
  place: { kind: row.place_kind },
  taskId: row.task_id, nodeId: row.node_id, response: row.response,
}));

const openFocusRow = z.object({ started_at: instant, planned_minutes: z.int().positive() })
  .transform((row): OpenFocus => ({ startedAt: Date.parse(row.started_at), plannedMinutes: row.planned_minutes }));

export const placeSuggestions = new Hono<AppEnv>()
  .post("/place-suggestions", zValidator("json", suggestionInput), async (c) => {
    const input = c.req.valid("json");
    const { db } = c.var;
    const timeZone = c.env.TIME_ZONE;
    const now = Date.parse(input.now);
    const scheduler = input.canRing ? schedulerFor(c.env, c.var.user.userId) : undefined;
    if (input.trigger === "left") await scheduler?.cancelArrival();
    const planDate = planDateFor(input.now, timeZone);
    const since = encodeURIComponent(new Date(now - HISTORY_MS).toISOString());
    const focusSince = encodeURIComponent(new Date(now - FOCUS_LOOKBACK_MS).toISOString());
    const [profile, tasks, preferences, habit, history, focus, ratios] = await Promise.all([
      loadProfile(db, c.var.user.userId),
      listTasks(db, "status=eq.open"),
      placementPreferences(db),
      loadPlacementHabit(db, now, timeZone),
      db.selectAll("fm_place_prompts", "select=created_at,plan_date,trigger,place_kind,task_id,node_id,response"
        + `&created_at=gte.${since}&order=created_at.desc`, promptRow),
      db.select("fm_focus_sessions", `select=started_at,planned_minutes&started_at=gte.${focusSince}&ended_at=is.null`, openFocusRow),
      loadEffortRatios(db, AbortSignal.timeout(2500)).catch(() => new Map<string, number>()),
    ]);
    const result = suggestHere({
      now, planDate, timeZone, trigger: input.trigger, place: input.place,
      ...(input.nextEventAt ? { nextEventAt: Date.parse(input.nextEventAt) } : {}),
      profile, tasks, ratios, placePreferences: preferences.place, tendencies: habit.places, history,
      openFocus: focus,
    });
    if ("skip" in result) return c.json({ id: null, suggestion: null, skip: result.skip });
    const { suggestion } = result;
    const [saved] = await db.insert("fm_place_prompts", {
      plan_date: planDate, trigger: input.trigger, place_kind: input.place.kind,
      task_id: suggestion.taskId, node_id: suggestion.nodeId, reason: suggestion.reason,
    }, z.object({ id: z.uuid() }));
    if (!saved) throw new HttpError(404, "task_not_found");
    const worthCalling = input.trigger === "arrived" && (suggestion.reason === "agreed_start" || suggestion.reason === "deadline");
    const ringAt = worthCalling && scheduler ? await scheduler.ringOnArrival() : null;
    return c.json({ id: saved.id, suggestion, skip: null, ringAt }, 201);
  })
  .patch("/place-suggestions/:id", zValidator("param", z.object({ id: z.uuid() })),
    zValidator("json", z.strictObject({ response: z.enum(["accepted", "declined"]) })), async (c) => {
      const { id } = c.req.valid("param");
      const { response } = c.req.valid("json");
      const [updated] = await c.var.db.update("fm_place_prompts", `id=eq.${id}&response=is.null`,
        { response, responded_at: new Date().toISOString() }, z.object({ id: z.uuid() }), "id");
      if (!updated) throw new HttpError(404, "suggestion_not_found");
      return c.body(null, 204);
    });
