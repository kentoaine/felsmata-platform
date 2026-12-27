import { expect, it } from "vitest";
import { decideDay } from "../../src/index.js";
import { action, at, day, input, task, window } from "./fixtures.js";

it("不足を減らせる下準備と後回しだけを出し、元の約束を試算で動かさない", () => {
  const plan = input({
    days: [day(0, { free: [window(at(8), 90)] })],
    tasks: [task("a", at(10), { ...action("a", 60), aiAssist: "prep" }), task("b", null, action("b", 20, 1))],
    agreed: [{ actionId: "b0", start: at(8), minutes: 20 }],
  });
  const result = decideDay(plan);
  expect(result.outlooks[0]).toMatchObject({ shortageMinutes: 37, remedies: ["prep", "move", "ask"] });
  expect(result.blocks[0]).toMatchObject({ actionId: "b0", start: at(8), end: at(8, 20), agreed: true });
  const released = decideDay({ ...plan, agreed: [] });
  expect(released.outlooks[0]).toMatchObject({ shortageMinutes: 17, remedies: ["prep", "ask"] });
});

it("締切後の約束を動かしても使える時間が増えなければ勧めない", () => {
  const result = decideDay(input({
    days: [day(0, { free: [window(at(8), 20), window(at(13), 120)] })],
    tasks: [task("a", at(9), action("a", 60)), task("b", null, action("b", 20, 1))],
    agreed: [{ actionId: "b0", start: at(13), minutes: 20 }],
  }));
  expect(result.outlooks[0]).toMatchObject({ shortageMinutes: 55, remedies: ["ask"] });
});

it("連続60分を取れないが分ければ進められるときだけ分割を勧める", () => {
  const work = { ...action("a", 60), splittable: false };
  const tasks = [task("a", at(16), work)];
  const days = [day(0, { free: [window(at(9), 35), window(at(13), 35)] })];
  const result = decideDay(input({ days, tasks }));
  expect(result.outlooks[0]).toMatchObject({ outlook: "short", shortageMinutes: 60, remedies: ["split", "ask"] });
  const split = decideDay(input({ days, tasks: [task("a", at(16), { ...work, splittable: true })] }));
  expect(split.outlooks[0]?.shortageMinutes).toBe(30);
  const empty = decideDay(input({ tasks, days: [day(0, { free: [] })] }));
  expect(empty.outlooks[0]).toMatchObject({ shortageMinutes: 75, remedies: ["ask"] });
});

it("下準備の印があっても重い作業の不足を減らさなければ勧めない", () => {
  const result = decideDay(input({
    doneHeavyMinutesToday: { cognitive: 180, physical: 180 }, doneMinutesToday: 180, days: [day(), day(1)],
    tasks: [task("a", at(42), action("a", 120, 3), { ...action("a", 25, 1, 1), aiAssist: "prep" })],
  }));
  expect(result.outlooks[0]).toMatchObject({ shortageMinutes: 15, remedies: ["ask"] });
});

it("空きの先が不明なら分割や締切の相談を断定しない", () => {
  const result = decideDay(input({
    horizonComplete: false, days: [day(0, { free: [] })],
    tasks: [task("a", at(41), { ...action("a", 60), splittable: false, aiAssist: "prep" })],
  }));
  expect(result.outlooks[0]).toMatchObject({ outlook: "unknown", shortageMinutes: 0, remedies: [] });
});
