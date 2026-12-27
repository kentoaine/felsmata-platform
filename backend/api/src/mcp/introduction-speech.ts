import type { Env } from "../env";
import { HttpError } from "../http";

const questionVoice = "EbuvaInXUGWtpYRUnKLQ";
const replyVoice = "5I5dvUIAoHkJi5p41hL1";

export async function introductionSpeech(env: Pick<Env, "ELEVENLABS_API_KEY">, part: "question" | "answer", text: string): Promise<Response> {
  const voice = part === "answer" ? replyVoice : questionVoice;
  const response = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + voice + "?output_format=mp3_44100_64", {
    method: "POST", signal: AbortSignal.timeout(10_000), redirect: "manual",
    headers: { "xi-api-key": env.ELEVENLABS_API_KEY, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({
      text, language_code: "ja", model_id: "eleven_v4_turbo",
      voice_settings: { stability: 0.54, similarity_boost: 0.75, speed: part === "answer" ? 0.98 : 0.96 },
    }),
  }).catch(() => undefined);
  if (!response?.ok || !response.body || !/^audio\/mpeg(?:;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
    await response?.body?.cancel();
    throw new HttpError(502, "speech_unavailable");
  }
  return new Response(response.body, { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" } });
}
