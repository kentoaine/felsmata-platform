import { z } from "zod";
import { containsPersonalData } from "./personal-data";
import { canSendToSarashina } from "./sarashina";
import { healthAdvice } from "./task-tree";

export function externalText(text: string, max: number): string {
  const clean = text.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/gu, " ").trim();
  return Array.from(clean).slice(0, max).join("");
}

export function externalField(max: number) {
  return z.string().min(1).refine(value => value.length <= max * 2 && !/\p{Cs}/u.test(value)
    && Array.from(value).length <= max && !containsPersonalData(value))
    .meta({ maxLength: max }).transform(value => externalText(value, max)).pipe(z.string().min(1));
}

export function taskContent(value: string) {
  const normalized = value.normalize("NFKC").replace(/\p{Cf}/gu, "");
  const compact = normalized.replace(/\s+/gu, "");
  return canSendToSarashina(value) && !healthAdvice(compact, normalized)
    && !/酸素飽和度|血中濃度|気分が悪|安静時|spo2|mmhg|bloodpressure|bloodsugar|heartrate|headache|fatigue|unwell|fever|sleepdebt|exhausted/iu.test(compact);
}

function httpsLink(purpose: "material" | "session") {
  return z.string().max(2048).regex(/^https:\/\/[^/\\?#\s\p{Cc}\p{Cf}][^\\\s\p{Cc}\p{Cf}]*$/u)
    .refine(value => {
      if (value.length > 2048 || !URL.canParse(value)) return false;
      const url = new URL(value);
      if (!url.hostname || url.username || url.password || /^https:\/\/@/u.test(value)) return false;
      try {
        const decoded = decodeURIComponent(value);
        if (/[\p{Cc}\p{Cf}\p{Cs}]/u.test(decoded)) return false;
        const id = url.pathname.split("/").at(-1);
        if (purpose === "session" && id && z.uuid().safeParse(id).success) {
          const start = value.search(/[?#]/u);
          const path = start < 0 ? value : value.slice(0, start);
          if (path.endsWith("/" + id)) return taskContent(decodeURIComponent(path.slice(0, -id.length) + "session" + value.slice(path.length)));
        }
        return taskContent(decoded);
      } catch {
        return false;
      }
    }).transform(value => new URL(value).href).pipe(z.string().max(2048));
}

export const materialUrl = httpsLink("material");

function resumeTarget(value: string) {
  const id = value.split(/[ /]/u).at(-1);
  return z.uuid().safeParse(id).success || taskContent(value);
}
const appSession = z.string().max(2048).regex(/^(?:claude:\/\/code\/|codex:\/\/threads\/)[A-Za-z0-9][A-Za-z0-9._-]*$/u)
  .refine(resumeTarget);
const resumeCommand = z.string().max(200)
  .regex(/^(?:claude --resume|codex resume|grok --resume|muse resume) [A-Za-z0-9][A-Za-z0-9._-]*$/u)
  .refine(resumeTarget);

export const preparationSession = z.strictObject({
  title: externalField(60).refine(taskContent).describe("この作業を見分ける短い題。60字まで"),
  url: z.union([httpsLink("session"), appSession]).optional().describe("作業の https URL、claude://code/ID または codex://threads/ID"),
  command: resumeCommand.optional().describe("claude --resume ID、codex resume ID、grok --resume ID、muse resume ID のいずれか"),
}).refine(value => !!value.url || !!value.command);
