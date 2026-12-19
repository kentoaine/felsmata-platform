import { z } from "zod";
import { canSendToSarashina, suitableTitle } from "./sarashina";
import { healthAdvice } from "./task-tree";

export function externalText(text: string, max: number): string {
  const clean = text.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/gu, " ").trim();
  return Array.from(clean).slice(0, max).join("");
}

export function externalField(max: number) {
  return z.string().min(1).refine(value => value.length <= max * 2 && !/\p{Cs}/u.test(value) && Array.from(value).length <= max)
    .meta({ maxLength: max }).transform(value => externalText(value, max)).pipe(z.string().min(1));
}

export function taskContent(value: string) {
  const normalized = value.normalize("NFKC").replace(/\p{Cf}/gu, "");
  const compact = normalized.replace(/\s+/gu, "");
  return suitableTitle(normalized) && !healthAdvice(compact, normalized)
    && !/酸素飽和度|血中濃度|気分が悪|動悸|息切れ|安静時|spo2|mmhg|bloodpressure|bloodsugar|heartrate|headache|fatigue|unwell|fever|sleepdebt|exhausted/iu.test(compact);
}

export function safeMaterial(value: string) {
  return taskContent(value) && canSendToSarashina(value);
}

export const materialUrl = z.string().max(2048).regex(/^https:\/\/[^/\\?#\s\p{Cc}\p{Cf}][^\\\s\p{Cc}\p{Cf}]*$/u)
  .refine(value => {
    if (value.length > 2048 || !URL.canParse(value)) return false;
    const url = new URL(value);
    if (!url.hostname || url.username || url.password || /^https:\/\/@/u.test(value)) return false;
    try {
      const decoded = decodeURIComponent(value);
      return !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(decoded) && safeMaterial(decoded);
    } catch {
      return false;
    }
  }).transform(value => new URL(value).href).pipe(z.string().max(2048));
