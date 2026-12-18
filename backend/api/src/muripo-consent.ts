import { z } from "zod";

const judgeVersion = "muripo-jev-v1";
const generateVersion = "muripo-sarashina-v1";
const validFor = 180 * 86_400_000;
const timestamp = z.iso.datetime({ offset: true });

export const muripoConsent = z.strictObject({
  muripo_judge_version: z.string().nullable(), muripo_judge_at: z.string().nullable(),
  muripo_generate_version: z.string().nullable(), muripo_generate_at: z.string().nullable(),
});
export const consentChange = z.union([
  z.strictObject({ purpose: z.literal("judge"), enabled: z.literal(true), version: z.literal(judgeVersion) }),
  z.strictObject({ purpose: z.literal("generate"), enabled: z.literal(true), version: z.literal(generateVersion) }),
  z.strictObject({ purpose: z.enum(["judge", "generate"]), enabled: z.literal(false) }),
]);

export function currentConsents(row?: z.infer<typeof muripoConsent>) {
  const now = Date.now();
  function valid(at: string | null) {
    if (!at || !timestamp.safeParse(at).success) return false;
    const age = now - Date.parse(at);
    return age >= 0 && age < validFor;
  }
  return {
    judge: row?.muripo_judge_version === judgeVersion && valid(row.muripo_judge_at),
    generate: row?.muripo_generate_version === generateVersion && valid(row.muripo_generate_at),
  };
}
