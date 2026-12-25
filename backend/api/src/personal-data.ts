const names = [
  /(?:氏名|姓名|本名|フルネーム|お?名前|名義人?|担当者名|差出人|宛名|ふりがな|フリガナ)[:=はが「『]\S|担当者?[:=]|(?:^|[、,])(?:姓|名)[:=]/u,
  /(?:氏名|姓名|本名|フルネーム|お?名前|名義人|担当者名|差出人|宛名|ふりがな|フリガナ)[\p{Script=Han}\p{Script=Katakana}a-z]{2}/iu,
  /(?:^|[^a-z])(?:(?:full|first|last|given|family|real|display|user)[_-]?)?name["']?[:=]|mynameis/iu,
  /\p{Script=Han}{2,6}(?:さん|さま|(?<!仕)様(?!式|子)|くん|君|殿|氏(?!名))/u,
];
const englishName = /(?<!\p{Script=Latin})[A-Z]\p{Ll}{1,30}(?:[-'’][A-Z]?\p{Ll}{1,30})?[ +](?:[A-Z]\.? )?[A-Z]\p{Ll}{1,30}(?![a-z])|\b[A-Z]{4,30}[ +][A-Z]{4,30}\b/u;

const identifiers = [
  /[a-f\d]{8}-?[a-f\d]{4}-?[a-f\d]{4}-?[a-f\d]{4}-?[a-f\d]{12}/iu,
  /(?:内部|個人|ユーザー?|アカウント|会員|顧客|社員|学生|学籍|組織|タスク|行動|予定)(?:id|番号)|マイナンバー/iu,
  /(?:^|[^a-z])(?:uid|uuid|id)["']?[:=#]/iu,
];
const credentials = [
  /(?:apiキー|秘密鍵|秘密値|パスワード|パスコード|暗証番号|トークン|認証コード|認証情報|ペアリングコード)(?:[:=はが]|[a-z\d])/iu,
  /[?&#](?:key|auth|sig|code)=/iu,
  /eyJ[\w-]+\.[\w-]+\.[\w-]+|-----BEGIN[A-Z]*PRIVATEKEY-----/u,
];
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
  englishName,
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

const compactPatterns = [...names, ...identifiers, ...credentials, ...measurements, ...coordinates, ...labels];
const wordPatterns = [...spacedPatterns, ...labels];
const encodedByte = /%[\da-f]{2}/iu;
const invisible = /[\p{Cf}\p{Cc}\p{Default_Ignorable_Code_Point}]/gu;

function matchesPersonalData(text: string): boolean {
  const compact = text.replace(/ /gu, "");
  return /\S@\S/u.test(compact) || compactPatterns.some(pattern => pattern.test(compact))
    || wordPatterns.some(pattern => pattern.test(text))
    || containsPhoneOrCard(text) || containsAddress(text, compact);
}

function inspectionForms(value: string) {
  const normalized = value.normalize("NFKC").replace(/[‐‑‒–—―−]/gu, "-").replace(/\s+/gu, " ");
  const text = normalized.replace(invisible, "").trim();
  const spaced = normalized.replace(invisible, " ").replace(/ +/gu, " ").trim();
  return text === spaced ? [text] : [text, spaced];
}

export function containsPersonalData(value: string): boolean {
  return inspectionForms(value).some(text => {
    if (matchesPersonalData(text)) return true;
    if (!encodedByte.test(text)) return false;
    try {
      return inspectionForms(decodeURIComponent(text)).some(decoded => encodedByte.test(decoded) || matchesPersonalData(decoded));
    } catch {
      return true;
    }
  });
}

const masked = "[伏字]";
const addressParts = [
  /(?:自宅)?(?:住所|住まい|居住地|居所|住居|address)["']?\s*(?:[:=はが]|\s)\s*[^。\n、,;!?]+/giu,
  /\b\d+ (?:[\w.-]+ ){1,5}(?:street|st|avenue|ave|road|rd|lane|ln|boulevard|blvd|drive|dr)\b(?:,? *(?:apt|suite|unit|#) *[\w.-]+)?/giu,
  /(?:東京都|北海道|大阪府|京都府|\p{Script=Han}{2,3}県)[^、,。\n;!?]{0,30}?[市区町村][^、,。\n;!?]*/gu,
  /[\p{Script=Han}\p{Script=Katakana}]{1,24}[市区郡町村]\s*[\p{Script=Han}\p{Script=Katakana}\s]{0,24}(?:\d+\s*[-ー]\s*\d+|[一二三四五六七八九十〇\d]+(?:丁目|番地|番))[^、,。\n;!?]*/gu,
  /〒?\s*(?<!\d)\d{3}[\sー-]?\d{4}(?!\d)/gu,
  /[一二三四五六七八九十〇\d]+(?:丁目|番地|番[一二三四五六七八九十〇\d]+号|号室)[^、,。\n;!?]*/gu,
];

export function redactForEmbedding(input: string, displayName: string) {
  const normalized = input.normalize("NFKC").replace(/[‐‑‒–—―−]/gu, "-").replace(/\p{Default_Ignorable_Code_Point}/gu, "");
  if (encodedByte.test(normalized) || (/https?:/iu.test(normalized) && containsPersonalData(normalized))) return;
  const compact = normalized.replace(/\s+/gu, "");
  if ([...identifiers, ...credentials, ...measurements, ...coordinates, ...labels].some(pattern =>
    pattern.test(compact) || pattern.test(normalized))) return;

  const name = displayName.normalize("NFKC").replace(/[‐‑‒–—―−]/gu, "-").replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, "");
  let text = normalized
    .replace(/[\w.!#$%&'*+/=?^_{|}~-]+\s*@\s*[\w.-]+/gu, masked)
    .replace(/\+?\d+(?:[\s().・/ー-]+\d+)*/gu, run => containsPhoneOrCard(run) ? masked : run);
  for (const pattern of addressParts) text = text.replace(pattern, masked);
  text = text.replace(/\d+\s*[-ー]\s*\d+\s*[-ー]\s*\d+/gu, value =>
    /^\d{4}-(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])$/u.test(value) ? value : masked);
  if (name) {
    const literal = Array.from(name, letter => letter.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("\\s*");
    text = text.replace(new RegExp(literal, "giu"), masked)
      .replace(/(?:氏名|本名|お?名前|担当者?)\s*[:=はが]\s*\[伏字\]/gu, masked);
  }
  if (!text.includes(masked)) return input;
  const remaining = text.replaceAll(masked, "").replace(/連絡先|宛先|電話|番号|メール|カード/gu, "");
  if (/[\p{L}]/u.test(remaining)) return text;
}
