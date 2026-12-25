import { execFileSync } from "node:child_process";
import { createRequire, registerHooks } from "node:module";
import type { DayDecision, DayWindow, EngineInput, LegacyCapacityInput } from "../../src/index.js";
import type { Projection, Schedule, WeekEngine } from "./friday.js";

export const baseline = "dfee67a536e02685d8d9200a155b9954a1c5a7e1";
export const p1 = "94a5643fce3e3382a0f4fadac0828606585ce9e9";
export const beforeP4 = "f3209c1228d3ee224db0f0476ff8e2867c492fe0";

type OldInput = Omit<EngineInput, "days" | "doneHeavyMinutesToday"> & {
  days: (Omit<DayWindow, "capacity"> & { rest: LegacyCapacityInput["rest"] })[];
  doneHeavyMinutesToday: number;
};

type Inputs = { [baseline]: OldInput; [p1]: EngineInput };
type OriginalFields = Pick<DayDecision, "blocks" | "next" | "bands" | "restKnown" | "outlooks" | "held" | "conflicts"
  | "limitMinutes" | "usedMinutes">;
interface PreviousEngine<T> { projectSchedule: (input: T) => Projection<OriginalFields> }

function isEngine<T>(module: unknown): module is PreviousEngine<T> {
  return typeof module === "object" && module !== null && "projectSchedule" in module && typeof module.projectSchedule === "function";
}

function readEngine<T>(commit: string, read: (load: (file: string) => unknown) => T): T {
  const root = new URL(`./${commit}/`, import.meta.url);
  const hooks = registerHooks({
    resolve(specifier, context, next) {
      const url = new URL(specifier, context.parentURL ?? import.meta.url);
      if (!url.href.startsWith(root.href)) return next(specifier, context);
      return { url: url.href.replace(/\.js$/u, ".ts"), shortCircuit: true };
    },
    load(url, context, next) {
      if (!url.startsWith(root.href)) return next(url, context);
      const path = url.slice(root.href.length);
      const source = execFileSync("git", ["show", `${commit}:backend/rhythm/src/${path}`], { encoding: "utf8" });
      return { format: "module-typescript", source, shortCircuit: true };
    },
  });
  try {
    const require = createRequire(import.meta.url);
    return read(file => require(root.pathname + "day-engine/" + file + ".ts"));
  } finally {
    hooks.deregister();
  }
}

function previous<T extends keyof Inputs>(commit: T) {
  const engine = readEngine(commit, load => load("decide"));
  if (!isEngine<Inputs[T]>(engine)) throw new Error("比較元に projectSchedule がありません");
  return engine.projectSchedule;
}

export function loadP1(): Schedule {
  return previous(p1);
}

export function loadBaseline(): Schedule<OriginalFields> {
  const schedule = previous(baseline);
  return (input, rest) => schedule({
    ...input, doneHeavyMinutesToday: 0,
    days: input.days.map(({ date, free, freeMinutes, dayStart, windDown }, i) => ({
      date, free, freeMinutes, dayStart, windDown, rest: i === 0 ? rest : "unknown",
    })),
  });
}

function isWeekEngine(module: unknown): module is WeekEngine {
  return isEngine<EngineInput>(module) && "tryChange" in module && typeof module.tryChange === "function"
    && "verifyDecision" in module && typeof module.verifyDecision === "function"
    && "remainingTasks" in module && typeof module.remainingTasks === "function";
}

function hasWork(module: unknown): module is { projectWork: (input: EngineInput) => { decision: DayDecision } } {
  return typeof module === "object" && module !== null && "projectWork" in module && typeof module.projectWork === "function";
}

export function loadBeforeP4() {
  return readEngine(beforeP4, load => {
    const api = load("index"), plan = load("decide");
    if (!isWeekEngine(api) || !hasWork(plan)) throw new Error("修正前のエンジンを読み込めません");
    return { ...api, projectWork: plan.projectWork };
  });
}
