import { describe, expect, it } from "vitest";
import {
  DEFAULT_PLACEMENT_HABIT, addDays, placementHabit, planDateFor, planDayStart, type DayLevel, type FocusSample,
  type PlacementHabit, type PlacementHabitInput, type PlacementSample,
} from "../src/index.js";

const empty: PlacementHabitInput = {
  date: "2026-03-01", timeZone: "Asia/Tokyo", placements: [], focusSessions: [], levels: [],
};

function feb(day: number): string {
  return `2026-02-${String(day).padStart(2, "0")}`;
}

function tokyoTime(day: string, time: string): number {
  return Date.parse(`${day}T${time}:00+09:00`);
}

// 初回は両方とも同じ配置時刻。再計画で置き直すと placedAt だけが変わる。
function placement(day: string, time: string, outcome: PlacementSample["outcome"] = "done"): PlacementSample {
  const firstPlacedAt = tokyoTime(day, time);
  return { planDate: day, firstPlacedAt, placedAt: firstPlacedAt, load: "heavy", outcome,
    doneAt: outcome === "done" ? firstPlacedAt + 1_500_000 : null };
}

function side(time: string, total: number, done: number, days = 5): PlacementSample[] {
  return Array.from({ length: total }, (_, i) => placement(feb(1 + i % days), time, i < done ? "done" : "missed"));
}

function session(day: string, time: string): FocusSample {
  const startedAt = tokyoTime(day, time);
  return { startedAt };
}

function sessions(time: string, count = 20, days = 7): FocusSample[] {
  return Array.from({ length: count }, (_, i) => session(feb(1 + i % days), time));
}

function habit(partial: Partial<PlacementHabitInput> = {}): PlacementHabit {
  return placementHabit({ ...empty, ...partial });
}

describe("placementHabit", () => {
  it.each([
    ["2026-12-07", "Asia/Tokyo"], ["2026-03-08", "America/New_York"], ["2026-11-01", "America/New_York"],
  ])("集中の取得範囲と判定で同じ計画日の境目を使う %s %s", (day, zone) => {
    const start = planDayStart(day, zone);
    expect(planDateFor(new Date(start - 1).toISOString(), zone)).toBe(addDays(day, -1));
    expect(planDateFor(new Date(start).toISOString(), zone)).toBe(day);
  });

  it("履歴が空なら既定値を返す", () => {
    expect(habit()).toEqual(DEFAULT_PLACEMENT_HABIT);
    expect(habit()).toEqual({
      heavyPlacement: "unchanged", boundaryMinute: 720, maxFocusBlocks: null, places: [],
      basis: { days: 0, heavyFirst: 0, heavySecond: 0, sessions: 0 },
    });
  });

  it("日付の形式・暦日・タイムゾーンが不正なら、履歴があっても既定値を返す", () => {
    const history = { placements: [placement(feb(28), "09:00")], focusSessions: [session(feb(28), "09:00")] };
    for (const date of ["", "2026-3-01", "2026-03-01T00:00:00Z", "2026-02-29", "2026-13-01"]) {
      expect(habit({ ...history, date })).toEqual(DEFAULT_PLACEMENT_HABIT);
    }
    for (const timeZone of ["", "Asia/Unknown"]) {
      expect(habit({ ...history, timeZone })).toEqual(DEFAULT_PLACEMENT_HABIT);
    }
  });

  it("不正な入力の返り値とその basis を書き換えても、次の呼び出しは既定値を返す", () => {
    const invalid = { date: "invalid" };
    const result = habit(invalid);
    result.boundaryMinute = 600;
    result.basis.days = 7;
    expect(habit(invalid)).toMatchObject({ boundaryMinute: 720, basis: { days: 0 } });
  });

  it("1970年より前の日付を弾き、0000〜0099年を1900年代の履歴に結び付けない", () => {
    const placements = ["1899-12-31", "1998-12-31", "1968-12-31", "1969-12-31"]
      .map(day => placement(day, "09:00"));
    for (const date of ["0000-01-01", "0099-01-01", "1969-01-01"]) {
      expect(habit({ date, placements })).toEqual(DEFAULT_PLACEMENT_HABIT);
    }
    expect(habit({ date: "1970-01-01", placements }).basis.days).toBe(1);
  });

  it("28日前と前日を含み、29日前と当日を除く", () => {
    const placed = placement(feb(1), "09:00");
    for (const [day, included] of [["2026-01-31", 0], [feb(1), 1], [feb(28), 1], [empty.date, 0]] as const) {
      const placements = [{ ...placed, planDate: day }];
      expect(habit({ placements, focusSessions: [session(day, "09:00")] }).basis)
        .toEqual({ days: included, heavyFirst: included, heavySecond: 0, sessions: included });
    }
  });

  it("翌暦日の2:00に始めた集中記録を前の計画日で期間判定する", () => {
    for (const [day, included] of [[feb(1), 0], [feb(2), 1], [empty.date, 1], ["2026-03-02", 0]] as const) {
      expect(habit({ focusSessions: [session(day, "02:00")] }).basis.sessions).toBe(included);
    }
    expect(habit({ focusSessions: [session(empty.date, "03:59")] }).basis.sessions).toBe(1);
    expect(habit({ focusSessions: [session(empty.date, "04:00")] }).basis.sessions).toBe(0);
  });

  it("pending と dropped だけなら既定値を返す", () => {
    const placements = [placement(feb(1), "09:00", "pending"), placement(feb(2), "13:00", "dropped")];
    expect(habit({ placements })).toEqual(DEFAULT_PLACEMENT_HABIT);
  });

  it("向きが付くのは各側8件以上・合計5日以上・率の差0.20以上", () => {
    const direction = (first: PlacementSample[], second: PlacementSample[]) =>
      habit({ placements: [...first, ...second] }).heavyPlacement;
    expect(direction(side("09:00", 8, 8), side("13:00", 8, 0))).toBe("earlier");
    expect(direction(side("09:00", 10, 6), side("13:00", 10, 4))).toBe("earlier");
    expect(direction(side("09:00", 100, 69), side("13:00", 100, 50))).toBe("unchanged");
    expect(direction(side("09:00", 7, 7), side("13:00", 8, 0))).toBe("unchanged");
    expect(direction(side("09:00", 8, 8), side("13:00", 7, 0))).toBe("unchanged");
    const fourDays = [...side("09:00", 8, 8, 4), ...side("13:00", 8, 0, 4)];
    const placements = [...fourDays, { ...placement(feb(5), "09:00"), load: "light" as const }];
    expect(habit({ placements }).heavyPlacement).toBe("unchanged");
  });

  it("完了率が高い側を選び、同率なら向きを変えない", () => {
    for (const [first, second, expected] of [[8, 5, "earlier"], [5, 8, "later"], [5, 5, "unchanged"]] as const) {
      const placements = [...side("09:00", 8, first), ...side("13:00", 8, second)];
      expect(habit({ placements }).heavyPlacement).toBe(expected);
    }
  });

  it("light と normal の完了や未完了は向きに数えない", () => {
    const heavy = [...side("09:00", 8, 8), ...side("13:00", 8, 0)];
    const light = side("09:00", 24, 0).map(p => ({ ...p, load: "light" as const }));
    const normal = side("13:00", 24, 24).map(p => ({ ...p, load: "normal" as const }));
    expect(habit({ placements: [...heavy, ...light, ...normal] })).toMatchObject({
      heavyPlacement: "earlier", basis: { heavyFirst: 8, heavySecond: 8 },
    });
  });

  it("向きには steady と段階の行がない日を数え、上限には low と good も数える", () => {
    const placements = [...side("09:00", 8, 8), ...side("13:00", 8, 0),
      placement(feb(6), "13:00"), placement(feb(7), "13:00")];
    const levels: DayLevel[] = [
      { day: feb(1), level: "steady" }, { day: feb(6), level: "low" }, { day: feb(7), level: "good" },
    ];
    expect(habit({ placements, levels })).toMatchObject({
      heavyPlacement: "earlier", maxFocusBlocks: 4, basis: { days: 7, heavyFirst: 8, heavySecond: 8 },
    });
  });

  it("段階の行がない日は向きに数え、null の行や steady と low が混在する日は順序によらず除く", () => {
    const placements = [placement(feb(1), "09:00"), placement(feb(2), "13:00"), placement(feb(3), "13:00")];
    const nullLevel: DayLevel = { day: feb(2), level: "steady" };
    Reflect.set(nullLevel, "level", null);
    const duplicates: DayLevel[] = [{ day: feb(3), level: "steady" }, { day: feb(3), level: "low" }];
    for (const levels of [[nullLevel, ...duplicates], [nullLevel, ...duplicates.slice().reverse()]]) {
      expect(habit({ placements, levels }).basis).toEqual({ days: 3, heavyFirst: 1, heavySecond: 0, sessions: 0 });
    }
  });

  it("前半に最初に置かれ、後半へ置き直され、計画日を過ぎて missed になった重い作業は前半に数える", () => {
    const day = feb(1);
    const replanned = { ...placement(day, "09:00", "pending"), placedAt: tokyoTime(day, "13:00") };
    const completed: PlacementSample = { ...placement(day, "10:00"), load: "light" };
    expect(habit({ date: feb(2), placements: [completed, replanned] }).basis)
      .toEqual({ days: 1, heavyFirst: 0, heavySecond: 0, sessions: 0 });

    // 翌日の計画を取得すると、前日の pending が missed になる。
    const missed: PlacementSample = { ...replanned, outcome: "missed" };
    expect(habit({ date: feb(2), placements: [completed, missed] }).basis)
      .toEqual({ days: 1, heavyFirst: 1, heavySecond: 0, sessions: 0 });
  });

  it("初回配置時刻が不正なら、直近の配置時刻が有効でも集計から外す", () => {
    const sample = placement(feb(1), "09:00");
    for (const firstPlacedAt of [NaN, Number.MAX_VALUE]) {
      expect(habit({ placements: [{ ...sample, firstPlacedAt }] })).toEqual(DEFAULT_PLACEMENT_HABIT);
    }
  });

  it("missed だけの日を10日足しても向きとその件数は変わらない", () => {
    const placements = [...side("09:00", 8, 8), ...side("13:00", 8, 0)];
    const missed = Array.from({ length: 10 }, (_, i) => placement(feb(6 + i), "09:00", "missed"));
    expect(habit({ placements: [...placements, ...missed] })).toMatchObject({
      heavyPlacement: "earlier", basis: { days: 15, heavyFirst: 8, heavySecond: 8 },
    });
  });

  it("集中記録20件・7日で開始時刻の中央値を使い、19件か6日なら正午を使う", () => {
    const focusSessions = [...sessions("09:00", 9), session(feb(2), "12:00"), ...sessions("14:00", 10)];
    expect(habit({ focusSessions }).boundaryMinute).toBe(780);
    expect(habit({ focusSessions: focusSessions.slice(1) }).boundaryMinute).toBe(720);
    expect(habit({ focusSessions: sessions("13:00", 20, 6) }).boundaryMinute).toBe(720);
  });

  it("境目を30分に丸めて10時から15時の間に収める", () => {
    for (const [time, expected] of [["13:14", 780], ["13:15", 810], ["09:00", 600], ["16:00", 900]] as const) {
      expect(habit({ focusSessions: sessions(time) }).boundaryMinute).toBe(expected);
    }
  });

  it("深夜開始の集中記録が過半数なら境目を上限の900分にする", () => {
    const focusSessions = Array.from({ length: 7 }, (_, i) => [
      session(feb(i + 1), "09:00"), session(feb(i + 2), "00:30"), session(feb(i + 2), "02:00"),
    ]).flat();
    expect(habit({ focusSessions })).toMatchObject({ boundaryMinute: 900, basis: { sessions: 21 } });
  });

  it("終了した集中記録は、予定を超えた場合も正味0分の場合も1件ずつ数える", () => {
    const focusSessions = sessions("13:00", 19);
    expect(habit({ focusSessions })).toMatchObject({ boundaryMinute: 720, basis: { sessions: 19 } });
    const completed = session(feb(7), "13:00");
    const shortPlan = { ...completed, plannedMinutes: 5 };
    const longPause = { ...completed, pausedSeconds: 30 * 60 };
    expect(habit({ focusSessions: [...focusSessions, shortPlan, longPause] }))
      .toMatchObject({ boundaryMinute: 780, basis: { sessions: 21 } });
  });

  it("学んだ境目の1分前は前半、ちょうどは後半に数える", () => {
    const placements = [...side("12:59", 8, 8), ...side("13:00", 8, 0)];
    expect(habit({ placements, focusSessions: sessions("13:00") })).toMatchObject({
      boundaryMinute: 780, heavyPlacement: "earlier", basis: { heavyFirst: 8, heavySecond: 8 },
    });
  });

  it("翌暦日の1:30に置いた重い作業は計画日の後半に数える", () => {
    const placements = [{ ...placement(empty.date, "01:30"), planDate: feb(28) }];
    expect(habit({ placements }).basis).toMatchObject({ days: 1, heavyFirst: 0, heavySecond: 1 });
  });

  it("03:59 の配置は前の計画日の後半に、04:00 の配置は当日の前半に数える", () => {
    const before = { ...placement(feb(2), "03:59"), planDate: feb(1) };
    const at = placement(feb(2), "04:00");
    const placements = [before, at];
    expect(habit({ date: feb(2), placements }).basis).toMatchObject({ days: 1, heavyFirst: 0, heavySecond: 1 });
    expect(habit({ date: feb(3), placements }).basis).toMatchObject({ days: 2, heavyFirst: 1, heavySecond: 1 });
  });

  it("配置のある7日以上で75パーセンタイルに2を足し、4〜12に収める（8日なら昇順の6番目）", () => {
    const cap = (dailyDone: number[]) => habit({ placements: dailyDone.flatMap((done, i) =>
      done === 0 ? [placement(feb(i + 1), "09:00", "missed")] :
        Array.from({ length: done }, () => placement(feb(i + 1), "09:00"))),
    }).maxFocusBlocks;
    expect(cap([1, 1, 2, 3, 7, 9])).toBeNull();
    expect(cap([0, 1, 1, 2, 3, 7, 9])).toBe(9);
    expect(cap([8, 6, 3, 9, 2, 4, 1, 5])).toBe(8);
    expect(cap([1, 1, 1, 1, 1, 1, 1])).toBe(4);
    expect(cap([11, 11, 11, 11, 11, 11, 11])).toBe(12);
  });

  it("UTC の日付をまたぐ配置と集中記録を指定のタイムゾーンで判定する", () => {
    const placements = [placement(feb(1), "04:00"), placement(empty.date, "04:00")];
    const focusSessions = [session(feb(1), "04:00"), session(feb(1), "04:30"), session(empty.date, "04:00")];
    expect(habit({ placements, focusSessions }).basis).toEqual({ days: 1, heavyFirst: 1, heavySecond: 0, sessions: 2 });
    expect(habit({ timeZone: "UTC", placements, focusSessions }).basis)
      .toEqual({ days: 1, heavyFirst: 0, heavySecond: 1, sessions: 1 });
  });

  it("NaN・完了時刻の欠落・未知の負荷と結果を集計から外す", () => {
    const valid = placement(feb(1), "09:00");
    const other = placement(feb(2), "13:00");
    const unknownLoad = { ...other };
    const unknownOutcome = { ...other };
    Reflect.set(unknownLoad, "load", "other");
    Reflect.set(unknownOutcome, "outcome", "other");
    const placements = [valid, { ...other, placedAt: NaN }, { ...other, doneAt: null },
      { ...other, doneAt: NaN }, unknownLoad, unknownOutcome];
    const focus = session(feb(1), "09:00");
    const focusSessions = [focus, { ...focus, startedAt: NaN }, { ...focus, startedAt: Infinity }];
    expect(habit({ placements, focusSessions })).toEqual(habit({ placements: [valid], focusSessions: [focus] }));
  });

  it("凍結した配置・集中記録・段階の配列を保持し、並び順が違っても同じ結果を返す", () => {
    const placements = Object.freeze([...side("09:00", 14, 14, 7), ...side("14:00", 14, 0, 7)]);
    const focusSessions = Object.freeze([...sessions("14:00"), session(feb(8), "10:00")]);
    const levels = Object.freeze([{ day: feb(1), level: "good" }, { day: feb(7), level: "steady" }] satisfies DayLevel[]);
    const history = { placements, focusSessions, levels };
    const before = structuredClone(history);
    const result = habit(history);
    expect(history).toEqual(before);
    expect(habit({ placements: [...placements].reverse(), focusSessions: [...focusSessions].reverse(), levels: [...levels].reverse() }))
      .toEqual(result);
  });

  describe("場所ごとのやれた割合", () => {
    const at = (place: string, total: number, done: number, days = 4) =>
      side("10:00", total, done, days).map(sample => ({ ...sample, place }));

    it("8件・4日以上で、ほかの場所より 0.20 以上高いか低い場所だけを返す", () => {
      const result = habit({ placements: [...at("other:図書館", 8, 7), ...at("home", 8, 3)] });
      expect(result.places).toEqual([
        { place: "home", stance: "avoid", done: 3, total: 8 },
        { place: "other:図書館", stance: "suits", done: 7, total: 8 },
      ]);
    });

    it("件数・日数・比べる相手が足りない、または差が小さいときは使わない", () => {
      expect(habit({ placements: [...at("other:図書館", 7, 7), ...at("home", 8, 3)] }).places)
        .toEqual([]);
      expect(habit({ placements: [...at("other:図書館", 8, 8, 3), ...at("home", 8, 4)] }).places)
        .toEqual([{ place: "home", stance: "avoid", done: 4, total: 8 }]);
      expect(habit({ placements: at("other:図書館", 16, 15) }).places).toEqual([]);
      expect(habit({ placements: [...at("other:図書館", 10, 7), ...at("home", 10, 6)] }).places).toEqual([]);
    });

    it("何もやれなかった日と、場所が分からない配置は数えない", () => {
      const idle = Array.from({ length: 8 }, (_, i) => ({ ...placement(feb(20 + i % 4), "10:00", "missed"), place: "home" }));
      const unknown = side("10:00", 8, 0, 4);
      const result = habit({ placements: [...at("other:図書館", 8, 7), ...at("home", 8, 6), ...idle, ...unknown] });
      expect(result.places).toEqual([]);
    });
  });
});
