import type { ChooserDecision, ChooserInput, SlotChooser } from "./types.js";

// 空き時間の候補から1つを選ぶ判断だけを OpenAI に任せる。文章は作らせず、選んだ候補の種類だけを JSON で返させる。

const INSTRUCTIONS = [
  "あなたは生活リズムを整えるアプリの判断役です。",
  "空き時間ごとに、与えられた候補（nap / task / walk）から1つだけ選んでください。",
  "優先する考え方: 昨夜の睡眠が短い日は昼過ぎの短い昼寝を優先する。締切が近い作業は夜に回さないよう前倒しする。",
  "それ以外は午後の散歩で体を動かす。候補にない choice は選ばない。文章は書かない。",
].join("\n");

const SCHEMA = {
  type: "object",
  properties: {
    decisions: {
      type: "array",
      items: {
        type: "object",
        properties: {
          slotId: { type: "string" },
          choice: { type: "string", enum: ["nap", "task", "walk"] },
        },
        required: ["slotId", "choice"],
        additionalProperties: false,
      },
    },
  },
  required: ["decisions"],
  additionalProperties: false,
} as const;

export interface OpenAIChooserOptions {
  apiKey: string;
  model: string;
  fetch?: typeof fetch;
  endpoint?: string;
}

interface ResponsesBody {
  output?: { type: string; content?: { type: string; text?: string }[] }[];
}

export function openAIChooser(options: OpenAIChooserOptions): SlotChooser {
  const send = options.fetch ?? fetch;
  return {
    async choose(input: ChooserInput): Promise<ChooserDecision[]> {
      const response = await send(options.endpoint ?? "https://api.openai.com/v1/responses", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({
          model: options.model,
          instructions: INSTRUCTIONS,
          input: JSON.stringify(input),
          text: { format: { type: "json_schema", name: "slot_choices", strict: true, schema: SCHEMA } },
        }),
      });
      if (!response.ok) throw new Error(`openai ${response.status}`);
      const body = (await response.json()) as ResponsesBody;
      const text = body.output?.flatMap((o) => o.content ?? []).find((c) => c.type === "output_text")?.text;
      if (!text) throw new Error("openai: empty output");
      const parsed = JSON.parse(text) as { decisions?: ChooserDecision[] };
      return parsed.decisions ?? [];
    },
  };
}
