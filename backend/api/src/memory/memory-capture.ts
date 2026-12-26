import { z } from "zod";
import type { Db } from "../db";
import { derivedIds } from "../hash";
import type { Pending } from "./memory-intake";

type Source = "paste" | "share" | "manual" | "answer" | "call";
type Task = { title: string; due_at: string | null; evidence: string | null };

export async function captureFor(db: Db, source: Source, seed: string) {
  const [captureIdFor, taskIdFor, contextIdFor] = await Promise.all([
    derivedIds(`ingestion:${seed}`), derivedIds(`ingestion-task:${seed}`), derivedIds(`ingestion-context:${seed}`),
  ]);
  const id = captureIdFor(0);
  return {
    taskIdFor, contextIdFor,
    async processed() {
      const [row] = await db.select("fm_captures", `select=capture_id&capture_id=eq.${id}`, z.object({ capture_id: z.uuid() }));
      return !!row;
    },
    async save(items: Pending[], tasks: Task[] = []) {
      return db.rpc("fm_save_ingestion", {
        p_capture_id: id, p_source: source,
        p_items: items.map((item, index) => ({ ...item, id: contextIdFor(index) })),
        p_tasks: tasks.map((task, index) => ({ ...task, id: taskIdFor(index) })),
      }, z.boolean());
    },
  };
}
