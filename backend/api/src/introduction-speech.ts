import type { Topic } from "./agent-introduction";
import type { Env } from "./env";
import { HttpError } from "./http";

const questionVoice = "EbuvaInXUGWtpYRUnKLQ";
const replyVoice = "5I5dvUIAoHkJi5p41hL1";
const replies: Record<Topic, string> = {
  coursework: "授業課題に回答する予定です。", report: "レポートを書く予定です。",
  seminar: "ゼミの発表資料を作る予定です。", video_edit: "ユーチューブの動画を編集します。",
  captions: "動画の字幕だけを直します。", social_draft: "今回の投稿は、下書きまでです。",
  student: "学業に取り組んでいます。", research: "研究に取り組んでいます。",
  creator: "動画制作や、エスエヌエスの運用に携わっています。",
  outline_first: "見出しを決めてから、本文を書くそうです。", supplied_media: "支給された素材の編集だけを担当します。",
  small_steps: "小さく区切って進めたいそうです。", morning: "集中しやすいのは、朝の六時から正午だそうです。",
  evening: "集中しやすいのは、夜の六時から十時だそうです。",
};

export function legacyIntroductionSpeech(env: Pick<Env, "ELEVENLABS_API_KEY">, topic?: Topic) {
  return topic ? introductionSpeech(env, "answer", replies[topic])
    : introductionSpeech(env, "question", "いまの仕事と、いつもの進め方、教えてくれる？");
}

export async function introductionSpeech(env: Pick<Env, "ELEVENLABS_API_KEY">, part: "question" | "answer", text: string): Promise<Response> {
  const voice = part === "answer" ? replyVoice : questionVoice;
  const response = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + voice + "?output_format=mp3_44100_64", {
    method: "POST", signal: AbortSignal.timeout(10_000), redirect: "error",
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
