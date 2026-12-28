import { compact } from "../../planning/placement-rule";

/** 作業 1 つに付いた呼び名。タスクの題名と、その中の一歩の題名は同じ key になる。 */
export interface WorkName { key: string; name: string }
export interface Mention { key: string; start: number; end: number }

const everyday = /^(?:作業|予定|時間|今日|明日|今週|来週|最初|一歩|午前|午後|準備|開始|確認|提出|作成|締切|\d+)$/u;

function longestShared(text: string, word: string) {
  for (let size = word.length; size >= 2; size--) {
    for (let from = 0; from + size <= word.length; from++) {
      const part = word.slice(from, from + size);
      if (size === 2 && !/^\p{Script=Han}{2}$/u.test(part)) continue;
      const start = everyday.test(part) ? -1 : text.indexOf(part);
      if (start >= 0) return { start, end: start + size };
    }
  }
}

function mentionOf(text: string, title: string) {
  const name = compact(title);
  const whole = text.indexOf(name);
  if (name && whole >= 0) return { start: whole, end: whole + name.length };
  const words = name.match(/[\p{Script=Han}\p{Script=Katakana}ーA-Za-z0-9]{2,}/gu) ?? [];
  return words.flatMap(word => longestShared(text, word) ?? []).sort((a, b) => (b.end - b.start) - (a.end - a.start))[0];
}

/** 話に出た作業を、題名の全体か、題名の中の語で見つける。「英語レポート」と言ったとき「化学レポート」は数えない。 */
export function mentionedWorks(text: string, names: readonly WorkName[]): Mention[] {
  const longest = new Map<string, Mention>();
  for (const { key, name } of names) {
    const at = mentionOf(text, name);
    const known = longest.get(key);
    if (at && (!known || at.end - at.start > known.end - known.start)) longest.set(key, { key, ...at });
  }
  const found = [...longest.values()];
  return found.filter(one => !found.some(other =>
    other.start <= one.start && other.end >= one.end && other.end - other.start > one.end - one.start));
}
