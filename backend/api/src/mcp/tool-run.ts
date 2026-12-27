import type { z } from "zod";
import { TOOLS, type ToolContext, type ToolEffect, type ToolOutput } from "./agent-tools";
import { HttpError } from "../http";
import { InsufficientScope, InvalidMcpArguments } from "./mcp-context";

const level: Record<ToolEffect, number> = { read: 0, propose: 1, write: 2 };
const MAX_RESULT_BYTES = 256 * 1024;
const encoder = new TextEncoder();

export type ToolResult =
  | ({ kind: "ok" } & ToolOutput)
  | { kind: "respond_to_model"; code: "unknown_tool" | "result_too_large"; fix: string }
  | { kind: "respond_to_model"; code: "invalid_arguments"; detail: string; fix: string }
  | { kind: "blocked"; code: "insufficient_scope" | "effect_not_allowed" | "forbidden" }
  | { kind: "fatal"; code: "temporarily_unavailable" };

function invalidArguments(error: z.ZodError): ToolResult {
  const detail = error.issues.map(issue => `${issue.path.join(".")} ${issue.code}`).join("; ");
  return { kind: "respond_to_model", code: "invalid_arguments", detail, fix: "道具の入力形式に合わせて項目と値を直してください。" };
}

export async function runTool(name: string, rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
  if (!tool?.surfaces.includes(ctx.surface)) {
    return { kind: "respond_to_model", code: "unknown_tool", fix: "この一覧にある道具の名前を指定してください。" };
  }
  if (level[tool.effect] > level[ctx.maxEffect]) return { kind: "blocked", code: "effect_not_allowed" };

  try {
    const input = tool.input.safeParse(rawArgs);
    if (!input.success) return invalidArguments(input.error);
    const { beforeReply, ...output } = await tool.run(ctx, input.data);
    if (encoder.encode(JSON.stringify(output)).byteLength > MAX_RESULT_BYTES) {
      return { kind: "respond_to_model", code: "result_too_large", fix: "対象や期間を絞ってください。" };
    }
    await beforeReply?.();
    return { kind: "ok", ...output };
  } catch (error) {
    if (error instanceof InvalidMcpArguments) return invalidArguments(error.validation);
    if (error instanceof InsufficientScope) return { kind: "blocked", code: "insufficient_scope" };
    if (error instanceof HttpError && (error.status === 401 || error.status === 403)) {
      return { kind: "blocked", code: "forbidden" };
    }
    return { kind: "fatal", code: "temporarily_unavailable" };
  }
}
