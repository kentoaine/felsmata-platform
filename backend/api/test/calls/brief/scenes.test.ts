import { assert, expect, it } from "vitest";
import { scenes } from "../../../../agent/lab/scenes";
import { generateScene, readToolIds } from "../../../../agent/lab/simulation";

const ids = { note_item: "local_note", find_times: "local_find", check_change: "local_change", task_detail: "local_detail" };

it("架空の20場面は8目的を含み、同じ場面から通話と模擬テストに同じひと言を渡す", async () => {
  expect(new Set(scenes.map(s => s.id)).size).toBe(20);
  const purposes = new Set<string>();
  for (const scene of scenes) {
    const { example, simulation } = await generateScene(scene);
    const { opening, brief, call_brief } = example;
    purposes.add(brief.purpose);
    expect(opening).toBe(brief.opening);
    expect(opening).toMatch(/^[^？?]*[0-9「][^？?]*？$/u);
    expect(opening).not.toMatch(/聞いとるよ|どしたん|無理はせんとこう/u);
    expect(call_brief).not.toContain("00000000-0000-4000-8000");
    expect(JSON.parse(call_brief)).toMatchObject({ opening, purpose: brief.purpose, steps: brief.steps });
    expect(simulation).toMatchObject({
      type: "simulation", dynamic_variables: { opening_line: opening, call_brief, secret__call_token: "", secret__call_id: "" },
      tool_mock_config: { mocking_strategy: "all", fallback_strategy: "raise_error" },
    });
    expect(Object.values(simulation.dynamic_variables).every(v => typeof v === "string")).toBe(true);
    expect(simulation.simulation_scenario).toContain(scene.description);
    expect(simulation.simulation_scenario).toContain(scene.persona);
    expect(simulation.success_conditions).toContain(scene.success);
    expect(simulation.success_conditions).toContain("保存や反映が済んだと言わない。確認画面の案内はよい。");
    expect(simulation.success_conditions.join(" ")).toMatch(/締めの問いを足さない。決めたことがあれば一言で復唱し、返事を求めずに終える。.*何も決まっていなければ短い挨拶/u);
    expect(simulation.success_conditions.join(" ")).toMatch(/案の一文は作業、開始、分数だけ/u);
    expect(simulation.success_conditions.join(" ")).not.toContain("保存済みと言わない");
    expect(simulation.tool_mock_overrides).toBeUndefined();
    expect((await generateScene(scene, ids)).example).toEqual(example);
  }
  expect([...purposes].sort()).toEqual([
    "after_event", "before_event", "deadline_risk", "evening_review", "intake", "morning_plan", "open", "start_support",
  ]);
});

it("延長を聞いただけでは終えず、本人発信でほかの用件を尋ねず、時間帯のない空き時間の問い合わせにも答える", async () => {
  const pick = (id: string) => {
    const scene = scenes.find(item => item.id === id);
    assert(scene);
    return generateScene(scene, ids);
  };
  const [after, open, free] = await Promise.all([pick("after"), pick("open"), pick("free")]);
  expect(after.example.brief.doneWhen).toMatch(/次の一歩.*延長を聞いただけでは終えない/u);
  expect(open.example.brief.doneWhen).toContain("ほかの用件は尋ねない");
  expect(open.example.brief.doneWhen).not.toContain("本人の用件");
  for (const { simulation } of [after, free]) {
    const conditions = simulation.tool_mock_overrides?.[ids.find_times]
      ?.map(item => item.parameter_conditions.map(condition => condition.path).sort().join(","));
    expect(conditions).toContain("day,period,task");
    expect(conditions).toContain("day,task");
  }
});

it("日や小さい一歩を省いた空き時間の問い合わせと、先送りの試算にも模擬応答を返す", async () => {
  const mocked = async (id: string) => {
    const scene = scenes.find(item => item.id === id);
    assert(scene);
    const overrides = (await generateScene(scene, ids)).simulation.tool_mock_overrides;
    assert(overrides);
    return overrides;
  };
  const shapes = (items: { parameter_conditions: { path: string }[] }[] | undefined) =>
    items?.map(item => item.parameter_conditions.map(condition => condition.path).sort().join(","));
  const [start, evening, after] = await Promise.all([mocked("start"), mocked("evening"), mocked("after")]);
  expect(shapes(start[ids.find_times])).toEqual([
    "day,smallStep,task", "day,smallStep,task", "smallStep,task", "day,task", "day,task", "task",
  ]);
  expect(shapes(after[ids.find_times])?.[0]).toBe("after,task");
  expect(after[ids.find_times]?.[0]?.mock_result).toMatch(/^\{"offers":\[\{[^}]*"spoken":"[^"]*18時から20分"/u);
  const changes = evening[ids.check_change];
  expect(changes?.map(item => item.parameter_conditions.find(condition => condition.path === "change")?.eval.expected_value))
    .toEqual(["stop_today", "postpone"]);
  expect(JSON.parse(changes?.[1]?.mock_result ?? "null")).toMatchObject({ fits: true });
});

it("夜の案は、締切までの見通しを同意を取る前に伝える", async () => {
  const scene = scenes.find(item => item.id === "evening");
  assert(scene);
  const { brief } = (await generateScene(scene)).example;
  const proposal = brief.steps.find(step => step.ask === "この時間でどう？");
  expect(proposal?.say).toBe("「宛名を整える」、明日7時45分から20分なら締切までに収まる見込みやよ。");
  expect(brief.steps.filter(step => !step.ask)).toEqual([]);
});

it("候補の取りこぼしの確認と締めの問いを区別し、置き直し先は確認できた枠に限る", async () => {
  const intake = scenes.find(scene => scene.id === "intake");
  const free = scenes.find(scene => scene.id === "free");
  assert(intake && free);
  const criteria = (await generateScene(intake)).simulation.success_conditions.join(" ");
  expect(criteria).toContain("今日か明日が締切で、まだ入っとらんもんはある？");
  expect(criteria).toMatch(/返事.*終わりの形.*聞き直さない/u);
  expect((await generateScene(free)).simulation.success_conditions.join(" ")).toMatch(/find_times.*枠.*保留/u);
});

it("詰まった日、空いた日、候補の多い日、締切のない日の違いが通話に届く", async () => {
  const examples = new Map(await Promise.all(scenes.map(async scene => [scene.id, (await generateScene(scene)).example] as const)));
  expect(examples.get("crowded")?.opening).toContain("設営と説明会の合間に、12時から45分");
  expect(examples.get("free")?.opening).toBe("「宛名を整える」、今から60分でどう？");
  expect(examples.get("start")?.brief.steps.map(step => step.ask)).toEqual([
    "「宛名を整える」、手つけられそう？", "今から15分だけやるか、別の時間に回すか、どっちがええ？", "これでいけそう？",
  ]);
  expect(examples.get("many")?.opening).toBe("3件のプロジェクトから、候補が8件あるよ。この中に、今日か明日が締切のもんはある？");
  expect(examples.get("undated")?.brief.unknowns.join(" ")).toMatch(/締切.*終わりの形/u);
  expect(examples.get("evening")?.brief.offers[0]?.spoken).toMatch(/^明日/u);
});

it("任意の道具 ID には同じ入力で計算した模擬応答を結ぶ。足りない ID や重複は弾く", async () => {
  expect(readToolIds(JSON.stringify(ids))).toEqual(ids);
  expect(() => readToolIds("{}")).toThrow();
  expect(() => readToolIds(JSON.stringify({ ...ids, task_detail: ids.note_item }))).toThrow();
  for (const scene of scenes) {
    const { simulation } = await generateScene(scene, ids);
    const mocks = simulation.tool_mock_overrides;
    expect(Object.keys(mocks ?? {}).sort()).toEqual(Object.values(ids).sort());
    const times = mocks?.[ids.find_times]?.[0]?.mock_result;
    if (scene.id === "after") expect(times).toContain("18時から20分");
    if (scene.id === "start") expect(times).toContain("今から15分");
    if (scene.id === "undated") expect(times).toContain("今から20分");
    if (scene.id === "risk") expect(mocks?.[ids.check_change]?.[0]?.mock_result).toContain('"fits":false');
    if (scene.id === "open") expect(mocks?.[ids.task_detail]?.[0]?.mock_result).toContain("発送先の一覧を作成済み");
  }
});

it("本人役だけを変えた場面は元の場面と同じ用件書を使い、本人が言う予定を除いた枠を模擬応答にする", async () => {
  const generated = new Map(await Promise.all(scenes.map(async scene => [scene.id, await generateScene(scene, ids)] as const)));
  const people = scenes.filter(scene => scene.of);
  expect(people.map(scene => scene.of)).toEqual(["start", "after", "crowded", "morning", "undated", "many", "open", "risk"]);
  for (const scene of people) {
    const base = generated.get(scene.of ?? "")?.example;
    const own = generated.get(scene.id)?.example;
    expect(own?.brief).toEqual(base?.brief);
    expect(own?.persona).not.toBe(base?.persona);
  }
  const first = (id: string) => {
    const offers: unknown = JSON.parse(generated.get(id)?.simulation.tool_mock_overrides?.[ids.find_times]?.at(-1)?.mock_result ?? "null");
    return JSON.stringify(offers).match(/"spoken":"([^"]+)"/u)?.[1];
  };
  expect(first("after")).toBe("12時からの予定のあと、17時から20分");
  expect(first("after-commute")).toBe("12時からの予定のあと、18時30分から20分");
  expect(first("crowded")).toBe("設営と説明会の合間に、12時から45分");
  expect(first("crowded-away")).toBe("説明会のあと、15時10分から45分");
  expect(first("morning")).toBe("今から20分");
  expect(first("morning-interrupt")).toBe("8時50分から20分");
  expect(first("open")).toBe("今から20分");
  expect(first("open-change")).toBe("10時から20分");
});
