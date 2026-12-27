import { z } from "zod";

/** 通話の中で AI が出した「いつ、何を、何分」の案。計画の検査を通ったものだけが入る。 */
export const callOffer = z.object({
  id: z.string().min(1).max(64),
  taskId: z.uuid().optional(),
  actionId: z.uuid().optional(),
  title: z.string().min(1).max(120),
  startAt: z.iso.datetime({ offset: true }),
  minutes: z.number().int().min(5).max(480),
  spoken: z.string().min(1).max(120),
  source: z.enum(["brief", "tool"]),
});
export type CallOffer = z.infer<typeof callOffer>;
