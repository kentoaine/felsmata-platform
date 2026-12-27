const names = [
  /(?:氏名|姓名|本名|フルネーム|お?名前|名義人?|担当者名|差出人|宛名|ふりがな|フリガナ)[:=はが「『]\S|担当者?[:=]|(?:^|[、,])(?:姓|名)[:=]/u,
  /(?:氏名|姓名|本名|フルネーム|お?名前|名義人|担当者名|差出人|宛名|ふりがな|フリガナ)[\p{Script=Han}\p{Script=Katakana}a-z]{2}/iu,
  /(?:^|[^a-z])(?:(?:full|first|last|given|family|real|display|user)[_-]?)?name["']?[:=]|mynameis/iu,
  /\p{Script=Han}{2,6}(?:さん|さま|(?<![多同模仕異一有])様(?!式|子|態|相|々)|くん|君|(?<![神宮本拝御仏社大])殿(?!堂)|氏(?!名))/u,
  /\p{Script=Latin}(?:さん|様|氏(?!名)|先生)/u,
];
const spacedNames = [
  /(?<!\p{Script=Latin})(?:Mr|Mrs|Ms|Miss|Dr|Prof)(?:\. ?|[ +])(?=\p{Lu})\p{Script=Latin}/u,
  /(?<!\p{Script=Han})\p{Script=Han}{1,3} \p{Script=Han}{1,3} ?(?:さん|様|宛|[にへ](?:送|渡|連絡|提出|返信|報告)|と(?:会う|打合|相談|面談))/u,
];

const titledName = /([\p{Script=Han}々]{1,8}(?:[ \t]+[\p{Script=Han}々]{1,6})?|[\p{Script=Katakana}ー]{2,16}|\p{Script=Latin}{2,32})[ \t]*(?:先生|准教授|(?<!准)教授|助教|講師|部長|課長|係長|社長|店長|先輩|監督|コーチ)/u;
const latinWord = /(?=\p{Script=Latin})\p{Lu}\p{Ll}+(?:[-'’]\p{Lu}?\p{Ll}+)?/u;
const latinName = new RegExp(String.raw`(?<!\p{Script=Latin})${latinWord.source}(?:[ \t・]+(?:\p{Lu}\.[ \t]+)?${latinWord.source}){1,3}(?!\p{Script=Latin})`, "u");
const latinRecipient = /(?<![a-zA-Z])(?:[a-z]{2,32}[ \t]+[a-z]{2,32}|[A-Z]{2,32}[ \t]+[A-Z]{2,32})(?=[ \t]*(?:宛|[にへ].{0,20}(?:送|渡|返|連絡|報告|相談|提出|依頼)))/u;
const personName = new RegExp([titledName, latinName, latinRecipient].map(pattern => pattern.source).join("|"), "gu");
const roleWords = /^(?:指導|担当|担任|顧問|上司|営業|総務|人事|経理|開発|編集|大学|学校|研究室|非常勤|専任|客員|代表取締役)$/u;
const productWords = /^(?:Google (?:Docs|Drive|Scholar|Sheets|Calendar|Slides)|Apple Watch|Microsoft (?:Teams|Word|Excel)|Adobe Premiere|Claude Code|Visual Studio(?: Code)?|Premiere Pro|React Native|Android Studio|Final (?:Cut|Report)|After Effects|Pull Request|Machine Learning|Linear Algebra)$/iu;

function* personNames(text: string, requireRecipient: boolean) {
  for (const match of text.matchAll(personName)) {
    const name = match[1] ?? match[0];
    if (match[1] ? roleWords.test(name) : productWords.test(name.replace(/\s+/gu, " "))) continue;
    if (requireRecipient && !/^\s*(?:に|へ|宛)/u.test(text.slice(match.index + match[0].length))) continue;
    yield { index: match.index, length: name.length };
  }
}

const identifierName = /(?:内部|個人|ユーザー?|アカウント|会員|顧客|社員|学生|学籍|組織|タスク|行動|予定)(?:id|番号)|マイナンバー/iu;
const credentialName = /(?:apiキー|秘密鍵|秘密値|パスワード|パスコード|暗証番号|トークン|認証コード|認証情報|ペアリングコード)/iu;
const japaneseLabel = new RegExp("(?:" + identifierName.source + "|" + credentialName.source + ")(?:カード)?(?:の?番号|の値)?", "giu");
const labelUse = /^[はが][\p{Script=Han}ぁ-んァ-ヶー]*(?:用意|準備|入手|取得|発行|登録|設定|確認|記載|記入|入力|必要|分かる|わかる|ある|ない|渡す|管理|保存)(?![a-z\d:=])/iu;
const englishLabels = [
  /(?:user|account|task|action|node|event|group|team|org|tenant|profile|member|client|session|internal|device|request|thread|message)[ _-]?id/iu,
  /(?:api|private|access|service[ _-]?role|hmac|secret|token)[ _-]?key/iu,
  /[_-]?(?:token|secret|password|passwd|authorization|signature|passcode|otp)/iu,
];
const englishLabel = "(?:" + englishLabels.map(label => label.source).join("|") + ")";
const assigned = new RegExp(englishLabel + /["']?(?: *[:=#/] *(?=\S)|[はがを](?=[a-z\d]))/u.source, "giu");
const followedByWord = new RegExp(englishLabel + /["']?(?= +([a-z\d_+./=-]+))/u.source, "giu");

function* labeledValues(text: string, compact: string) {
  for (const source of text === compact ? [text] : [text, compact]) {
    for (const match of source.matchAll(assigned)) yield source.slice(match.index + match[0].length);
  }
  for (const [label, word = ""] of text.matchAll(followedByWord)) {
    if (/[_-]/u.test(label) || word.length >= 16 || /[\d_+/=]/u.test(word)) yield word;
  }
  for (const match of compact.matchAll(japaneseLabel)) {
    const rest = compact.slice(match.index + match[0].length);
    if (/^(?:[:=#]\S|[「『"'【]|を?[-+_]?[a-z\d]|\((?:例[:=]?)?[a-z]*\d)/iu.test(rest)
      || (/^[はが]\S/u.test(rest) && !labelUse.test(rest))) {
      yield rest.replace(/^(?:[:=#をはが]|\((?:例[:=]?)?)/u, "");
    }
  }
}

const identifiers = [
  /[a-f\d]{8}-?[a-f\d]{4}-?[a-f\d]{4}-?[a-f\d]{4}-?[a-f\d]{12}/iu,
  /(?:^|[^a-z])(?:uid|uuid|id)["']?[:=#]\S/iu,
];
const credentials = [
  /(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[a-zA-Z0-9_-]{34,}/u,
  /(?:^|[^a-z\d])(?:(?:bearer|basic)[ :=]+|fm[arc]_|sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|sb_secret_|sbp_|whsec_|pk_live_)[a-z\d_+./=-]+/iu,
  /[?&#](?:key|auth|sig|code)=[^&#\s]/iu,
  /eyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN[A-Z]*PRIVATEKEY-----/u,
];
const personalCondition = [
  /体調|病|薬|サプリ|診断|治療|症状|通院|受診|健診|検診|診察|健康|血圧|血糖|血中|心拍|脈拍|体温|体重|酸素飽和|疲労|疲れ|発熱|頭痛|月経|生理(?!学)/u,
  // 就寝・起床の時刻は暮らしの予定として扱い、眠れた長さや質は扱わない。
  /睡眠(?!時間(?:は|:)?\d{1,2}(?::\d|時(?!間)))|寝不足|寝てない|不眠|眠[いくれか]/u,
  /風邪|かぜ(?:で|を|気味)|ねつが|ずつう|不調|具合が?悪|熱が?(?:出|あ)|だる[いくか]|しんど|つら[いく]|めまい|吐き気|動悸|息切れ|(?:頭|腹|腰|喉|おなか)が?痛|腹痛/u,
  /インフルエンザ|コロナ|花粉症|アレルギー|喘息|処方|内科|外科|皮膚科|眼科|歯科|耳鼻科|耳鼻咽喉科|婦人科|小児科|泌尿器科|下痢|嘔吐|手術|入院|妊娠|つわり|咳が/u,
  /cough|nausea|migraine|asthma|surgery|prescription|burnout|adhd|menstruat|heavyperiod/u,
  /気分(?!転換)|(?<!(?:売上げ?|売り上げ|業績|成績|利益|需要|株価)[がは]?)落ち込|憂[う鬱]|うつ(?:病|っぽ|状態|気味)|鬱|不安(?!定)|イライラ|いらいら|ストレス(?!試験|テスト)|メンタル|心療|精神科/u,
  /コンディション|調子|余裕(?:の目安|[はが]?(?:低|少|高))|回復度|体力/u,
  /hrv|bpm|spo2|mmhg|medicat|illness|headache|fatigue|unwell|fever|exhausted|depress|anxiety|insomnia|diagnos|bloodpressure|bloodsugar|heartrate|sleepdebt/u,
  /緯度|経度|latitude|longitude/u,
];

export function conditionText(compact: string) {
  return compact.replace(/(?:pc|パソコン|スマホ|サーバー?|機器|端末|機械|ネットワーク)の調子|[情過白狂]熱|[試農火]薬|薬[品学理]|病理学|健康科学/giu, " ");
}

export function healthAdvice(text: string, normalized: string) {
  const diagnosis = /と診断(?:する|した|できる)|(?:病気|疾患|症候群|うつ病|風邪|糖尿病|高血圧|睡眠障害)(?:です|だ(?:[。!]|$|と)|に違いない|を診断)/u;
  const treatment = /(?:薬|錠剤)を?(?:処方|服用|飲む|飲んで|飲みましょう)|(?:治療|処方)(?:する|が必要|を行う)/u;
  const effect = /(?:治る|治す|治せる|予防できる|に効く|治療効果がある|(?:体調|症状|病気|痛み)が(?:必ず)?改善する)(?!か)/u;
  const advice = /(?:受診|通院|服薬|服用|治療|休養|睡眠|運動|水分補給|水分|休息|休む|休んで|休み|寝る|寝て|水を飲む|水を飲んで|医師に相談)(?:を|し|する|した|して|することを|を[と取摂]る|を[と取摂]って)?(?:勧め|おすすめ|すすめ|推奨|べき|ましょう|ください|が必要|方がいい)/u;
  const condition = /(?:寝不足|睡眠不足|体調不良|疲労|発熱|頭痛|体調が悪い|調子が悪い)(?:だ?から|な?ので|のため|が原因|により|なら)/u;
  const englishAdvice = /\b(?:you (?:should|must|need to) (?:take (?:your )?(?:medicine|medication)|see a doctor|rest|sleep|exercise)|this (?:will|can) (?:cure|treat|prevent) (?:your |the )?(?:illness|disease|symptoms|pain))\b/iu;
  return diagnosis.test(text) || treatment.test(text) || effect.test(text) || advice.test(text)
    || condition.test(conditionText(text)) || englishAdvice.test(normalized);
}

export function mentionsPersonalCondition(value: string, extra?: (text: string, compact: string) => boolean) {
  return inspect(value, (text, compact) => {
    const words = conditionText(compact.toLowerCase().replace(/[_.・-]/gu, ""));
    return personalCondition.some(pattern => pattern.test(words)) || !!extra?.(text, compact);
  });
}

const measurements = [
  /(?:心拍数?|脈拍|血圧|血糖値?|体温|体重|体脂肪率?|身長|歩数|呼吸数|血中酸素(?:濃度)?|酸素飽和度|睡眠スコア|回復度)(?:の?(?:測定値|実測値|値))?[:=はが(]?[-+]?\d/u,
  /(?:\bhr|hrv|spo2|bmi|heart[_-]?rate|blood[_-]?(?:pressure|sugar)|sleep[_-]?score|pulse|weight)["']?[:=はが(]?[-+]?\d/iu,
  /睡眠(?:時間)?[:=はが]?\d+(?:\.\d+)?(?:時間|分|h)|\d(?:時間|分)睡眠|\d{3}(?:歩|steps)/iu,
  /\d(?:bpm|拍\/分|mmhg|mg\/dl|mmol\/l)|\d{2}(?:\.\d+)?°[cf]/iu,
  /(?<![\d/])\d{3}\/\d{2}(?![\d/])/u,
];
const spacedPatterns = [
  /\bhr["']? *(?:[:=はが(] *)?[-+]?\d/iu,
  /(?:住所|自宅|住まい) \S/u,
  /(?:パスワード|暗証番号|認証コード|トークン|秘密鍵) (?![のをはがにでと])\S/u,
  /\d{1,3}\.\d+°?(?: *[ns] *| )[-+]?\d{1,3}\.\d+/iu,
];
const coordinates = [
  /(?:lat|lon|lng|latitude|longitude)[:=][-+]?\d|(?:緯度|経度|北緯|南緯|東経|西経|座標)[:=]?[-+]?\d/iu,
  /\d{1,3}\.\d+°?[ns]?[,、/][-+]?\d{1,3}\.\d+|度\d+分\d+秒|\d+°\d+['′]\d+/iu,
  /[ns][-+]?\d{1,2}(?:\.\d+)?°?[,、/]?[ew][-+]?\d{1,3}(?:\.\d+)?|\d{1,2}°?[ns][,、/]?\d{1,3}°?[ew]/iu,
];

function luhn(digits: string) {
  let sum = 0;
  for (let i = digits.length - 1; i >= 0; i--) {
    const value = Number(digits[i]) * ((digits.length - i) % 2 === 0 ? 2 : 1);
    sum += value > 9 ? value - 9 : value;
  }
  return sum % 10 === 0;
}

function containsPhoneOrCard(text: string) {
  if (/(?<!\d)\d{10,11}(?!\d)/u.test(text)) return true;
  const separated = text.replace(/[\s().・/ー_,、:〜~•の-]+/gu, " ");
  for (const [run] of separated.matchAll(/\+?\d+(?: \d+)*/gu)) {
    const groups = run.split(" ");
    for (let start = 0; start < groups.length; start++) {
      let digits = "";
      for (const group of groups.slice(start, start + 19)) {
        digits += group;
        if (digits.length > 19) break;
        if (/^(?:0\d{9,10}|\+[1-9]\d{7,14})$/u.test(digits)) return true;
        if (digits.length >= 13 && !digits.startsWith("+") && luhn(digits)) return true;
      }
    }
  }
  return false;
}

function containsAddress(text: string, compact: string) {
  if (/(?:住所|住まい|居住地|居所|住居|address)["']?[:=はが]|に住んで(?:い)?る/iu.test(compact)) return true;
  if (/(?:自宅|家)(?:[:=]|[はが]\p{Script=Han}{1,10}[都道府県市区町村])/u.test(compact)) return true;
  const address = text.replace(/(?<=\d) *[-ー] *(?=\d)/gu, "-");
  if (/〒|(?<!\d)\d{3}[\s-]\d{4}(?!\d)/u.test(address)) return true;
  if (/丁目|番地|号室|(?:東京都|北海道|大阪府|京都府|\p{Script=Han}{2,3}県).+?[市区町村]/u.test(compact)) return true;
  if (/[一二三四五六七八九十〇\d]+番[一二三四五六七八九十〇\d]+号/u.test(compact)) return true;
  if (/[東西南北][一二三四五六七八九十〇\d]+条[東西南北][一二三四五六七八九十〇\d]+/u.test(compact)) return true;
  if (/[市区]\p{Script=Han}{1,10}通\p{Script=Han}{1,10}(?:[上下][るル]|[東西]入)/u.test(compact)) return true;
  if (/\b\d+ (?:[\w.-]+ ){1,5}(?:street|st|avenue|ave|road|rd|lane|ln|boulevard|blvd|drive|dr)\b/iu.test(text)) return true;
  const withoutDates = address.replace(/(?<![\d-])\d{4}-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])(?![\d-])/gu, "");
  if (/[市区郡町村][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・]{0,16}\d+[-_の]\d+/u.test(withoutDates.replace(/ /gu, ""))) return true;
  return /住所|住まい|自宅|郵便番号|居住地|東京都|北海道|大阪府|京都府|[\p{L}][県市区郡町村]/u.test(compact)
    && /(?<!\d)\d{3}_?\d{4}(?!\d)|\d+[-_の]\d+[-_の]\d+/u.test(withoutDates);
}

const compactPatterns = [...identifiers, ...credentials, ...measurements, ...coordinates];
const encodedByte = /%[\da-f]{2}/iu;
const invisible = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}]/gu;

function hasPrivateValue(text: string, compact: string): boolean {
  return !labeledValues(text, compact).next().done || /\S@\S/u.test(compact)
    || compactPatterns.some(pattern => pattern.test(compact)) || spacedPatterns.some(pattern => pattern.test(text))
    || credentials.some(pattern => pattern.test(text)) || containsPhoneOrCard(text) || containsAddress(text, compact);
}

function inspectionForms(value: string) {
  const normalized = value.normalize("NFKC").replace(/[‐‑‒–—―−]/gu, "-").replace(/\s+/gu, " ");
  const text = normalized.replace(invisible, "").trim();
  const spaced = normalized.replace(invisible, " ").replace(/ +/gu, " ").trim();
  return text === spaced ? [text] : [text, spaced];
}

function* inspectionTexts(value: string) {
  for (const text of inspectionForms(value)) {
    yield text;
    if (!encodedByte.test(text)) continue;
    try {
      for (const decoded of inspectionForms(decodeURIComponent(text))) yield encodedByte.test(decoded) ? null : decoded;
    } catch {
      yield null;
    }
  }
}

function inspect(value: string, test: (text: string, compact: string) => boolean): boolean {
  for (const text of inspectionTexts(value)) {
    if (text === null || test(text, text.replace(/ /gu, ""))) return true;
  }
  return false;
}

export function containsPersonalData(value: string): boolean {
  return inspect(value, (text, compact) => hasPrivateValue(text, compact)
    || names.some(pattern => pattern.test(compact)) || spacedNames.some(pattern => pattern.test(text))
    || !personNames(text, true).next().done);
}

export function containsPrivateValue(value: string): boolean {
  return inspect(value, hasPrivateValue);
}

const mask = "＊＊＊";
const identifiersToMask = [
  /(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s<>"「」『』【】、。！？]+/iu,
  /[a-z0-9._%+'-]+\s*@\s*[a-z0-9_-]+(?:\s*\.\s*[a-z0-9_-]+)*/iu,
  /(?<!\d)(?:\+[1-9]|\(?0)(?:[\s.()・/ー_-]*\d){7,}/u,
  /(?<!\d)\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}/u,
  /(?:〒\s*)?(?<!\d)\d{3}\s*[ー-]?\s*\d{4}(?!\d)/u,
  /\d{4}(?:[ -]\d{4}){2,}|\d{7,}/u,
];
const contact = new RegExp(identifiersToMask.map(pattern => pattern.source).join("|"), "giu");

export function maskPersonalData(value: string) {
  const text = value.replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");
  const normalized = text.replace(/[！-～]/gu, char => char.normalize("NFKC")).replace(/[‐‑‒–—―−]/gu, "-");
  let result = "";
  let start = 0;
  for (const match of normalized.matchAll(contact)) {
    result += text.slice(start, match.index) + mask;
    start = match.index + match[0].length;
  }
  const withoutContacts = result + text.slice(start);
  const words = withoutContacts.replace(/[Ａ-Ｚａ-ｚ　]/gu, char => char.normalize("NFKC"));
  let offset = 0;
  let hidden = "";
  for (const name of personNames(words, false)) {
    hidden += withoutContacts.slice(offset, name.index) + mask;
    offset = name.index + name.length;
  }
  return { text: hidden + withoutContacts.slice(offset), masked: start > 0 || offset > 0 };
}

export function isMaskedText(original: string, text: string): boolean {
  if (original === text) return true;
  const parts = text.split(mask);
  const first = parts.shift();
  const last = parts.pop();
  if (first === undefined || last === undefined || !original.startsWith(first) || !original.endsWith(last)) return false;
  let offset = first.length;
  for (const part of parts) {
    const code = original.codePointAt(offset);
    if (code === undefined) return false;
    const index = original.indexOf(part, offset + (code > 0xffff ? 2 : 1));
    if (index < 0) return false;
    offset = index + part.length;
  }
  return offset < original.length - last.length;
}

function regexLiteral(value: string) {
  return value.replace(/[.*+?^$(){}|[\]\\]/gu, "\\$&");
}

export function privateValueCheckFor(...inputs: string[]) {
  const known = new Set<string>();
  for (const input of inputs) {
    for (const text of inspectionTexts(input)) {
      if (!text) continue;
      for (const rest of labeledValues(text, text.replace(/ /gu, ""))) {
        const word = /^["'「『【]?([a-z\d_+./=-]+)/iu.exec(rest)?.[1];
        if (word && /[a-z\d]/iu.test(word)) known.add(word);
      }
    }
  }
  if (!known.size) return containsPrivateValue;
  const copied = new RegExp("(?<![A-Za-z0-9])(?:" + Array.from(known, regexLiteral).join("|") + ")(?![A-Za-z0-9])", "u");
  return (value: string) => inspect(value, (text, compact) => hasPrivateValue(text, compact) || copied.test(text));
}

const displayCharacters = new Intl.Segmenter("ja", { granularity: "grapheme" });

export function maskDisplayName(input: string, displayName: string) {
  const name = displayName.normalize("NFKC").replace(invisible, "").replace(/\s+/gu, "");
  if (Array.from(name).length < 2 || Array.from(displayCharacters.segment(displayName.trim())).length < 2) return input;
  const normalized = input.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  const literal = Array.from(name, regexLiteral).join("\\s*");
  const masked = normalized.replace(new RegExp(literal, "giu"), "[伏字]");
  if (masked === normalized) return input;
  if (encodedByte.test(input) || containsPrivateValue(input)) return;
  if (!/[\p{L}]/u.test(masked.replaceAll("[伏字]", ""))) return;
  return masked.replace(/(?:氏名|本名|お?名前|担当者?)\s*[:=はが]\s*\[伏字\]/gu, "[伏字]");
}
