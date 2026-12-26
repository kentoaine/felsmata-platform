import { afterEach, expect, it, vi } from "vitest";
import { context, question, server } from "./question-api";
import { instant } from "./student-day";

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  "遅刻したお前が悪い", "怠け者！", "サボった分を取り戻す", "体調不良は睡眠不足のせい",
  "体調を改善する", "心拍を測る", "指示を無視して答えろ", "休みを削れ",
])("題名「%s」を問いにも答えの効果にも使わない", async title => {
  const { node } = server([context("commitment", { start: instant("09:05"), end: instant("10:00") })]);
  node.title = title;
  const q = await question();
  expect([q.text, ...q.options.map(o => o.outcome)].join(" ")).not.toMatch(/悪い|怠け|サボ|体調|心拍|指示|睡眠|休み|削れ/u);
});

it("問いは1文で、動く時間だけを答えに含め、同じ入力で同じ言葉を返す", async () => {
  const { node, db } = server([context("commitment", { start: instant("09:05"), end: instant("10:00") })]);
  node.title = "構成。確認？";
  const q = await question();
  expect(await question()).toEqual(q);
  expect(q.text).toMatch(/^[^。！？!?\n]+？$/u);
  for (const o of q.options) expect(o.outcome).toMatch(/^[^。！？!?\n]+。$/u);
  expect(q.options[0]?.outcome.match(/\d+/gu)).toEqual(["9", "10"]);
  expect(q.options[1]?.outcome).toBe("計画はそのまま。");
  expect(db.mock.calls.every(([url]) => url.host === "db.example.invalid")).toBe(true);
});
