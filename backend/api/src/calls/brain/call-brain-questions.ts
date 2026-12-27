import { compact } from "../../planning/placement-rule";

function statement(text: string) {
  return compact(text).replace(/^(?:そっか|うん|なるほどね?)[、,]/u, "").replace(/[。!]+$/u, "")
    .replace(/[よね]$/u, "").replace(/です$/u, "")
    .replace(/とった$/u, "てた").replace(/とる$/u, "てる").replace(/どる$/u, "でる")
    .replace(/([かがさたなばまらわえけせれめきし])ない$/u, "$1ん");
}

const qualification = /ない|なかった|ん|ず|たい|たく|たかった|かも|わけ|と思|らしい|みたい|はず|けど|なら|たら|のに|って|と言/u;
const noun = /^[\p{Script=Han}\p{Script=Katakana}々ー]+$/u;

export function restates(body: string, utterances: readonly string[]) {
  const claim = statement(body);
  if (!claim) return false;
  return utterances.some(text => {
    const source = statement(text);
    if (source === claim) return true;
    if (claim === source + "ところ" && /[うくぐすつぶむる]$/u.test(source)) return true;
    if (source.endsWith(claim)) {
      const prefix = source.slice(0, -claim.length);
      if (qualification.test(prefix)) return false;
      if (prefix.endsWith("の")) return actions.test(prefix.slice(0, -1));
      if (!/[はが]$/u.test(prefix)) return false;
      return /^(?:進|すす|終わ|おわ|始ま|残|のこ|決ま|止ま|でき|出来|足り)/u.test(claim)
        && !/[はがをにで、,]/u.test(claim);
    }
    const topic = claim.replace(/な$/u, "");
    return noun.test(topic) && source.startsWith(topic + "を") && !qualification.test(source.slice(topic.length));
  });
}

const interrogative = /(?:何|なに|どこ|どれ|誰|だれ|いつ|どっち|どちら)(?!か(?!ら|な[?。]?$)|(?:に|と|へ|から|まで|で)?も|だって)|なんで(?!も)|どんな|どの|どう(?!か|も|せ|しても|にか|やら|でも)/u;
const suggestion = /(?:の[はがも]|[ただ]ら|[てで]は|とか|なら|って|[でにと、,])どう(?:[?。]|$|か|やろ|じゃろ|だろ|です|でしょ|なん|よ[?。]|ね[?。])/u;
const why = /なんで(?!も)|何で(?!も)|なぜ|何故|どうして(?![るいほおみ])/u;
const ownView = /(?:なんで|何で|なぜ|何故|どうして)[?。]*$|(?:思う|思った|感じる|感じた|迷ってる|迷っとる)(?:の|ん)?[?。]*$/u;
const link = /から|けど|ので|のは|のに|なら/gu;
const relative = /(?:どこ|どれ|どちら|どっち|いつ|何|なに|これ|どの(?:へん|あたり))$/u;
const preference = /(?:気が重い|したい|やりたい|困っとる|困ってる|近い|うまくいかんかった)$/u;

function questionPart(text: string, heard: readonly string[], results: readonly string[]) {
  let start = 0;
  for (const match of text.matchAll(link)) {
    const clause = text.slice(start, match.index).replace(/^[、,]/u, "");
    const connector = match[0];
    if ((connector === "から" || connector === "なら") && relative.test(clause)) continue;
    if (connector === "のは" && preference.test(clause)) continue;
    if (connector === "から" && /(?:時|時半|\d分|:\d\d|朝|昼|夜|午前|午後)$/u.test(clause)
      && results.some(result => compact(result).includes(clause + connector))) continue;
    if (!restates(clause, heard) && !results.some(result => compact(result).replace(/。$/u, "") === clause)) return "";
    start = match.index + connector.length;
  }
  return text.slice(start).replace(/^[、,]/u, "");
}

const questionWord = /^(?:どういう|どうやって|どうして(?!いく|ほしい)|どちら|どっち|どんな|どの|どこ|どれ|だれ|誰|何|なにか?|いつ|なんで|どう)/u;
const subject = /^(?:これ|それ|そう|その|いま|今|先|次|つぎ|最初|最後|一番|いちばん|一人|一緒|一歩|一旦|一応|ほんと|ほか|続き|自分|相手|気持ち|気|手|部分|場所|理由|方法|作業|順番|内容|意味|時間|感じ|話|ころ|頃|くらい|あたり|へん|ところ|ふう|こと|あと|もう少し)/u;
const particle = /^(?:って|から|まで|なら|[はがのをにでとへも])/u;
const sourceWord = /^(?:[\p{Script=Han}々]+(?:[きしみめえげりけ](?=[はがのをにでとへも]))?|[\p{Script=Katakana}ー]+)/u;

const actions = /^(?:作業|相談|提出|準備|発表|確認|連絡|開始|完了|練習|整理|修正|作成|選択|勉強|予定|計画)$/u;
const predicates = [
  /^(?:する|したい|した|していく|しとる|してる|してほしい|しておく|しやすい|やる|やりたい|やりやすい|やった|やってみたい|やっとる|できる|できそう|できた|できてる|できとる)$/u,
  /^(?:始め|はじめ|進め|すすめ|決め|きめ|変え|考え|つなげ|手をつけ|伝え|見せ|終え|分け)(?:る|た|たい|そう|とる|てる|やすい|られそう|られた)$/u,
  /^(?:(?:終|お|変)わ(?:る|った|っとる|ってる|りそう)|(?:進|すす)(?:む|んだ|んどる|んでる|まんと思う)|(?:止ま|残|のこ|困|かか|掛か|引っかか|ひっかか|とりかか|取りかか|気にな)(?:る|った|ってる|っとる|りそう))$/u,
  /^(?:(?:聞|書)(?:く|いた|けた|けそう|きたい|けばよさそう)|話(?:す|したい|せる|せそう)|読(?:む|んだ|めた|めそう|みたい)|(?:作|送)(?:る|った|れた|れそう|りたい)|作っとく|選(?:ぶ|んだ|びたい|べた|べそう)|見直(?:す|したい)|動か(?:す|したい)|優先したい|急ぐ)$/u,
  /^(?:あった|ある|なる|なった|なりそう|分かる|迷っとる|迷ってる|思う|思った|感じた|感じる|足りん|しっくりこん|難しい|難しかった|よさそう|うれしい|重い|軽い|近い|助かる)$/u,
];
const modifier = /^(?:あれば|あると|分かれば|決めたら|できたら|終わったら|なったら|終わりに|見せる|やるのが|したい|やりたい|伝えたい|困っとる|困ってる|うまくいかんかった|引っかかる|ひっかかる|重い|近い|足りん)/u;

export function openQuestion(text: string, utterances: readonly string[], context: readonly string[], results: readonly string[]) {
  const part = questionPart(text, utterances, results);
  if (!interrogative.test(part) && !/^なにか(?:引っ|ひっ)かかる/u.test(part)) return false;
  if (suggestion.test(text) || (why.test(part) && !ownView.test(part))) return false;
  const sources = [...utterances, ...context, ...results].map(compact);
  let rest = part.replace(/[?。]$/u, "").replace(/(?:なん|かいね|かな|ですか|(?<=[るたいくだう])ん|の)$/u, "");
  while (rest) {
    if (predicates.some(pattern => pattern.test(rest))) return true;
    const term = questionWord.exec(rest) ?? subject.exec(rest) ?? modifier.exec(rest) ?? particle.exec(rest);
    if (term) {
      rest = rest.slice(term[0].length);
      continue;
    }
    const word = sourceWord.exec(rest)?.[0];
    if (!word || !sources.some(source => source.includes(word))) return false;
    rest = rest.slice(word.length);
    if (/^(?:する|し)/u.test(rest) && !actions.test(word)) return false;
  }
  return true;
}

const written = /\d{1,2}:\d{2}|[\p{Script=Han}\p{Script=Katakana}々ーA-Za-z0-9]+/gu;
const closedParticle = /^(?:もう|まだ|いま|って|から|まで|[はがのをにでとへも])/u;

export function closedQuestion(text: string, utterances: readonly string[], titles: readonly string[], results: readonly string[]) {
  const part = questionPart(text, utterances, results);
  if (!part || interrogative.test(part) || suggestion.test(text) || /しておく|作っとく|してほしい/u.test(part)) return false;
  const sources = [...utterances, ...titles, ...results].map(compact);
  for (const [word] of text.matchAll(written)) {
    if (!sources.some(source => source.includes(word))) return false;
  }
  let rest = part.replace(/[?。]$/u, "").replace(/(?:ですか|かな|かいね|の)$/u, "").replace(/ていますか$/u, "てる");
  while (rest) {
    if (predicates.some(pattern => pattern.test(rest))) return true;
    const marker = closedParticle.exec(rest);
    if (marker) {
      rest = rest.slice(marker[0].length);
      continue;
    }
    const word = sourceWord.exec(rest)?.[0] ?? rest.match(written)?.[0];
    if (!word || !rest.startsWith(word) || !sources.some(source => source.includes(word))) return false;
    rest = rest.slice(word.length);
    if (/^(?:する|し|でき)/u.test(rest) && !actions.test(word)) return false;
  }
  return false;
}
