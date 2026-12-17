import { FOCUS_MS, withoutInterval, type Block, type FreeWindow, type PlacementCapacity } from "@felsmata/rhythm";

export interface AgreedAction {
  taskId: string;
  stepId: string;
  title: string;
  at: number;
  date: string;
}

/** 合意時刻を変えず、その時刻以降の最初の空きに各タスクの先頭を1個ずつ確保する。 */
export function agreedBlocks(agreements: AgreedAction[], free: FreeWindow[], now: number, capacity: PlacementCapacity) {
  let windows = [...free].sort((a, b) => a.start - b.start);
  const blocks: Block[] = [];
  const ends = new Map<string, number>();
  for (const { taskId, stepId, title, at } of [...agreements].sort((a, b) => a.at - b.at)) {
    if (ends.size >= capacity.maxFocusBlocks) break;
    const window = windows.find(w => Math.max(w.start, at, now) + FOCUS_MS <= w.end);
    if (!window) continue;
    const start = Math.max(window.start, at, now);
    const end = start + FOCUS_MS;
    blocks.push({ kind: "focus", start, end, taskId, stepId, title });
    windows = withoutInterval(windows, { start, end });
    ends.set(taskId, end);
  }
  return { blocks, windows, ends };
}
