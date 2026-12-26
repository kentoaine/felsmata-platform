import { expect, it } from "vitest";
import { contextText } from "../../src/memory/context-items";
import { privatePlanningContext, suitableMemory } from "../../src/memory/life-context";
import { taskContent } from "../../src/mcp/mcp-content";
import { containsPersonalData, mentionsPersonalCondition } from "../../src/ai/personal-data";
import { canQuoteTask } from "../../src/planning/question-text";
import { canSendToSarashina } from "../../src/ai/sarashina";
import { documents, namedPerson, values } from "./personal-data-cases";

const titles = [
  "Google Docs でレポートを書く", "Apple Watch の充電を確認する", "Visual Studio Code の拡張を整理する",
  "Pull Request を確認してマージする", "Machine Learning の演習課題を解く", "Premiere Pro で動画の字幕を直す",
  "React Native の画面レイアウトを作る", "Linear Algebra のレポートをまとめる", "Claude Code の設定を見直す",
  "Final Report の構成を作る", "GitHub でレビューする",
  "生物多様性のレポートを書く", "前回同様の手順で実験をまとめる", "幾何学模様のイラストを作る", "古代神殿の建築様式を調べる",
  "OAuth token の仕組みを調べる", "API key の管理方法をまとめる", "user id の設計を見直す", "password のハッシュ化方式を調査する",
  "第1-2-3章を読んでまとめる", "問1-2-3を解いて提出する", "バージョン 1-2-3 のリリースノートを書く", "商品コード 1234567 の在庫を確認する",
  "不安定なテストを直す", "情熱がある企画をまとめる", "PCの調子が悪いので設定を見直す", "サーバのストレス試験を実施する", "売上が落ち込む要因を分析する",
  "卒論の第3章を書く", "ゼミの発表スライドを20枚作る", "確定申告の書類をそろえる", "引っ越しの見積もりを3社から取る", "研究室の進捗報告をまとめる",
  "PowerPoint で発表資料を作る", "Excel で集計する", "Slack で共有する", "YouTube Studio で動画を公開する", "Google Scholar で文献を探す",
  "Adobe Premiere で編集する", "Notion に議事録を書く", "TOEIC の単語を覚える", "Microsoft Teams の会議に出る", "After Effects でテロップを入れる",
  "GitHub Actions のワークフローを直す", "お客様向けの提案資料を作る", "源氏物語の課題を読む",
  "ゼミの発表スライドを木曜までに作る", "見出しを先に決めてから本文を書く", "平日の朝は集中しやすい",
  "token refresh の実装", "password reset の手順をまとめる", "Authorization header を付ける", "secret manager に移行する",
  "signature verification を実装する", "API key rotation の手順を書く", "MS Word でレポートを書く", "MS Teams の会議に出る", "DR site の切り替え訓練",
  "試薬の在庫を確かめる", "農薬の規格を調べる", "火薬の歴史を調べる", "薬品の一覧を作る", "薬学概論のレポートを書く",
  "薬理のノートを清書する", "病理学のノートをまとめる", "健康科学の課題を出す",
];

function permitted(text: string) {
  return [canSendToSarashina(text), contextText(text), taskContent(text)];
}

it.each(titles)("ふつうの題名を検索・確認候補・外部の一覧に残す %#", text => {
  expect(containsPersonalData(text)).toBe(false);
  expect(mentionsPersonalCondition(text)).toBe(false);
  expect(privatePlanningContext(text)).toBe(false);
  expect(suitableMemory(text)).toBe(true);
  expect(canQuoteTask(text)).toBe(true);
  expect(permitted(text)).toEqual([true, true, true]);
});

it.each(documents)("書類名や用意するものを検査で止めない %#", text => {
  expect(containsPersonalData(text)).toBe(false);
  expect(permitted(text)).toEqual([true, true, true]);
});

it.each([...values, namedPerson])("番号・認証の値・連絡先・実測値・敬称つきの人名を外に渡さない %#", text => {
  expect(containsPersonalData(text)).toBe(true);
  expect(permitted(text)).toEqual([false, false, false]);
});

const confidential = [
  "090_1234_5678", "090,1234,5678", "090、1234、5678", "090〜1234〜5678", "090:1234:5678", "090•1234•5678",
  "090の1234の5678", "+81_90_1234_5678", "4111_1111_1111_1111", "4111,1111,1111,1111", "4111:1111:1111:1111",
  "4111〜1111〜1111〜1111", "3782_822463_10005",
  "港区六本木ヒルズ1-2", "つくば市みどりの1-2", "渋谷区神南1の2の3", "渋谷区神南1_2_3", "150_0041 渋谷区代々木",
  "AKIA" + "X".repeat(16), "AIza" + "X-z_3".repeat(6) + "x9YY", "パスワードをAbc12345に変更する",
];

it.each(confidential)("区切りを変えた番号・住所・鍵の値を止める %#", text => {
  expect(containsPersonalData(text)).toBe(true);
  expect(permitted(text)).toEqual([false, false, false]);
});

it.each([
  "札幌市北区北7条西5の自宅では集中できない", "南1条西4のカフェで作業する", "北七条西五の部屋で書く",
  "京都市中京区寺町通御池上る", "中京区烏丸通二条下ル", "上京区今出川通寺町西入",
])("都道府県の無い条・通りの住所を止める %#", text => {
  expect(containsPersonalData(text)).toBe(true);
  expect(permitted(text)).toEqual([false, false, false]);
});

it.each([
  "民法第7条を読む", "第3条第2項の要約を書く", "四条通の写真を撮る", "坂を上る練習をする",
  "京都市の観光計画を作る", "札幌市の雪まつりの資料を作る", "北区の図書館で資料を読む", "交通費の精算を通す",
])("条文や通りの名前だけの文は住所としない %#", text => {
  expect(containsPersonalData(text)).toBe(false);
  expect(permitted(text)).toEqual([true, true, true]);
});

const conditions = [
  encodeURIComponent("体調不良で病院"), "f%65ver and h%65adache",
  "インフルエンザで3日間休む", "コロナ陽性になった", "花粉症とアレルギーがひどい", "喘息の発作が出た",
  "処方箋をもらいに内科へ行く", "下痢と嘔吐がある", "来月手術で入院する", "妊娠中でつわりがある",
  "かぜでねつがあってずつうがする", "bad cough and nausea today", "migraine and asthma flare",
  "scheduled surgery and prescription refill", "experiencing burnout and adhd focus issues",
  "heavy period and menstruation cramps", "体_調が悪く心_拍が高い", "h.e.a.r.t rate and f.e.v.e.r",
  "インフルエンザで休む", "内科を受診する", "不安で眠れない", "ストレスがたまっている", "気分が落ち込む",
  encodeURIComponent("頭が痛い"), "かぜ気味なので早く寝る", "薬をもらう", "病院に行く", "看病", "試薬を片づけてから薬をもらう",
];

it.each(conditions)("符号化や区切りを含む体調の話を検索・確認候補・外部の一覧に出さない %#", text => {
  expect(mentionsPersonalCondition(text)).toBe(true);
  expect(suitableMemory(text)).toBe(false);
  expect(permitted(text)).toEqual([false, false, false]);
});

it.each([
  "今日は調子が悪い", "熱がある", "PCの調子が悪く、私も熱がある", "情熱があるけれど今日は体調が悪い",
])("本人の体調があれば一般の話と混ざっても除く %#", text => {
  expect(mentionsPersonalCondition(text)).toBe(true);
  expect(suitableMemory(text)).toBe(false);
  expect(permitted(text)).toEqual([false, false, false]);
});

it.each(["2時間かかる見込み", "費用の見積もりに30分かかる", "作業時間の見積もり"])("作業時間の見積もりは記憶に含めない %#", text => {
  expect(privatePlanningContext(text)).toBe(true);
  expect(suitableMemory(text)).toBe(false);
  expect(canSendToSarashina(text)).toBe(false);
});

it.each([
  "朝から不安", "研究でストレスがたまる", "失敗して落ち込む", "内科", "外科", "眼科", "皮膚科", "耳鼻咽喉科", "産婦人科", "小児科",
  "アレルギー", "処方", "下痢", "嘔吐", "手術", "入院", "妊娠", "つわり", "cough", "nausea", "migraine", "asthma", "surgery", "prescription",
  encodeURIComponent("発熱"), encodeURIComponent("咳が出る"), "測定した心拍", "h.e.a.r.t rate",
])("病名や受診・症状を単独でも検出する %#", text => {
  expect(suitableMemory(text)).toBe(false);
  expect(permitted(text)).toEqual([false, false, false]);
});

it.each([
  "日本語の仕様を調べる", "会場の異様な静けさ", "面の一様性", "街の有様", "古代宮殿", "神社本殿", "神社拝殿", "古い御殿", "文学殿堂",
  "Google Docs", "PROJECT PLAN", "学籍番号の確認", "認証情報を用意する", "パスワード の管理方法", "API key を用意する",
  "問1-2-3", "１２３４５６７", "サーバーの調子を調べる", "研究費の見積もりを取る", "a period of time",
  "起動手順と設定項目（トークンは環境変数で渡す）を README に書く",
  "password letmein", "password abcdefghijklmno", "Dr. site", "dr. Example", "MS. Example",
])("敬称・住所・値・体調に似た一般語を残す %#", text => {
  expect(containsPersonalData(text)).toBe(false);
  expect(permitted(text)).toEqual([true, true, true]);
});

it.each([
  "架空さん", "架空様", "架空君", "架空殿", "架空氏", "氏名：架空", "name=Ficta", "Mr. Ficta", "Ms Ficta", "Dr. Ficta",
  "Prof. Ficta", "Fictaさん", "Ficta 様", "Ficta氏", "Ficta先生", "token: abc123", "api_key=fixture", "user id: a123", "password = abc",
  "自宅 1-2-3", "住所 1234567", "〒1234567", "1234567 架空県", "架空市1234567", "1-2-3 架空町", "架空市ニュータウン1-2",
  "090~1234~5678", "4111、1111、1111、1111", "4111~1111~1111~1111", "4111•1111•1111•1111",
  "AIza" + "x".repeat(35), "ASIA" + "Y".repeat(16), "whsec_" + "x".repeat(32), "pk_live_" + "y".repeat(24), "sbp_" + "z".repeat(32),
  "トークンはabc123", "token は abc123", "user id は abc123", "パスワードを確認し、認証コードは123456",
  "password hunter2", "token: abc123xyz", "api_key=sk-abc123", "token#fixture", "password abcdefghijklmnop",
  "user id fixture_value", "token abc+def", "secret abc/def", "api key abc=", "Dr. Stone", "Mr. Children", "Mrs. Ficta", "Miss Ficta",
  "access-token fixture", "user_id column を追加する", "api_key fixture",
  "refresh_token fixture", "client_secret fixture", "id-token fixture", "ＯＡＵＴＨ＿ＴＯＫＥＮ　ｆｉｘｔｕｒｅ",
])("敬称・氏名欄・値・住所の手掛かりがあれば止める %#", text => {
  expect(containsPersonalData(text)).toBe(true);
  expect(permitted(text)).toEqual([false, false, false]);
});
