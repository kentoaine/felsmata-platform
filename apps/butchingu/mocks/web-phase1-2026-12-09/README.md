# ブッチング WEB フェーズ1 モック（2026-12-09）

クリックしてたどれる静的な HTML のモック。設計は [../../../../docs/rebuild/butchingu/02_mock-spec.md](../../../../docs/rebuild/butchingu/02_mock-spec.md)、要件は [../../../../docs/rebuild/butchingu/01_requirements.md](../../../../docs/rebuild/butchingu/01_requirements.md)。

## 何を確かめるためのモックか

- フェーズ1の画面の流れ（ログイン、グループ作成、招待と参加、コンディション共有、Slack の通知設定、辞退・日程調整の文面、タスク）が、クリックだけでつながるか。
- 画面の文言が、表現の境界（`docs/legal/expression-guardrails.md`）と要件 §3.2.3 の文言ルールに収まっているか。
- 未決事項の「案」を、同じ画面の上で切り替えて見比べること。どの案も決まったものとしては描いていない。

## これはモック

- 表示はすべて架空のデータ。人の名前は「メンバーA〜D」、メールとドメインは `example.invalid`。
- 保存も送信もしない。ページを読み直すと初期の状態に戻る。
- Slack・Sarashina・Supabase には一切つないでいない。外部の CDN・フォント・画像も読まない。通信はしない。
- どのページも上端に「モック」の帯を出している。

## 開き方

```sh
open apps/butchingu/mocks/web-phase1-2026-12-09/index.html
```

または

```sh
npx serve apps/butchingu/mocks/web-phase1-2026-12-09
```

デスクトップのブラウザで幅 1280〜1440px を前提にしている。幅 1100px 以下では1カラムに組み替わる。

## 画面の流れ

| 流れ | ページ |
|---|---|
| 作る側 | `login.html` → `groups-new.html` → `invite.html` → `dashboard.html` |
| 招かれた側 | `join.html` → `dashboard.html` |
| コンディション | `dashboard.html` → `member.html` → `dashboard.html`、`dashboard.html` → `sharing.html` |
| Slack | `slack.html` → `slack-preview.html` → `slack.html` |
| 辞退 | `dashboard.html` → `decline.html`。初期（`ai-off`）は 内容を選ぶ → 確かめて直す（ひな形）→ コピー。`ai-on` では 同意 → 内容を選ぶ → 作成中 → 確かめて直す → コピー |
| タスク | `tasks.html` → `task-new.html` → `tasks.html` |

左のサイドバーから、どのページにも行ける。目次は `index.html`。

## 未決事項の「案」の切り替え

ページの題の右にある「表示の案」で切り替える。番号は要件 §12 の Q 番号。

| ページ | 切り替え | 要件 |
|---|---|---|
| `dashboard.html` | 段階だけ ／ 軸の段階も（点数の案は描かない） | Q1 |
| `join.html`、`sharing.html` | 段階だけ ／ 軸の段階も選べる | Q1 |
| `invite.html` | 承認なし ／ 承認あり | Q6 |
| `slack.html` | 未接続 ／ 接続済み（状態の見本）。毎回の本人確認にするか、閾値をグループで決めるかは注記だけ | Q2・Q9 |
| `slack-preview.html` | 案1 段階だけ ／ 案2 軸つき ／ 案3 さらに抑える | Q3 |
| `decline.html` | `ai-off`「準備中（初期）」／ `ai-on`「AI の下書きあり」。Sarashina の生成は機能フラグ（初期値 OFF）の裏にあり、本番で有効にする前に利用者が提供元へ第16条の事前同意を確認するため、初期の表示は `ai-off`（AI の同意と Sarashina の名前を出さず、ひな形だけ）。この切り替えは未決ではなく、フラグの OFF／ON の見比べ | Q4（決定済み 2026-12-09） |
| `decline.html`（`ai-on` のとき） | 理由に『余裕が少ない』を足すか。生成が「うまくいった場合 ／ 返らなかった場合」の見本 | Q7 |
| `tasks.html`、`task-new.html` | 担当の段階を並べるか（AC-3-07）。個人タスクを他のメンバーに見せるか、種類の決め方は注記 | Q8 |
| `member.html` | メンバーB（軸の段階も）／C（総合だけ）／C（記録を待っています）／D（非公開）の見本 | Q1・Q15（今日だけ） |

## 色と形の出どころ

- 色・角丸・無効の濃さは iPhone アプリの `apps/felsmata/ios/Shared/Theme.swift` の値。16進の色は `mock.css` の `:root` にだけ書き、ほかは変数で参照している。
- 段階の言葉と色は `ConditionView.swift`（総合）と `ConditionAxis.swift`・`AxisWordChip`（軸）、状態のチップは `TaskStateChips.swift` と同じ。
- ハーネス（`~/felsmata-design-harness`）の `tokens.json` のダークは紺が基調だが、このモックはいまの iPhone アプリの値（黒に近い灰）に合わせている。

## ファイル

| ファイル | 中身 |
|---|---|
| `index.html` ほか 12 ページ | 画面 |
| `mock.css` | 色の変数と部品 |
| `mock.js` | タブと案の切り替え、モーダル、コピー、チェックでボタンを有効にする、辞退文の段階の切り替え（機能フラグの `ai-off`／`ai-on` も `data-variant-ai` で持つ）、タスクの絞り込み |
