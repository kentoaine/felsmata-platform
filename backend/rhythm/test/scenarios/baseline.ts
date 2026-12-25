import { execFileSync } from "node:child_process";
import { createRequire, registerHooks } from "node:module";
import type { DayWindow, EngineInput, LegacyCapacityInput } from "../../src/index.js";
import type { Projection, Schedule } from "./friday.js";

export const baseline = "dfee67a536e02685d8d9200a155b9954a1c5a7e1";
export const p1 = "94a5643fce3e3382a0f4fadac0828606585ce9e9";

type OldInput = Omit<EngineInput, "days" | "doneHeavyMinutesToday"> & {
  days: (Omit<DayWindow, "capacity"> & { rest: LegacyCapacityInput["rest"] })[];
  doneHeavyMinutesToday: number;
};

type Inputs = { [baseline]: OldInput; [p1]: EngineInput };
interface PreviousEngine<T> { projectSchedule: (input: T) => Projection }

function isEngine<T>(module: unknown): module is PreviousEngine<T> {
  return typeof module === "object" && module !== null && "projectSchedule" in module && typeof module.projectSchedule === "function";
}

function engineAt<T extends keyof Inputs>(commit: T): PreviousEngine<Inputs[T]> {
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
    const engine: unknown = createRequire(import.meta.url)(root.pathname + "day-engine/decide.ts");
    if (!isEngine<Inputs[T]>(engine)) throw new Error("比較元に projectSchedule がありません");
    return engine;
  } finally {
    hooks.deregister();
  }
}

export function loadP1(): Schedule {
  return engineAt(p1).projectSchedule;
}

export function loadBaseline(): Schedule {
  const schedule = engineAt(baseline).projectSchedule;
  return (input, rest) => schedule({
    ...input, doneHeavyMinutesToday: 0,
    days: input.days.map(({ date, free, freeMinutes, dayStart, windDown }, i) => ({
      date, free, freeMinutes, dayStart, windDown, rest: i === 0 ? rest : "unknown",
    })),
  });
}
