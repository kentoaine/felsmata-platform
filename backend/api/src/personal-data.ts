const names = [
  /(?:氏名|姓名|本名|フルネーム|お?名前|名義人?|担当者名|差出人|宛名|ふりがな|フリガナ)[:=はが「『]\S|担当者?[:=]|(?:^|[、,])(?:姓|名)[:=]/u,
  /(?:氏名|姓名|本名|フルネーム|お?名前|名義人|担当者名|差出人|宛名|ふりがな|フリガナ)[\p{Script=Han}\p{Script=Katakana}a-z]{2}/iu,
  /(?:^|[^a-z])(?:(?:full|first|last|given|family|real|display|user)[_-]?)?name["']?[:=]|mynameis/iu,
  /\p{Script=Han}{2,6}(?:さん|さま|(?<!仕)様(?!式|子)|くん|君|殿|氏(?!名))/u,
];
const englishName = /(?<!\p{Script=Latin})[A-Z]\p{Ll}{1,30}(?:[-'’][A-Z]?\p{Ll}{1,30})?[ +](?:[A-Z]\.? )?[A-Z]\p{Ll}{1,30}(?![a-z])|\b[A-Z]{4,30}[ +][A-Z]{4,30}\b/u;

const identifierName = /(?:内部|個人|ユーザー?|アカウント|会員|顧客|社員|学生|学籍|組織|タスク|行動|予定)(?:id|番号)|マイナンバー/iu;
const credentialName = /(?:apiキー|秘密鍵|秘密値|パスワード|パスコード|暗証番号|トークン|認証コード|認証情報|ペアリングコード)/iu;
const assignedCredential = new RegExp(credentialName.source + /[:=はがa-z\d]/u.source, "iu");
const planLabel = new RegExp("(?:" + identifierName.source + "|" + credentialName.source + ")(?:カード)?(?:の?番号|の値)?", "giu");
const planUse = /^[はが][\p{Script=Han}ぁ-んァ-ヶー]*(?:用意|準備|入手|取得|発行|登録|設定|確認|記載|記入|入力|必要|分かる|わかる|ある|ない)(?![a-z\d:=])/iu;

function hasPlanValue(compact: string) {
  for (const match of compact.matchAll(planLabel)) {
    const rest = compact.slice(match.index + match[0].length);
    if (/^(?:[:=#「『"'【]|[-+_]?[a-z\d]|\((?:例[:=]?)?[a-z]*\d)/iu.test(rest)) return true;
    if (/^[はが]/u.test(rest) && !planUse.test(rest)) return true;
  }
  return false;
}

const identifiers = [
  /[a-f\d]{8}-?[a-f\d]{4}-?[a-f\d]{4}-?[a-f\d]{4}-?[a-f\d]{12}/iu,
  /(?:^|[^a-z])(?:uid|uuid|id)["']?[:=#]/iu,
];
const credentials = [
  /[?&#](?:key|auth|sig|code)=/iu,
  /eyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN[A-Z]*PRIVATEKEY-----/u,
];
const personalCondition = [
  /体調|病|薬|サプリ|診断|治療|症状|通院|受診|健診|検診|診察|健康|血圧|血糖|血中|心拍|脈拍|体温|体重|酸素飽和|疲労|疲れ|発熱|頭痛|月経|生理(?!学)/u,
  // 就寝・起床の時刻は暮らしの予定として扱い、眠れた長さや質は扱わない。
  /睡眠(?!時間(?:は|:)?\d{1,2}(?::\d|時(?!間)))|寝不足|寝てない|不眠|眠[いくれ]/u,
  /風邪|不調|具合が?悪|熱が?(?:出|あ)|だる[いく]|しんど|つら[いく]|めまい|吐き気|動悸|息切れ|(?:頭|腹|腰|喉|おなか)が?痛|腹痛/u,
  /気分(?!転換)|落ち込|憂[う鬱]|うつ(?:病|っぽ|状態|気味)|鬱|不安|イライラ|いらいら|ストレス|メンタル|心療|精神科/u,
  /コンディション|調子|余裕(?:の目安|[はが]?(?:低|少|高))|回復度|体力/u,
  /hrv|bpm|spo2|mmhg|medicat|illness|headache|fatigue|unwell|fever|exhausted|depress|anxiety|insomnia|diagnos|bloodpressure|bloodsugar|heartrate|sleepdebt/u,
  /緯度|経度|latitude|longitude/u,
];

export function mentionsPersonalCondition(compact: string) {
  return personalCondition.some(pattern => pattern.test(compact));
}

const measurements = [
  /(?:心拍数?|脈拍|血圧|血糖値?|体温|体重|体脂肪率?|身長|歩数|呼吸数|血中酸素(?:濃度)?|酸素飽和度|睡眠スコア|回復度)(?:の?(?:測定値|実測値|値))?[:=はが(]?[-+]?\d/u,
  /(?:\bhr|hrv|spo2|bmi|heart[_-]?rate|blood[_-]?(?:pressure|sugar)|sleep[_-]?score|pulse|weight)["']?[:=はが(]?[-+]?\d/iu,
  /睡眠(?:時間)?[:=はが]?\d+(?:\.\d+)?(?:時間|分|h)|\d(?:時間|分)睡眠|\d{3}(?:歩|steps)/iu,
  /\d(?:bpm|拍\/分|mmhg|mg\/dl|mmol\/l)|\d{2}(?:\.\d+)?°[cf]/iu,
  /(?<![\d/])\d{3}\/\d{2}(?![\d/])/u,
];
const labels = [
  /(?:user|account|task|action|node|event|group|team|org|tenant|profile|member|client|session|internal|device|request|thread|message)[ _-]?id["']?[ :=#/]/iu,
  /(?:api|private|access|service[ _-]?role|hmac|secret|token)[ _-]?key["']?[ :=]/iu,
  /(?:token|secret|password|passwd|authorization|signature|passcode|otp)["']?[ :=]/iu,
  /(?:^|[^a-z\d])(?:(?:bearer|basic)[ :=]+|fm[arc]_|sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|sb_secret_)[a-z\d_+./=-]+/iu,
];
const spacedPatterns = [
  /\bhr["']? *(?:[:=はが(] *)?[-+]?\d/iu,
  /(?<!\p{Script=Han})\p{Script=Han}{1,3} \p{Script=Han}{1,3} ?(?:さん|様|宛|[にへ](?:送|渡|連絡|提出|返信|報告)|と(?:会う|打合|相談|面談))/u,
  /(?:住所|自宅|住まい|パスワード|暗証番号|認証コード|トークン|秘密鍵) \S/u,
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
  const separated = text.replace(/[\s().・/ー-]+/gu, " ");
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
  if (/〒|(?<!\d)\d{3}[\s-]?\d{4}(?!\d)/u.test(address)) return true;
  if (/丁目|番地|号室|(?:東京都|北海道|大阪府|京都府|\p{Script=Han}{2,3}県).+?[市区町村]/u.test(compact)) return true;
  if (/[一二三四五六七八九十〇\d]+番[一二三四五六七八九十〇\d]+号|[市区郡町村]\p{Script=Han}*\d+[-ー]\d+/u.test(compact)) return true;
  if (/\b\d+ (?:[\w.-]+ ){1,5}(?:street|st|avenue|ave|road|rd|lane|ln|boulevard|blvd|drive|dr)\b/iu.test(text)) return true;
  const withoutDates = address.replace(/(?<![\d-])\d{4}-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])(?![\d-])/gu, "");
  return /\d+-\d+-\d+/u.test(withoutDates);
}

const compactPatterns = [...identifiers, ...credentials, ...measurements, ...coordinates, ...labels];
const wordPatterns = [...spacedPatterns, ...labels];
const encodedByte = /%[\da-f]{2}/iu;
const invisible = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}]/gu;

type Inspection = "strict" | "plan" | "withoutNames";

function matchesPersonalData(text: string, inspection: Inspection): boolean {
  const compact = text.replace(/ /gu, "");
  return (inspection !== "withoutNames" && (names.some(pattern => pattern.test(compact)) || englishName.test(text)))
    || (inspection === "plan" ? hasPlanValue(compact) : identifierName.test(compact) || assignedCredential.test(compact))
    || /\S@\S/u.test(compact) || compactPatterns.some(pattern => pattern.test(compact))
    || wordPatterns.some(pattern => pattern.test(text))
    || containsPhoneOrCard(text) || containsAddress(text, compact);
}

function inspectionForms(value: string) {
  const normalized = value.normalize("NFKC").replace(/[‐‑‒–—―−]/gu, "-").replace(/\s+/gu, " ");
  const text = normalized.replace(invisible, "").trim();
  const spaced = normalized.replace(invisible, " ").replace(/ +/gu, " ").trim();
  return text === spaced ? [text] : [text, spaced];
}

function inspect(value: string, inspection: "strict" | "plan"): boolean {
  return inspectionForms(value).some(text => {
    if (matchesPersonalData(text, inspection)) return true;
    if (!encodedByte.test(text)) return false;
    try {
      return inspectionForms(decodeURIComponent(text)).some(decoded => encodedByte.test(decoded) || matchesPersonalData(decoded, inspection));
    } catch {
      return true;
    }
  });
}

export function containsPersonalData(value: string): boolean {
  return inspect(value, "strict");
}

export function containsPlanPersonalData(value: string): boolean {
  return inspect(value, "plan");
}

export function maskDisplayName(input: string, displayName: string) {
  const name = displayName.normalize("NFKC").replace(invisible, "").replace(/\s+/gu, "");
  if (!name) return input;
  const normalized = input.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  const literal = Array.from(name, letter => letter.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("\\s*");
  const masked = normalized.replace(new RegExp(literal, "giu"), "[伏字]");
  if (masked === normalized) return input;
  if (encodedByte.test(input) || inspectionForms(input).some(text => matchesPersonalData(text, "withoutNames"))) return;
  if (!/[\p{L}]/u.test(masked.replaceAll("[伏字]", ""))) return;
  return masked.replace(/(?:氏名|本名|お?名前|担当者?)\s*[:=はが]\s*\[伏字\]/gu, "[伏字]");
}
