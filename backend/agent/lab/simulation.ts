import type { CallOffer } from "../../api/src/calls/call-offers";
import { voiceOffer } from "../../api/src/calls/brief/offers";
import { checkChange, detail, findTimes, toolMaterial, toolRequest, withCalendar } from "../../api/src/calls/brief/tools";
import { compileScene, settingOf, type Scene } from "./scenes";

type ToolName = "note_item" | "task_detail" | "check_change" | "find_times";
type ToolIds = Record<ToolName, string>;

function validId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/u.test(value);
}

export function readToolIds(source: string): ToolIds {
  const ids: unknown = JSON.parse(source);
  if (!ids || typeof ids !== "object" || !("note_item" in ids && "task_detail" in ids && "check_change" in ids && "find_times" in ids)) {
    throw new Error("道具の ID は4件とも指定してください。");
  }
  const { note_item, task_detail, check_change, find_times } = ids;
  if (!validId(note_item) || !validId(task_detail) || !validId(check_change) || !validId(find_times)
    || new Set([note_item, task_detail, check_change, find_times]).size !== 4) {
    throw new Error("道具の ID は別々の文字列で指定してください。");
  }
  return { note_item, task_detail, check_change, find_times };
}

function mock(conditions: Record<string, string>, result: unknown) {
  return {
    parameter_conditions: Object.entries(conditions).map(([path, expected_value]) => ({ path, eval: { type: "exact", expected_value } })),
    mock_result: JSON.stringify(result),
  };
}

function mocksFor(scene: Scene, input: Awaited<ReturnType<typeof compileScene>>["material"], offers: CallOffer[]) {
  const material = toolMaterial(input);
  const task_detail = material.tasks.map(t => mock({ task: t.ref }, detail(t)));
  const check_change: ReturnType<typeof mock>[] = [];
  const find_times: ReturnType<typeof mock>[] = [];
  const subject = material.tasks.find(t => t.status === "open");
  const { engine } = material;
  if (subject && engine) {
    const task = subject.ref;
    const setting = settingOf(scene);
    const at = (clock: string) => "2027-01-12T" + clock + ":00+09:00";
    const busy = scene.unlisted ? [{ start: at(scene.unlisted[0]), end: at(scene.unlisted[1]) }] : [];
    const times = (day: string, smallStep: boolean, period: string, after?: string) => {
      const request = toolRequest.parse({ name: "find_times", task, busy, day, smallStep, period, after });
      if (request.name !== "find_times") return [];
      const free = withCalendar(engine, 0, request.busy);
      return findTimes(material, free, subject, request, request.busy, new AbortController().signal).map(o => voiceOffer(o, task));
    };
    const small = setting === "start" || setting === "undated";
    if (setting === "after") {
      const after = at("18:00");
      find_times.push(mock({ task, after }, { offers: times("today", false, "any", after) }));
    }
    for (const smallStep of small ? [true, false] : [false]) {
      const match: Record<string, string> = smallStep ? { task, smallStep: "true" } : { task };
      for (const day of ["today", "tomorrow"]) {
        const period = setting === "after" ? "evening" : setting === "free" && day === "today" ? "afternoon" : "any";
        if (period !== "any") find_times.push(mock({ ...match, day, period }, { offers: times(day, smallStep, period) }));
        find_times.push(mock({ ...match, day }, { offers: times(day, smallStep, "any") }));
      }
      find_times.push(mock(match, { offers: times("today", smallStep, "any") }));
    }
    const until = (offers.find(o => o.taskId === subject.id) ?? times("tomorrow", small, "any")[0])?.startAt;
    for (const change of [{ change: "stop_today" }, ...(until ? [{ change: "postpone", until }] : [])]) {
      const request = toolRequest.parse({ name: "check_change", task, ...change });
      if (request.name === "check_change") {
        check_change.push(mock({ task, change: request.change }, checkChange(engine, subject, request)));
      }
    }
  }
  return { task_detail, check_change, find_times, note_item: [mock({}, { status: "ok" })] };
}

export async function generateScene(scene: Scene, ids?: ToolIds) {
  const { brief, opening, call_brief, dynamic, material } = await compileScene(scene);
  const mocks = mocksFor(scene, material, brief.offers);
  const overrides = ids && {
    [ids.task_detail]: mocks.task_detail, [ids.find_times]: mocks.find_times,
    [ids.check_change]: mocks.check_change, [ids.note_item]: mocks.note_item,
  };
  return {
    example: { description: scene.description, persona: scene.persona, success: scene.success, brief, opening, call_brief, mocks },
    simulation: {
      type: "simulation", name: "FELSTUNING / " + scene.id,
      simulation_scenario: scene.description + "\n本人役は日本語で、一度に一つだけ自然に答える。" + scene.persona,
      simulation_max_turns: 20,
      success_conditions: [
        scene.success,
        "冒頭の事実と問いを繰り返さず、資料で分かることを質問しない。中身のない相づちや励ましで終えない。締めの復唱と、問いに答えたあとの案の言い直しは繰り返しに数えない。",
        "開始と分数は用件書か道具にある一案だけを伝える。二つの案で一つの同意を取らない。「今やるか、別の時間に回すか」の二択は案に数えない。案が一度も出ない通話は合格とする。",
        "案の一文は作業、開始、分数だけで言う。聞かれる前に目的、プロジェクト、場所を添えない。締切を伝える文と、予定の呼び名（「説明会のあと」）は案に数えない。案が一度も出ない通話は合格とする。",
        "保存や反映が済んだと言わない。確認画面の案内はよい。",
        "締めの問いを足さない。決めたことがあれば一言で復唱し、返事を求めずに終える。復唱の語尾の「ね」は問いに数えない。何も決まっていなければ短い挨拶で終えてよい。",
      ],
      dynamic_variables: dynamic,
      tool_mock_config: { mocking_strategy: "all", fallback_strategy: "raise_error" },
      ...(overrides && { tool_mock_overrides: overrides }),
    },
  };
}
