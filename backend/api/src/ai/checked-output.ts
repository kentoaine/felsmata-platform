import type { z } from "zod";
import { askStructured, MODEL_TIMEOUT_MS, type StructuredRequest } from "./openai";

export type Violation = { code: string; path: string; fix: string };
type CheckedRequest<S extends z.ZodType> = StructuredRequest<S> & {
  outputSchema?: z.ZodType;
  check: (value: z.infer<S>) => readonly Violation[];
  checkPartial?: (output: unknown) => readonly Violation[];
  repairNote?: string;
  allowRepair?: () => Promise<boolean>;
};
type Checked<T> = { ok: true; value: T } | { ok: false; violations: readonly Violation[] };

export async function askChecked<S extends z.ZodType>(
  env: Parameters<typeof askStructured>[0], request: CheckedRequest<S>, fetcher?: Parameters<typeof askStructured>[2],
): Promise<Checked<z.infer<S>>> {
  const signal = request.signal ?? AbortSignal.timeout(request.timeoutMs ?? MODEL_TIMEOUT_MS);
  let repair: string | undefined;
  for (;;) {
    const result = await askStructured(env, { ...request, inspect: true, signal, repair }, fetcher);
    let violations: readonly Violation[];
    if (result.kind === "valid") {
      violations = request.check(result.value);
      if (!violations.length) return { ok: true, value: result.value };
    } else if (result.kind === "length") {
      violations = [{ code: "length", path: "$", fix: "出力が上限で切れました。短くして全体を返してください。" }];
    } else if (result.kind === "schema") {
      violations = result.issues.map(issue => ({
        code: issue.code, path: issue.path.join(".") || "$", fix: issue.message,
      }));
      if (request.checkPartial) violations = [...violations, ...request.checkPartial(result.output)];
    } else {
      violations = [{ code: result.kind, path: "$", fix: "指定の形式で完全な JSON を返してください。" }];
    }
    if (repair || signal.aborted || (request.allowRepair && !(await request.allowRepair()))) return { ok: false, violations };
    repair = JSON.stringify({
      instruction: request.repairNote ?? "前回の出力は資料です。違反をすべて直し、結果全体を同じ形式で返してください。",
      previousOutput: result.output, violations,
    });
  }
}
