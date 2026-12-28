import { localDate, localMinuteOfDay } from "@felsmata/rhythm";
import { dateWord, spokenDate } from "../../planning/one-off-plan";
import { compact, spokenWindow } from "../../planning/placement-rule";
import { titleKey } from "../../tasks/task-actions";
import type { CallOffer } from "../call-offers";
import { backchannel, clauses, dialogueTurns, replyVerdict, type Turn, type Verdict } from "./dialogue";
import { eventWord, joinWeek, offersAt, spokenTimes } from "./spoken-times";
import { mentionedWorks, type WorkName } from "./work-names";

export function taskNamed<T extends { title: string }>(title: string, tasks: readonly T[]) {
  const [task, another] = tasks.filter(one => titleKey(one.title) === titleKey(title));
  return another ? undefined : task;
}

/** agreed は確認画面で最初から入れ、unsure は切で出す。どちらでもない案は返さない。 */
export interface SpokenStart { offer: CallOffer; taskId?: string; verdict: "agreed" | "unsure" }

interface Context { today: string; timeZone: string; names: readonly WorkName[]; offers: readonly CallOffer[]; keyOf: (offer: CallOffer) => string }
type Reading = { kind: "offer"; offer: CallOffer; sure: boolean; ability: boolean }
  | { kind: "choice"; offers: CallOffer[]; works: string[] }
  | { kind: "unoffered"; works: string[] }
  | { kind: "confirm"; works: string[]; alone: boolean }
  | { kind: "question" | "statement"; works: string[] };

const past = /昨日|きのう|おととい|この前|前回|さっき/u;
const choosing = /どっち|どちら|どれ|(?<!ほ)どの|それとも|または|もしくは|あるいは|何時|いつ(?!も)/u;
const asksWhat = /何(?!時|か(?!ら)|で?も)|なに|誰|だれ|どこ(?!か)|どんな|なんで|なぜ|どうやって|いくつ/u;
const resumes = /^(?:か(?=[、,\d]|明日|今日|あさって)|それとも|または|もしくは|あるいは)/u;
const howAbout = String.raw`どう(?:かな|やろう?|でしょうか?|ですか|だろう)?|どない(?:やろう?|や)?`;
const letUs = String.raw`(?:し|いこ|行こ|やろ|始めよ|はじめよ|進めよ|(?:入れ|置い|やっ|いっ|し)とこ|にしよ|しよ)う?(?:か|や|な|ね)?`;
const fine = String.raw`(?:いい|ええ|よい|かまん|構わん|大丈夫|ok|オッケー)(?:かな|やろか?|ですか|か|よね|やんな|んちゃう)?`;
const able = String.raw`(?:いけ|行け|やれ|でき|始められ|取りかかれ)(?:そう|る|ます)(?:か|かな|ん)?`;
const willing = String.raw`(?:やってみ(?:ん|ない|る|よう?か?)|(?:始めて|はじめて)みる|せえへん|する|やる|始める|はじめる)`;
const proposes = new RegExp(`(?:${howAbout}|${letUs}|${fine}|${able}|${willing})$`, "iu");
const asksAbility = new RegExp(`(?:${fine}|${able}|${howAbout})$`, "iu");
const itself = String.raw`[こそ]の(?:案|時間|枠|形|一歩)`;
const theOffer = new RegExp(itself, "u");
const confirms = new RegExp(`^(?:ほな|ほんなら|じゃあ?|それじゃあ?|まずは?|とりあえず|、)*(?:(?:それ|これ|${itself}|そう|こう)(?:で|は|から|なら)?)?(?:${howAbout}|${letUs}|${fine}|${able}|${willing})$`, "iu");
const asksStart = new RegExp(`${itself}|始め|はじめ|進め|や(?:ろ|る|って)`, "u");
const suggests = new RegExp(`(?:\\?|${letUs}|${howAbout})[。!]?$`, "u");
const declares = /(?:(?:し|入れ|置い)(?:とく|ておく)|にする|でいく|しよう|いこう|やろう|始めよう|決まり|決定)(?:やね|だね|な|ね|わ|で|よ)*$/u;
const otherTopic = /締め?切|期限|提出日|予定[はが]?(?:ある|入)|体調|しんど|眠|起き|場所|終わ(?:る|り|っ)|間に合|ゴール|目標|目的|一区切り/u;
const reason = /(?:けん|から|ので|し)$/u;
const spokenDay = new RegExp(`(?:${dateWord.source})(?:日)?の?$`, "u");
const spokenPeriod = /(?:午前|朝|午後|昼|夕方|夜|晩|深夜)の?$/u;
const noun = String.raw`[\p{Script=Han}\p{Script=Katakana}ー]{2,}`;
const nounAfter = new RegExp(`^(?:から|に|の)?(?:\\d+分(?:だけ|くらい|ほど)?)?、?[でを]?(${noun})`, "u");
const nounBefore = new RegExp(`(${noun})[をは]、?(?:${dateWord.source}|午前|朝|午後|昼|夕方|夜|晩)?の?$`, "u");
const neutral = /予定|時間|作業|集中|休憩|今日|明日|午前|午後|夕方|最初|開始|続き|大丈夫|一緒/u;
const fromNow = "今から";
const startsNow = /^(?:今|いま)(?:すぐ)?から(?:(\d+)分)?(?:だけ)?(?:やる|やろう?|やってみる|始める|はじめる|する|いく|いこう?|お願い(?:します)?)?(?:です|やね|だね|ね|な|よ|や|で|わ)*$/u;

/** 相づちで割れた AI の話を元の 1 文に戻す。「16時から考察、」「うん」「か、明日10時？」を 2 つの提案として読むため。 */
function joinInterrupted(turns: Turn[]): Turn[] {
  const joined: Turn[] = [];
  for (const turn of turns) {
    const [previous, between] = joined.slice(-2);
    if (turn.speaker === "character" && previous?.speaker === "character" && between?.speaker === "caller"
      && backchannel(between.text) && (/[、,…]$|\.{2,}$/u.test(previous.text) || resumes.test(turn.text))) {
      previous.text += turn.text;
      joined.pop();
    } else joined.push({ ...turn });
  }
  return joined;
}

interface Found { index: number; end: number; offers: CallOffer[] }

function dayBefore(text: string, today: string) {
  const word = spokenDay.exec(text)?.[0];
  return word && spokenDate(word, today);
}

function latestEach(offers: readonly CallOffer[], keyOf: Context["keyOf"]) {
  const latest = new Map<string, CallOffer>();
  for (const offer of offers) {
    const kept = latest.get(keyOf(offer));
    if (!kept || Date.parse(kept.startAt) < Date.parse(offer.startAt)) latest.set(keyOf(offer), offer);
  }
  return [...latest.values()];
}

/** 案を出したときの言い回し（spoken）を先に探し、残りを時刻として読む。 */
function startsIn(text: string, works: readonly string[], { offers, today, timeZone, keyOf }: Context): Found[] {
  let rest = text;
  const found: Found[] = [];
  const phrases = new Set(offers.map(offer => compact(offer.spoken)));
  for (const phrase of [...phrases].sort((a, b) => b.length - a.length)) {
    const index = rest.indexOf(phrase);
    const before = rest.slice(0, Math.max(index, 0));
    if (index < 0 || /[\d:]$/u.test(before) || spokenPeriod.test(before)) continue;
    const day = dayBefore(before, today);
    const same = offers.filter(offer => compact(offer.spoken) === phrase
      && (!day || localDate(Date.parse(offer.startAt), timeZone) === day));
    if (!same.length) continue;
    found.push({ index, end: index + phrase.length, offers: phrase.startsWith(fromNow) ? latestEach(same, keyOf) : same });
    rest = before + "・".repeat(phrase.length) + rest.slice(index + phrase.length);
  }
  for (const time of spokenTimes(rest, today, works)) {
    if (time.role === "start") found.push({ index: time.index, end: time.end, offers: offersAt(time, offers, timeZone) });
  }
  return found.sort((a, b) => a.index - b.index);
}

function nearestDay(offers: CallOffer[], text: string, { today, timeZone }: Context) {
  const days = new Set(offers.map(offer => localDate(Date.parse(offer.startAt), timeZone)));
  if (days.size < 2) return offers;
  const word = text.match(dateWord)?.at(-1);
  const day = word ? spokenDate(word, today) : today;
  return offers.filter(offer => localDate(Date.parse(offer.startAt), timeZone) === day);
}

function oneEach(offers: readonly CallOffer[], { keyOf }: Context) {
  return [...new Map(offers.map(offer => [keyOf(offer) + " " + String(Date.parse(offer.startAt)), offer])).values()];
}

function listed(text: string, { start, end }: { start: number; end: number }) {
  return /^(?:と(?!り)|か(?!ら)|や(?=\p{Script=Han}|\p{Script=Katakana})|・)/u.test(text.slice(end)) || /(?:(?<!あ)と|それか|(?<![なん何])か)$/u.test(text.slice(0, start));
}

const without = (text: string, spans: readonly string[]) => spans.reduce((value, span) => value.replace(span, ""), text);

/** 「それでいい？」が指す直前の節が、開始の案の話かどうか。「締切が明日やけん」のような添えた理由は飛ばす。 */
function confirmsStart(parts: readonly string[], spans: readonly string[], context: Context) {
  const [question = "", ...before] = [...parts].reverse();
  if (asksStart.test(question)) return "yes";
  const subject = before.find(part => !(otherTopic.test(without(part, spans)) && reason.test(part))) ?? "";
  if (theOffer.test(subject)) return "yes";
  if (otherTopic.test(without(subject, spans))) return "no";
  return /\d分/u.test(subject) || startsIn(subject, spans, context).length || mentionedWorks(subject, context.names).length ? "yes" : "unsure";
}

/** AI の 1 回の発話が、どの作業をいつ始める提案かを読む。問いかけの無い言い切りと、中身を聞く問いは提案にしない。 */
function readCharacter(said: string, context: Context): Reading {
  const sentences = joinWeek(said).split(/(?<=[。!?])/u).filter(sentence => !past.test(sentence));
  const asked = sentences.filter(sentence => suggests.test(sentence)).at(-1);
  const last = (asked ?? sentences.at(-1) ?? "").replace(/[。!?]+$/u, "");
  const text = sentences.join("");
  const parts = sentences.slice(0, asked ? sentences.lastIndexOf(asked) + 1 : undefined).join("").split(/[、,。!?]/u).filter(Boolean);
  const mentions = mentionedWorks(text, context.names);
  const works = mentions.map(mention => mention.key);
  const spans = mentions.map(({ start, end }) => text.slice(start, end));
  const starts = startsIn(text, spans, context);
  const aside: Reading = { kind: asked ? "question" : "statement", works };
  if (/[、,]$/u.test(said)) return aside;
  if (!starts.length) {
    const [work, another] = works;
    if (work && !another && /何時|いつ/u.test(last) && !otherTopic.test(last)) {
      return { kind: "choice", works, offers: context.offers.filter(offer => context.keyOf(offer) === work) };
    }
    return confirms.test(last) && !otherTopic.test(text) ? { kind: "confirm", works, alone: sentences.length === 1 } : aside;
  }
  const confirmed = asked && confirms.test(parts.at(-1) ?? "") ? confirmsStart(parts, spans, context) : undefined;
  const carries = startsIn(last, spans, context).length > 0 || mentionedWorks(last, context.names).length > 0;
  const proposal = confirmed ? confirmed !== "no" : carries && !otherTopic.test(without(parts.at(-1) ?? "", spans)) && !asksWhat.test(without(last, spans))
    && ((asked && proposes.test(last)) || declares.test(last));
  if (!proposal && !choosing.test(last)) return aside;
  const known = starts.filter(start => start.offers.length);
  const pool = known.map(start => nearestDay(start.offers, text.slice(0, start.end), context));
  const named = mentions.length ? pool.map(offers => offers.filter(offer => works.includes(context.keyOf(offer)))) : pool;
  const offers = oneEach(named.flat(), context);
  const moments = new Set(pool.flat().map(offer => Date.parse(offer.startAt)));
  if (choosing.test(text) || moments.size > 1 || (known.length && known.length < starts.length)
    || mentions.some(mention => listed(text, mention))) return { kind: "choice", offers, works };
  const [offer, another] = offers;
  if (!offer) return { kind: "unoffered", works };
  if (another) return { kind: "choice", offers, works };
  const [time] = known;
  const other = !mentions.length && time
    && (nounAfter.exec(text.slice(time.end))?.[1] ?? nounBefore.exec(text.slice(0, time.index))?.[1]);
  return { kind: "offer", offer, sure: confirmed !== "unsure" && (!other || neutral.test(other) || eventWord.test(other)),
    ability: confirms.test(last) || asksAbility.test(last) };
}

interface Reply { verdict: Verdict; times: CallOffer[][]; works: string[]; changed: boolean; clashes: (offer: CallOffer) => boolean }

/** 時刻と題名を外して返事を読む。「16時で」「考察ね」のような復唱は同意になる。 */
function readCaller(said: string, ability: boolean, context: Context): Reply {
  const { today, timeZone, names, offers } = context;
  const text = joinWeek(said);
  const mentions = mentionedWorks(text, names);
  const spans = mentions.map(({ start, end }) => text.slice(start, end));
  const times: CallOffer[][] = [];
  const events: { window: number[]; date?: string }[] = [];
  const words = clauses(text).map(clause => {
    const now = startsNow.exec(clause);
    if (now) {
      const phrase = now[1] ? fromNow + now[1] + "分" : fromNow;
      times.push(offers.filter(offer => now[1] ? compact(offer.spoken) === phrase : compact(offer.spoken).startsWith(phrase)));
      return "うん";
    }
    const spoken = spokenTimes(clause, today, spans);
    const named = spans.some(span => clause.includes(span));
    if (!named && eventWord.test(clause) && /\d(?:時|:)/u.test(clause)) {
      const day = clause.match(dateWord)?.[0];
      events.push({ window: spokenWindow(clause), ...(day ? { date: spokenDate(day, today) } : {}) });
      return "";
    }
    const starts = spoken.filter(time => time.role === "start");
    const rest = [...starts].reverse().reduce((value, time) => value.slice(0, time.index) + value.slice(time.end), clause);
    const plain = without(rest, spans);
    const echo = (named || starts.length > 0)
      && /^(?:から|に|で|の|は|を|スタート|開始|\d+分)*(?:です|やね|だね|ね|な|よ|や|で|お願い(?:します)?)*$/u.test(plain);
    const refused = replyVerdict(plain) === "no";
    if (!refused) times.push(...starts.map(time => offersAt(time, offers, timeZone)));
    if (echo) return "うん";
    return plain === clause ? clause : plain.replace(/^(?:から|に|で|は|を)+/u, "");
  });
  return {
    verdict: replyVerdict(words.filter(Boolean).join("。"), { askedAbility: ability }),
    times, works: mentions.map(mention => mention.key),
    changed: /やっぱ|変え|変更|ずら|[にが](?:して|する|いい|ええ)|から(?:始め|はじめ|やる|する|進める|取りかか)/u.test(text),
    clashes: offer => {
      const at = Date.parse(offer.startAt);
      const start = localMinuteOfDay(at, timeZone);
      return events.some(({ window: [from, until], date }) => from !== undefined && from >= 0
        && (!date || date === localDate(at, timeZone)) && from < start + offer.minutes && (until === undefined ? from >= start : until > start));
    },
  };
}

const refersBack = /やっぱ|さっきの|今の|それ(?:は|も)?(?:なし|やめ|無理)|取り?消|撤回|キャンセル/u;
const withdraws = /無理|むり|あかん|やめ|やら(?:ん|ない)|し(?:ない|ません)|せえへん|でき(?:ない|ん|へん)|いら(?:ん|ない)|見送/u;
const closes = /(?:ほか|他)(?:に|は|で)|手伝|何かあ(?:る|れ|った)|確認画面/u;
const reconsiders = /待って|迷|悩|考え直|どうしよ|自信ない|やめようかな/u;

/**
 * 文字起こしと、通話で出した案から、本人が合意した開始を取り出す。
 * 案に無い時刻、2 つ並べた提案、提案でない問いへの返事は合意にしない。あとの取り消しと変更は、最後の合意に従う。
 */
export function spokenStarts(lines: readonly string[], offers: readonly CallOffer[], { startedAt, timeZone, tasks = [] }: {
  startedAt: number; timeZone: string; tasks?: readonly { id: string; title: string }[];
}): SpokenStart[] {
  if (!offers.length) return [];
  const taskOf = (offer: CallOffer) => offer.taskId ?? taskNamed(offer.title, tasks)?.id;
  const keyOf = (offer: CallOffer) => taskOf(offer) ?? titleKey(offer.title);
  const context: Context = {
    offers, timeZone, keyOf, today: localDate(startedAt, timeZone),
    names: [...offers.map(offer => ({ key: keyOf(offer), name: offer.title })), ...tasks.map(task => ({ key: task.id, name: task.title }))],
  };
  const kept = new Map<string, SpokenStart>();
  let last: string | undefined;
  let heard: Reading | undefined;
  let before = "";
  let nodded = false;
  let closing = false;
  let unanswered = false;

  const keep = (offer: CallOffer, verdict: SpokenStart["verdict"]) => {
    const key = keyOf(offer);
    const before = kept.get(key);
    if (verdict === "unsure" && before?.verdict === "agreed" && Date.parse(before.offer.startAt) !== Date.parse(offer.startAt)) return;
    kept.delete(key);
    kept.set(key, { offer, verdict });
    last = key;
  };
  const drop = (offer: CallOffer) => {
    const key = keyOf(offer);
    if (Date.parse(kept.get(key)?.offer.startAt ?? "") === Date.parse(offer.startAt)) kept.delete(key);
  };
  const keysOf = (works: string[]) => works.filter(key => kept.has(key));
  const sameWork = (key: string) => (offer: CallOffer) => keyOf(offer) === key;

  const revise = (text: string, reply: Reply) => {
    for (const { offer } of [...kept.values()]) if (reply.clashes(offer)) keep(offer, "unsure");
    const direct = heard?.kind !== "question" && heard?.kind !== "choice";
    const back = refersBack.test(text);
    const named = keysOf(reply.works);
    if (reply.works.length && !named.length) return;
    const targets = named.length ? named : last ? [last] : [];
    const [target] = targets;
    if (!target || !kept.has(target)) return;
    const agreed = [...kept.values()].filter(({ offer }) => reply.times.flat().includes(offer));
    if (reply.times.length && !agreed.length && reply.changed && (direct || back || named.length)) {
      const [next, another] = oneEach(reply.times.flat().filter(sameWork(target)), context);
      kept.delete(target);
      if (next && !another && reply.verdict !== "no" && reply.verdict !== "ask") keep(next, reply.verdict === "unsure" ? "unsure" : "agreed");
      return;
    }
    if (reply.verdict === "no") {
      // 締めの「ほかにある？」への「いえ、大丈夫です」は、決めた開始の取り消しではない。
      if (closing && !back && !named.length && !withdraws.test(text)) return;
      const timed = clauses(joinWeek(text)).flatMap(clause => spokenTimes(clause, context.today))
        .flatMap(time => offersAt(time, [...kept.values()].map(({ offer }) => offer), timeZone));
      if (named.length) named.forEach(key => kept.delete(key));
      else if (timed.length) timed.forEach(drop);
      else if (back || direct) kept.delete(target);
    } else if (reconsiders.test(text) && (back || direct || named.length)) {
      for (const key of targets) {
        const entry = kept.get(key);
        if (entry) keep(entry.offer, "unsure");
      }
    }
  };

  const answer = (text: string, reading: Reading) => {
    const reply = readCaller(text, reading.kind === "offer" && reading.ability, context);
    const elsewhere = reply.works.length > 0 && keysOf(reply.works).length > 0;
    if (reading.kind === "unoffered") {
      if (reply.verdict !== "yes") return reply.verdict;
      const targets = reading.works.length ? keysOf(reading.works) : last ? [last] : [];
      targets.forEach(key => kept.delete(key));
      return reply.verdict;
    }
    if (reading.kind === "choice") {
      const picked = oneEach(reading.offers.filter(offer => (!reply.works.length || reply.works.includes(keyOf(offer)))
        && reply.times.every(group => group.includes(offer))), context);
      const [offer, another] = picked;
      const chosen = reply.times.length > 0 || (reply.works.length > 0 && !another);
      if (offer && !another && chosen && ["yes", "unsure", "other"].includes(reply.verdict)) keep(offer, reply.verdict === "unsure" ? "unsure" : "agreed");
      else revise(text, reply);
      return reply.verdict;
    }
    if (reading.kind !== "offer") {
      revise(text, reply);
      return reply.verdict;
    }
    const { offer, sure } = reading;
    if (elsewhere && !reply.works.includes(keyOf(offer))) {
      revise(text, reply);
      return reply.verdict;
    }
    const others = reply.times.filter(group => !group.some(one => keyOf(one) === keyOf(offer) && Date.parse(one.startAt) === Date.parse(offer.startAt)));
    if (others.length) {
      const [next, another] = oneEach(others.flat().filter(sameWork(keyOf(offer))), context);
      kept.delete(keyOf(offer));
      if (next && !another && !["no", "ask", "done"].includes(reply.verdict)) keep(next, reply.verdict === "unsure" ? "unsure" : "agreed");
    } else if (reply.clashes(offer) || reply.verdict === "no") drop(offer);
    else if (reply.verdict === "yes") keep(offer, sure ? "agreed" : "unsure");
    else if (reply.verdict === "unsure") keep(offer, "unsure");
    return reply.verdict;
  };

  for (const turn of joinInterrupted(dialogueTurns(lines))) {
    if (turn.speaker === "caller") {
      const verdict = answer(turn.text, heard ?? { kind: "statement", works: [] });
      unanswered = heard?.kind === "offer" && ["ask", "unsure"].includes(verdict);
      nodded = backchannel(turn.text);
      continue;
    }
    let reading = readCharacter(turn.text, context);
    // 「16時から考察60分やね」「うん」「これでいこか？」。言い切りと、続きの問いを合わせて 1 つの提案として読む。
    if (nodded && heard?.kind === "statement" && (reading.kind === "confirm" || reading.kind === "choice")) {
      reading = readCharacter(before.replace(/[。!]*$/u, "。") + turn.text, context);
    }
    before = turn.text;
    nodded = false;
    closing = closes.test(turn.text) && !startsIn(joinWeek(turn.text), [], context).length;
    const agreed = last ? kept.get(last) : undefined;
    if (reading.kind === "confirm") {
      const waiting = heard?.kind === "offer" ? heard : reading.alone && agreed
        ? { kind: "offer" as const, offer: agreed.offer, sure: true, ability: true } : undefined;
      heard = waiting && (!reading.works.length || reading.works.includes(keyOf(waiting.offer))) ? waiting : { ...reading, kind: "question" };
    } else if (reading.kind === "statement" && unanswered && heard?.kind === "offer") {
      const { offer } = heard;
      const repeated = startsIn(joinWeek(turn.text), [offer.title], context);
      heard = repeated.length > 0 && repeated.every(start => start.offers.includes(offer)) ? heard : reading;
    } else if (reading.kind === "choice" && !reading.works.length && agreed
      && reading.offers.every(offer => Date.parse(offer.startAt) === Date.parse(agreed.offer.startAt))) {
      // 「ほな16時な」。同じ時刻の案がほかの作業にもあるが、いま決めた開始の言い直し。
      heard = { kind: "offer", offer: agreed.offer, sure: agreed.verdict === "agreed", ability: false };
    } else heard = reading;
    unanswered = false;
  }
  return [...kept.values()].map(start => ({ ...start, taskId: taskOf(start.offer) }));
}
