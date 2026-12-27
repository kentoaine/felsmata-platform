import { atLocal } from "@felsmata/rhythm";
import { z } from "zod";

const dateOnly = z.iso.date();
const dateTime = z.iso.datetime({ local: true, offset: true });

/** モデルが返した日時を、オフセット付きの ISO にそろえる。オフセットの無い日時は本人のタイムゾーンとして読む。 */
export function normalizeDateTime(value: string | null, timeZone: string, field: "due" | "start" = "due"): string | null {
  const text = value?.normalize("NFKC").trim().replace(" ", "T").replace(/(T\d{2}:\d{2})(?=Z|[+-])/, "$1:00");
  if (!text) return null;
  if (field === "due" && dateOnly.safeParse(text).success) return new Date(atLocal(text, 23 * 60 + 59, timeZone)).toISOString();
  if (!dateTime.safeParse(text).success) return null;
  if (/(?:Z|[+-]\d{2}:\d{2})$/.test(text)) return Number.isNaN(Date.parse(text)) ? null : text;
  const minutes = Number(text.slice(11, 13)) * 60 + Number(text.slice(14, 16));
  return new Date(atLocal(text.slice(0, 10), minutes, timeZone) + Number(text.slice(17)) * 1000).toISOString();
}
