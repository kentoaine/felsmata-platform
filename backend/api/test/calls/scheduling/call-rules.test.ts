import { describe, expect, it } from "vitest";
import {
  isFree, nextAnchor, placeAnchor, placeCheckins, placeNudges, planCalls, reconsiderAt, retryAfter, type CallRules, type Span,
} from "../../../src/calls/scheduling/call-rules";

function at(hour: number, minute = 0, day = 8): number {
  return Date.parse(`2026-12-${String(day).padStart(2, "0")}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+09:00`);
}

function rules(change: Partial<CallRules> = {}): CallRules {
  return { timeZone: "Asia/Tokyo", morningMinutes: 480, eveningMinutes: 1320, bedtimeMinutes: 1440, busy: [], checkinAfter: [], ...change };
}

const span = (start: number, end: number): Span => ({ start, end });

describe("朝・夜の置き場所", () => {
  const auto = rules({
    morningCallAuto: true, wakeMinutes: 425, wakeMinutesByWeekday: [480, 435, 450, 420, 450, 450, 510],
    morningShifts: { 3: 30 },
  });

  it("朝は曜日の目安から20分後に本人のずらしを足す。目安がなければプロフィールを使う", () => {
    expect(placeAnchor(auto, "morning", "2026-12-08")).toBe(at(8, 20));
    expect(placeAnchor(auto, "morning", "2026-12-09")).toBe(at(7, 20, 9));
    expect(placeAnchor({ ...auto, wakeMinutesByWeekday: undefined }, "morning", "2026-12-08")).toBe(at(7, 55));
    expect(placeAnchor({ ...auto, morningCallAuto: false }, "morning", "2026-12-08")).toBe(at(8));
    expect(placeAnchor({ ...auto, morningMinutes: null }, "morning", "2026-12-08")).toBeNull();
    expect(placeAnchor(auto, "evening", "2026-12-08")).toBe(at(22));
  });

  it("おまかせの朝も前には動かさず、予定と避ける帯の両方を避ける", () => {
    const blocked = { ...auto, busy: [span(at(8, 30), at(9))], avoidCalls: [span(at(9), at(9, 30))] };
    expect(placeAnchor(blocked, "morning", "2026-12-08")).toBe(at(9, 40));
    expect(reconsiderAt(blocked, "2026-12-08", at(8, 45))).toBe(at(9, 40));
    expect(reconsiderAt(blocked, "2026-12-08", at(23, 58))).toBeNull();
    expect(reconsiderAt({ ...auto, bedtimeMinutes: 1500 }, "2026-12-08", at(0, 30, 9))).toBe(at(0, 30, 9));
  });

  const night = rules({ eveningCallAuto: true, eveningShifts: { 3: -30 } });

  it("夜は同じ曜日のおまかせだけに差を足し、前の空きも使う", () => {
    expect(placeAnchor(night, "evening", "2026-12-08")).toBe(at(21, 30));
    expect(placeAnchor(night, "evening", "2026-12-09")).toBe(at(22, 0, 9));
    expect(placeAnchor(night, "morning", "2026-12-08")).toBe(at(8));
    for (const eveningCallAuto of [false, undefined]) {
      expect(placeAnchor({ ...night, eveningCallAuto }, "evening", "2026-12-08")).toBe(at(22));
    }
    expect(placeAnchor({ ...night, eveningMinutes: null }, "evening", "2026-12-08")).toBeNull();
    const blocked = { ...night, busy: [span(at(21, 15), at(22))], avoidCalls: [span(at(22), at(23))] };
    expect(placeAnchor(blocked, "evening", "2026-12-08")).toBe(at(21, 2));
    expect(placeCheckins({ ...night, checkinAfter: [at(20, 55)] }, at(8))).toEqual([]);
  });

  it("夜の希望が就寝後でも、着信の3分と鳴らし直しを就寝までに収める", () => {
    const late = { ...night, eveningShifts: { 3: 90 }, bedtimeMinutes: 1380 };
    expect(placeAnchor(late, "evening", "2026-12-08")).toBe(at(22, 57));
    expect(placeAnchor({ ...late, avoidCalls: [span(at(21), at(23, 30))] }, "evening", "2026-12-08")).toBeNull();
    expect(placeAnchor({ ...late, bedtimeMinutes: 1260 }, "evening", "2026-12-08")).toBeNull();
    expect(retryAfter(late, at(22, 47), "2026-12-08")).toBe(at(22, 57));
    expect(retryAfter(late, at(22, 48), "2026-12-08")).toBeNull();
  });

  it("夜の差で翌日になっても、元の曜日とその日の就寝を使う", () => {
    const late = { ...night, eveningMinutes: 1410, eveningShifts: { 3: 60, 4: -60 }, bedtimeMinutes: 1500 };
    expect(nextAnchor(late, "evening", at(0, 10, 9), undefined)).toEqual({ at: at(0, 30, 9), kind: "evening", date: "2026-12-08" });
    expect(nextAnchor(late, "evening", at(0, 10, 9), "2026-12-08")?.at).toBe(at(22, 30, 9));
  });

  it("明示した帯は、空きも切れ目もない日の朝・夜より優先して翌日に送る", () => {
    const blocked = rules({ avoidCalls: [span(at(7), at(12)), span(at(19), at(0, 0, 9))] });
    expect(placeAnchor(blocked, "morning", "2026-12-08")).toBeNull();
    expect(nextAnchor(blocked, "morning", at(7), undefined)?.at).toBe(at(8, 0, 9));
    expect(nextAnchor(blocked, "evening", at(7), undefined)?.at).toBe(at(22, 0, 9));
    const partial = rules({ avoidCalls: [span(at(8), at(9))] });
    expect(placeAnchor(partial, "morning", "2026-12-08")).toBe(at(9, 10));
  });

  it("着信中に避ける時間が始まるときは置かず、終了した時刻は許す", () => {
    const blocked = rules({ avoidCalls: [span(at(12), at(13))], checkinAfter: [at(12, 10)] });
    expect(placeCheckins(blocked, at(7))).toEqual([]);
    expect(retryAfter(blocked, at(11, 50))).toBeNull();
    expect(placeNudges(blocked, [at(11, 43), at(12, 45)], [], at(7))).toEqual([{ at: at(13), kind: "nudge" }]);
  });

  it("予定がなければ設定時刻どおり", () => {
    expect(placeAnchor(rules(), "morning", "2026-12-08")).toBe(at(8));
    expect(placeAnchor(rules(), "evening", "2026-12-08")).toBe(at(22));
  });

  it("予定と重なる朝は、予定が終わって 10 分空けたあとへずらす", () => {
    expect(placeAnchor(rules({ busy: [span(at(7, 30), at(8, 30))] }), "morning", "2026-12-08")).toBe(at(8, 40));
  });

  it("予定の始まる直前のバッファに入る朝は、前へずらさず予定のあとへ", () => {
    expect(placeAnchor(rules({ busy: [span(at(8, 5), at(9))] }), "morning", "2026-12-08")).toBe(at(9, 10));
  });

  it("連続する予定は、バッファまで含めて空いた最初の時刻まで送る", () => {
    const busy = [span(at(8), at(9)), span(at(9), at(10)), span(at(10, 5), at(10, 40))];
    expect(placeAnchor(rules({ busy }), "morning", "2026-12-08")).toBe(at(10, 50));
  });

  it("夜は前後の近いほうの空きへ。就寝時刻は越えない", () => {
    expect(placeAnchor(rules({ busy: [span(at(21, 30), at(22, 30))] }), "evening", "2026-12-08")).toBe(at(22, 40));
    expect(placeAnchor(rules({ busy: [span(at(21, 50), at(23, 55))] }), "evening", "2026-12-08")).toBe(at(21, 37));
    const late = rules({ busy: [span(at(20), at(23, 55))] });
    expect(placeAnchor(late, "evening", "2026-12-08")).toBe(at(23, 55));
  });

  it("探索の範囲に空きがなければ、最も近い予定の切れ目で必ず鳴らす", () => {
    const busy = [span(at(7), at(9, 30)), span(at(9, 30), at(11, 30))];
    expect(placeAnchor(rules({ busy }), "morning", "2026-12-08")).toBe(at(9, 30));
    expect(placeAnchor(rules({ busy: [span(at(6), at(12))] }), "morning", "2026-12-08")).toBe(at(8));
  });

  it("日をまたぐ夜（25 時）は翌日の時刻で、予定も翌日のものを避ける", () => {
    const late = rules({ eveningMinutes: 1500, bedtimeMinutes: 1620, busy: [span(at(0, 30, 9), at(1, 30, 9))] });
    expect(placeAnchor(late, "evening", "2026-12-08")).toBe(at(1, 40, 9));
  });

  it("タイムゾーンは引数で受け取る", () => {
    expect(placeAnchor(rules({ timeZone: "America/New_York" }), "morning", "2026-12-08")).toBe(Date.parse("2026-12-08T08:00:00-05:00"));
  });

  it("切ってあれば置かない", () => {
    expect(placeAnchor(rules({ morningMinutes: null }), "morning", "2026-12-08")).toBeNull();
    expect(nextAnchor(rules({ eveningMinutes: null }), "evening", at(7), undefined)).toBeNull();
  });
});

describe("次の朝・夜", () => {
  it("今日のぶんが過ぎていれば明日。済んだ日は飛ばす", () => {
    expect(nextAnchor(rules(), "morning", at(7), undefined)).toEqual({ at: at(8), kind: "morning", date: "2026-12-08" });
    expect(nextAnchor(rules(), "morning", at(8, 30), undefined)).toEqual({ at: at(8, 0, 9), kind: "morning", date: "2026-12-09" });
    expect(nextAnchor(rules({ busy: [span(at(7, 30), at(8, 30))] }), "morning", at(8, 20), "2026-12-08"))
      .toEqual({ at: at(8, 0, 9), kind: "morning", date: "2026-12-09" });
  });

  it("ずれた今日の朝がまだ先なら、今日のぶん", () => {
    expect(nextAnchor(rules({ busy: [span(at(7, 30), at(8, 30))] }), "morning", at(8, 20), undefined)?.at).toBe(at(8, 40));
  });

  it("予定のデータが古くなった先の日は、設定時刻どおり", () => {
    const stale = rules({ busy: [span(at(7, 30), at(8, 30))] });
    expect(nextAnchor(stale, "morning", at(12, 0, 20), "2026-12-20")?.at).toBe(at(8, 0, 21));
  });

  it("日またぎの夜は、0 時を過ぎても前の日のぶんとして鳴らす", () => {
    const late = rules({ eveningMinutes: 1500, bedtimeMinutes: 1620 });
    expect(nextAnchor(late, "evening", at(0, 30, 9), undefined)).toEqual({ at: at(1, 0, 9), kind: "evening", date: "2026-12-08" });
    expect(nextAnchor(late, "evening", at(0, 30, 9), "2026-12-08")).toEqual({ at: at(1, 0, 10), kind: "evening", date: "2026-12-09" });
  });
});

describe("声かけ", () => {
  it("予定が終わって 10 分後に置き、空いていなければ置かない", () => {
    expect(placeCheckins(rules({ checkinAfter: [at(11)] }), at(7))).toEqual([{ at: at(11, 10), kind: "checkin" }]);
    expect(placeCheckins(rules({ checkinAfter: [at(11)], busy: [span(at(11, 15), at(12))] }), at(7))).toEqual([]);
  });

  it("朝・夜の近く、過ぎた時刻、間隔の詰まったものは置かない", () => {
    const planned = placeCheckins(rules({ checkinAfter: [at(7, 30), at(5), at(11), at(12), at(14), at(21, 30)] }), at(7));
    expect(planned.map((call) => call.at)).toEqual([at(11, 10), at(14, 10)]);
  });

  it("朝・夜・声かけを時刻順にまとめる", () => {
    expect(planCalls(rules({ checkinAfter: [at(11)] }), at(7), {}).map((call) => [call.kind, call.at]))
      .toEqual([["morning", at(8)], ["checkin", at(11, 10)], ["evening", at(22)]]);
  });
});

describe("鳴らし直しとバッファ", () => {
  it("10 分後が空いていれば鳴らし直し、予定にかかるなら鳴らし直さない", () => {
    expect(retryAfter(rules(), at(8))).toBe(at(8, 10));
    expect(retryAfter(rules({ busy: [span(at(8, 20), at(9))] }), at(8))).toBeNull();
    expect(retryAfter(undefined, at(8))).toBe(at(8, 10));
  });

  it("バッファの境目ちょうどは空きとして扱う", () => {
    expect(isFree([span(at(9), at(10))], at(10, 10))).toBe(true);
    expect(isFree([span(at(9), at(10))], at(10, 9))).toBe(false);
    expect(isFree([span(at(9), at(10))], at(8, 47))).toBe(true);
    expect(isFree([span(at(9), at(10))], at(8, 48))).toBe(false);
  });
});

describe("合意した時刻の取りかかりの電話", () => {
  const fullDay = [at(9, 15), at(11, 15), at(14, 15)];

  it("合意した開始時刻の15分後に置き、過ぎたものと同じ時刻の重なりは置かない", () => {
    expect(placeNudges(rules(), [at(19), at(14), at(19)], [], at(14, 16))).toEqual([{ at: at(19, 15), kind: "nudge" }]);
  });

  it("合意の30分前から電話の時刻までに集中を始めていれば置かない", () => {
    expect(placeNudges(rules(), [at(19)], [at(18, 30)], at(12))).toEqual([]);
    expect(placeNudges(rules(), [at(19)], [at(19, 14)], at(12))).toEqual([]);
    expect(placeNudges(rules(), [at(19)], [at(19, 15)], at(12))).toEqual([]);
    expect(placeNudges(rules(), [at(19)], [at(18, 29), at(19, 16)], at(12))).toEqual([{ at: at(19, 15), kind: "nudge" }]);
  });

  it("予定と前後の余白にかかる電話はずらさず、集中を始めていない空きにだけ置く", () => {
    const schedule = rules({ busy: [span(at(13), at(13, 20))] });
    const agreed = [at(19), at(13), at(12, 33), at(13, 14), at(13, 15), at(11)];
    expect(placeNudges(schedule, agreed, [at(11)], at(9))).toEqual([
      { at: at(13, 30), kind: "nudge" }, { at: at(19, 15), kind: "nudge" },
    ]);
    expect(placeNudges(schedule, [at(13)], [], at(9))).toEqual([]);
  });

  it("同日は送信済みと合わせて早い順に3回まで置き、4回目は置かない", () => {
    const agreed = [at(19), at(9), at(14), at(11)];
    const planned = (sent: number[]) => placeNudges(rules(), agreed, [], at(8), sent).map((call) => call.at);
    expect(planned([])).toEqual(fullDay);
    expect(planned([at(6), at(7)])).toEqual([at(9, 15)]);
  });

  it("上限に達した日の残りを除き、電話の現地日付が変わればまた置く", () => {
    const agreed = [at(19), at(23, 56), at(10, 0, 9)];
    const nextMorning = { at: at(10, 15, 9), kind: "nudge" };
    expect(placeNudges(rules(), agreed, [], at(15), fullDay)).toEqual([
      { at: at(0, 11, 9), kind: "nudge" }, nextMorning,
    ]);
    expect(placeNudges(rules({ timeZone: "UTC" }), agreed, [], at(15), fullDay)).toEqual([nextMorning]);
  });
});
