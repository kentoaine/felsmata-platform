import { describe, expect, it } from "vitest";
import { TASK_KIND_TABLE, taskKindSpec } from "../src/task-kind-table.js";
import { MAX_TASK_MINUTES, TASK_KINDS, estimateTask, planSteps, type TaskKindSpec } from "../src/task-kinds.js";

const chars = (text: string) => Array.from(text).length;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

function stepsWithout(spec: TaskKindSpec, ...skip: string[]) {
  const weights = skip.map(phaseKey => ({ phaseKey, multiplier: 1, skip: true }));
  return planSteps(estimateTask(spec, null, weights), { byPhase: new Map(), unassigned: 0 });
}

describe("task kind table", () => {
  it("covers the seventeen kinds once in display order", () => {
    expect(TASK_KINDS).toEqual([
      "report", "lab_report", "problemset", "coursework", "exam", "literature", "slides", "rehearsal", "seminar", "progress",
      "meeting", "youtube", "reel", "social_post", "proposal", "admin", "coordination",
    ]);
    expect(TASK_KIND_TABLE.map(spec => spec.kind)).toEqual([...TASK_KINDS]);
    expect(taskKindSpec("report").label).toBe("文章レポート");
    expect(taskKindSpec("problemset").label).toBe("問題を解く課題");
    expect(taskKindSpec("exam").label).toBe("試験勉強");
  });

  it("授業のワークシートは回答だけなら一歩で済み、LMSに出すときは提出済みまで確かめる", () => {
    const spec = taskKindSpec("coursework");
    expect(spec).toMatchObject({ label: "授業課題", unit: "件", defaultQuantity: 1 });
    expect(spec.useWhen).toMatch(/ワークシート.*LMS/u);
    expect(spec.useWhen).toMatch(/字数.*計算.*実験.*試験勉強.*除く/u);
    const full = estimateTask(spec, null, []);
    expect(full.totalMinutes).toBe(20);
    expect(full.phases.map(phase => phase.key)).toEqual(["requirements", "answer", "submit"]);
    expect(full.phases.at(-1)?.todo).toContain("提出済み");
    const steps = stepsWithout(spec, "requirements", "submit");
    expect(steps).toMatchObject([{ phaseKey: "answer", minutes: 10 }]);
    expect(steps[0]?.title).toContain("回答");
  });

  it("投稿文の作成だけなら下書きで終え、確認依頼と投稿・予約を別々に省ける", () => {
    const spec = taskKindSpec("social_post");
    expect(spec).toMatchObject({ label: "SNS投稿", unit: "件", defaultQuantity: 1 });
    expect(estimateTask(spec, null, []).totalMinutes).toBe(25);
    const draft = stepsWithout(spec, "preview", "review", "publish");
    expect(draft).toMatchObject([{ phaseKey: "draft", minutes: 10 }]);
    expect(draft[0]?.title).toContain("下書き");
    expect(stepsWithout(spec, "publish").map(step => step.phaseKey)).toEqual(["draft", "preview", "review"]);
    expect(stepsWithout(spec, "review").map(step => step.phaseKey)).toEqual(["draft", "preview", "publish"]);
    expect(spec.phases[0]?.todo).toMatch(/支給素材.*下書き.*保存/u);
    expect(spec.phases.at(-1)?.todo).toMatch(/自分で.*決める/u);
    expect(spec.hearingQuestions.join()).toMatch(/下書き.*投稿.*予約/u);
  });

  it.each([
    ["report", "字", /字数.*文章/u, ["draft", "polish"]],
    ["lab_report", "ページ", /実験.*データ.*考察/u, ["data", "results", "discussion", "polish"]],
    ["problemset", "問", /計算.*証明/u, ["solve", "check"]],
    ["exam", "講義1回分", /試験.*持ち込み/u, ["scope", "practice"]],
    ["seminar", "枚", /論文.*紹介/u, ["outline", "build", "review"]],
    ["progress", "枚", /研究.*前回/u, ["diff", "build", "review"]],
  ] as const)("%s は任意の工程をすべて省いても、専用の作業が残る", (kind, unit, useWhen, essential) => {
    const spec = taskKindSpec(kind);
    expect(spec.unit).toBe(unit);
    expect(spec.useWhen).toMatch(useWhen);
    const estimate = estimateTask(spec, null, spec.phases.map(({ key }) => ({ phaseKey: key, multiplier: 1, skip: true })));
    expect(estimate.phases.filter(phase => !phase.skipped).map(phase => phase.key)).toEqual(essential);
  });

  it.each(["youtube", "reel"] as const)("%s は支給素材の確認から始め、修正後の動画を納品する", kind => {
    const spec = taskKindSpec(kind);
    expect(spec.phases[0]?.steps[0]).toContain("支給");
    expect(spec.phases.at(-1)?.todo).toMatch(/修正.*納品/u);
    expect(spec.hearingQuestions.join()).toContain("修正");
    const actions = spec.phases.flatMap(phase => [phase.name, phase.todo, ...phase.steps]);
    expect(actions.join()).not.toMatch(/企画|台本を書く|撮影|サムネ|投稿|公開/u);
  });

  it("offers an optional reference sheet between reading and practice", () => {
    const exam = taskKindSpec("exam");
    expect(exam.phases.map(phase => phase.key)).toEqual(["scope", "read", "sheet", "practice", "spaced", "final"]);
    expect(exam.phases[2]).toMatchObject({ name: "持ち込み資料を作る", skippable: true });
    expect(exam.phases[3]?.steps.join()).toContain("持ち込み資料があれば");
    expect(exam.hearingQuestions).toContain("持ち込みできる資料はありますか?");
  });

  describe.each(TASK_KIND_TABLE)("$kind", spec => {
    it("has at least one phase that cannot be skipped", () => {
      expect(spec.phases.some(entry => !entry.skippable)).toBe(true);
    });
    it("has unique, well-formed keys and bounded text", () => {
      const keys = spec.phases.map(entry => entry.key);
      expect(new Set(keys).size).toBe(keys.length);
      expect(spec.phases.length).toBeLessThanOrEqual(12);
      for (const entry of spec.phases) {
        expect(entry.key).toMatch(/^[a-z][a-z0-9_]{1,31}$/u);
        expect(chars(entry.name)).toBeGreaterThan(0);
        expect(chars(entry.name)).toBeLessThanOrEqual(60);
        expect(chars(entry.todo)).toBeGreaterThan(0);
        expect(chars(entry.todo)).toBeLessThanOrEqual(120);
        expect(entry.fixedMinutes).toBeGreaterThanOrEqual(0);
        expect(entry.minutesPerUnit).toBeGreaterThanOrEqual(0);
      }
    });
    it("says in one or two short sentences when the kind applies", () => {
      expect(chars(spec.useWhen)).toBeGreaterThan(0);
      expect(chars(spec.useWhen)).toBeLessThanOrEqual(60);
    });
    it("gives each phase two to five distinct, nonempty action examples of up to 60 characters", () => {
      for (const { key, steps } of spec.phases) {
        expect(steps.length, key).toBeGreaterThanOrEqual(2);
        expect(steps.length, key).toBeLessThanOrEqual(5);
        expect(new Set(steps.map(step => step.trim())).size, key).toBe(steps.length);
        for (const step of steps) {
          expect(step.trim(), key).not.toBe("");
          expect(chars(step), step).toBeLessThanOrEqual(60);
        }
      }
    });
    it("stays within 2,400 minutes at the largest quantity", () => {
      expect(Number.isInteger(spec.maxQuantity)).toBe(true);
      expect(spec.defaultQuantity).toBeGreaterThanOrEqual(1);
      expect(spec.defaultQuantity).toBeLessThanOrEqual(spec.maxQuantity);
      const atMax = estimateTask(spec, spec.maxQuantity, []);
      expect(atMax.capped).toBe(false);
      expect(sum(atMax.phases.map(entry => entry.baseMinutes))).toBeLessThanOrEqual(MAX_TASK_MINUTES);
      expect(estimateTask(spec, 1, []).totalMinutes).toBeGreaterThanOrEqual(5);
    });
    it("lists only sources with a url and asks at least one question", () => {
      for (const source of spec.sources) expect(source.url).toMatch(/^https:\/\//u);
      expect(spec.hearingQuestions.length).toBeGreaterThan(0);
    });
  });

  it("shows no source for the kinds whose numbers have no research behind them", () => {
    const unsourced = TASK_KIND_TABLE.filter(spec => spec.sources.length === 0).map(spec => spec.kind);
    expect(unsourced).toEqual([
      "lab_report", "coursework", "slides", "rehearsal", "seminar", "progress", "youtube", "reel", "social_post", "proposal", "coordination",
    ]);
  });

  it("counts a report in characters, so 2,000 characters is the default and 21,000 is out of range", () => {
    const report = taskKindSpec("report");
    expect(report.unit).toBe("字");
    expect(estimateTask(report, null, []).totalMinutes).toBe(285);
    expect(() => estimateTask(report, 21000, [])).toThrow(RangeError);
  });

  it("puts 20 slides at about three hours, as the person estimated", () => {
    const total = estimateTask(taskKindSpec("slides"), 20, []).totalMinutes;
    expect(total).toBeGreaterThanOrEqual(150);
    expect(total).toBeLessThanOrEqual(210);
  });

  it("splits a default-sized plan into steps without losing any minutes", () => {
    for (const spec of TASK_KIND_TABLE) {
      const estimate = estimateTask(spec, null, []);
      const steps = planSteps(estimate, { byPhase: new Map(), unassigned: 0 });
      expect(sum(steps.map(step => step.minutes))).toBe(estimate.totalMinutes);
      expect(steps.length).toBeLessThanOrEqual(120);
    }
  });
});
