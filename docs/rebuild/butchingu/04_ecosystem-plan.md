# ブッチング × FELSMATA エコシステム実装計画（コンディション編・タスク編）

作成: 2026-12-10。対象: `kentoaine/felsmata-platform`、origin/main `3f0f57e`。
依頼: 利用者 2026-12-10 08:05（コンディション）、08:12（タスク）。実装は Claude Opus が、この計画の PR 単位で行う。要件 §13 の「実装の担当はすべて Astra」より 08:05 の発言が新しいので、こちらを正とする。

> ラベル: 〔決定〕利用者が明言 ／ 〔観測〕コードで確かめた事実 ／ 〔案〕この計画の提案 ／ 〔未決〕利用者の判断が要る
> この計画はファイルを読んだだけで作った。テスト・ビルド・本番の確認はしていない。

この計画が前提にする決定〔決定 2026-12-10〕:

- Q1: 共有範囲は本人が「非公開／総合の段階／軸の段階も」から選ぶ。点数は出さない。
- Q3: Slack は段階だけ。軸つきは本人が選んだときだけ。回復の軸は出さない。
- Q5: 全員が iPhone 利用者。閲覧のみは置かない。
- Q2: Slack 通知は事前の同意つきで自動。
- Q19: Jev の判定をフェーズ1に入れる。本人が自分で書いた辞退文は送れる。止まるのは AI の下書きだけ〔決定 2026-12-10 08:37。このブランチの `01_requirements.md` はこの決定より古く、Q19 を未決のまま書いている〕。
- Q18: 判定が「だめ」のときは、ひな形も出さず空欄。

この計画の未決（§12）に対する決定〔決定 2026-12-10 10:40、利用者、質問カード〕:

- U1 ア: いまの表を関数で出す。法務の確認が済むまで本番では有効にしない。
- U3: 文言は確定してから出す（ア）。取り下げた版で始まった共有は止める（もう一度同意してもらう）。どの版を承認するかは未定のまま。
- U6 ア、U7 ア、U10 ア。
- U9: `display_name` を、範囲の設定とは別に、参加の時点で見えるものとして同意の文言に書く。
- T-A イ（橋渡しの表）、T-B（作った側だけで編集。反対側は完了だけ）、T-C（本人が1件ずつ選んで、題名つきで出す）、T-D（担当本人が選んだものだけ、Inbox 経由で入れる）。
- U2、U4、U5 はこの答えに含まれない。未決のまま。

---

# コンディション編

## 1. いまコンディションがどこにあるか

### 端末（iPhone）にあるもの 〔観測〕

| もの | 場所 |
|---|---|
| 睡眠・HRV・安静時心拍などの実測値、日ごとの点数 | 端末内 DB の `DailyMetrics`（`apps/felsmata/ios/FELSMATA/Data/LocalDatabase.swift` L5-36）。保存は `Store.swift` L177 |
| 推定の計算 | `Health/ConditionEstimator.swift` L47-61。総合の段階は本人の過去 28 日の点数と比べる（L44-45、L138-148）。睡眠は直近 7 夜（L39-41）、回復は過去 28 日（L42-43）が基準 |
| 軸の段階と言葉 | `Health/ConditionAxis.swift` L4-6、L47-60、L72-75。比べた根拠の文は端末の中だけ（L25-26） |

### Supabase にあるもの 〔観測〕

| もの | 場所 |
|---|---|
| 送信 | `Store.swift` L182-183 → `Health/ConditionUpload.swift` L7-19（判定）、L22-25（`PUT /v1/condition/:day`）。本文は `Data/APIModels.swift` L220-240 の `ConditionInput` |
| 受け口 | `backend/api/src/routes/profile.ts` L28-40（入力の型。点数と段階だけ）、L84-98（upsert） |
| 表 | `public.fm_condition_daily`（`backend/supabase/migrations/20261207000100_fm_core.sql` L68-78、`20261209000200_fm_condition_axes.sql` L4-12）。列は `score`、`level`、`sleep/recovery/schedule` の `_score` と `_band`、`updated_at`。実測値の列はない |
| RLS | 本人の行だけ（`fm_core.sql` L146-164 の `_own`） |
| いまの読み手 | 本人の `GET /v1/condition`（`profile.ts` L80-83）、本人の計画（`routes/plan.ts` L38）、MCP（総合の段階だけ。`20261209000400_fm_mcp_oauth.sql` L375-384） |

### ブッチング側 〔観測〕

- グループの表と `fm_group_role` はある（`20261210000100_fm_group_core.sql` L1-32、`20261210000400_fm_group_invite_hardening.sql` L10-15 で匿名利用者を除く形に置き換え）。
- 共有範囲の表、他人の段階を読む関数、API、画面はどれも無い。
  - `backend/api/src/routes/groups.ts` L18 に `TODO(Q1)`。
  - `apps/butchingu/web/src/TeamShell.tsx` L8 の「状態」は L187-190 で「準備中」を出すだけ。
- メンバーの表示名も出ていない。`fm_profiles` は本人だけの RLS で、WEB は `メンバー <ID の先頭8字>` を仮に出している（`apps/butchingu/web/src/tasks.ts` L57-58）。

## 2. 取得の仕組みの全体像

```
iPhone（FELSMATA）                backend                                   WEB（ブッチング）
HealthKit・Oura・カレンダー
  └ ConditionEstimator（端末内）
      └ PUT /v1/condition/:day ──▶ fm_condition_daily（RLS: 本人だけ。変えない）
                                       │
        本人が範囲を選ぶ ─────────▶ fm_group_share_preferences（新設。本人だけ。既定は非公開）
                                       │
                                   fm_group_condition_shares(group)（新設。security definer）
                                     ・呼んだ人とグループが active か確かめる
                                     ・範囲に応じて level／sleep_band／schedule_band だけ返す
                                     ・score の列は読まない
                                       │
                                   GET /v1/groups/:groupId/conditions ───▶ 「状態」の画面
```

〔案〕筋は依頼のとおりでよい。ブッチングは iPhone から直接は取らない。FELSMATA が既に上げている `fm_condition_daily` を、backend の関数1本で、共有範囲で絞って読む。

| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| **A 既存の表を関数で絞って読む（推す）** | 上の図 | iOS の送信を変えない。写しを持たないので、取り消しが次の読み込みから効く。`fm_mcp_condition` と同じ流儀 | 権限の高い関数が `fm_condition_daily` を読む。関数の中身の検査が要る |
| B 共有用の写しの表 | 更新時に段階だけ別の表へ写す | 点数が物理的に別の表に入らない | 写しと取り消しの同期が要る。消し忘れが漏れになる |
| C iPhone がグループごとに共有用の値を別に送る | iOS が範囲を知り、範囲ぶんだけ送る | サーバーに出す範囲を端末が握る | 送信が二重になる。範囲の変更が次にアプリを開くまで効かない |
| D WEB が iPhone から直接取る | — | — | 端末は常時つながらない。「アプリどうしは直接つながない」（`AGENTS.md` L24）に反する。採れない |

A を推す理由: 新しく送るデータが無く、消すべき写しも生まれない。Q1 の決定（点数は出さない）とも合う。

## 3. iOS から backend へ何をいつ送るか

### 足りている点 〔観測〕

- 段階（`level`）と軸の段階（`*_band`）は、既に毎回送っている（`APIModels.swift` L220-240）。
- 共有のために新しく送る項目は無い。**`PUT /v1/condition/:day` と `ConditionInput` は変えない。**

### 送る条件 〔観測〕

- 当日ぶんだけ。計画日は 4 時区切りで Asia/Tokyo（`Data/APIClient.swift` L137-149）。4 時より前は当日ぶんを送らない（`ConditionUpload.swift` L11-15）。
- 前回送った内容と同じなら送らない（`ConditionUpload.swift` L17-18）。前回の記録はメモリだけなので、アプリを起動し直すと1回送り直す（`Store.swift` L61）。upsert なので害はない。
- 点数が出ない日は送らない（`ConditionUpload.swift` L9）。

### 足りない点（鮮度。要件 §3.1.5）〔観測〕

- 送るのは `refreshDay` が走ったときだけ。きっかけは3つ（`App/FELSMATAApp.swift` L19-24、L134-152、L173-194）。
  - 起動（`load`）
  - 前面に戻ったとき（前回から 5 分超か日付が変わったとき）
  - 日付の変更の通知（アプリが動いている間だけ）
- 背景で送る仕組みは無い。
  - `Health/HealthReader.swift` に `HKObserverQuery`・`enableBackgroundDelivery` は無い。
  - `BGTaskScheduler` の利用も無い。
  - `App/Info.plist` L49-54 の背景モードは `audio`・`voip`・`remote-notification` だけ。
- 影響: アプリを開かない日は今日の行ができない。WEB は「更新待ち」、Slack の通知と Jev の判定は「今日の記録なし」になる。朝に開いたあと開かなければ、朝の段階のまま（予定の軸は朝の予定で止まる）。
- 今日だけ出し、開かない日は「更新待ち」にする〔決定 2026-12-10 10:40、利用者、質問カード。U7 ア〕。背景で送るか（ウ）は利用の様子を見て決める。決まるまで iOS の送信は触らない。WEB は前の日の段階を今日として出さない（AC-1-09）。

### 実装で確かめること

- サーバー側の「今日」（`backend/rhythm` の `planDateFor`。`backend/api/src/mcp-tools.ts` L92 で使用）が、iOS の 4 時区切りと同じ日を返すか。この計画では中身を読んでいない。C1 のテストで固定する。

## 4. 同意と共有範囲の保存

### 表 〔案〕`public.fm_group_share_preferences`

| 列 | 型・制約 | 補足 |
|---|---|---|
| `group_id` | uuid、`fm_group_groups` 参照、on delete cascade | |
| `user_id` | uuid、`auth.users` 参照、on delete cascade | 主キーは（group_id, user_id）。グループごとに1行（AC-1-08） |
| `scope` | text、`hidden`／`overall`／`axes`、既定 `hidden` | Q1 の3つ |
| `policy_version` | text、null 可 | 同意したときの文言の版。`hidden` 以外では、下の「承認済みの版」の表にある版だけ。文言は確定してから出す〔決定 2026-12-10 10:40、利用者、質問カード〕。文言の中身は〔未決 U3 の残り〕 |
| `confirmed_at` | timestamptz、null 可 | `hidden` 以外を選んだ時刻 |
| `updated_at` | timestamptz、既定 now() | |

- **行が無い＝非公開。** 参加しただけでは行を作らない（AC-1-07）。既定値を非公開にすることは要件のおすすめどおりだが、利用者の明示は無い〔未決 U4〕。最も狭い側なので、この前提で進める。
- RLS: 本人の行だけ SELECT。INSERT・UPDATE・DELETE の権限は `authenticated` に与えず、書き込みは下の関数だけ（`fm_group_memberships` と同じ形。`fm_group_core.sql` L116-118）。
- 点数・段階の値はこの表に入れない。

### 版の表で、共有を始めてよいかを決める 〔案〕`fm_private.share_policy_versions`

| 列 | 型・制約 | 補足 |
|---|---|---|
| `version` | text、主キー | 承認済みの同意文の版 |
| `approved_at` | timestamptz、not null | 承認した時刻 |

- **最初は空。** `authenticated` からは読めず書けない（`fm_private` に置く）。
- `fm_group_set_share` は、`hidden` 以外を選ぶとき、`p_policy_version` がこの表にある版のときだけ通す。無い版なら専用の SQLSTATE を raise し、API はそれを 409 に写す（§6）。
- `hidden` への変更と `fm_group_hide_all_shares()` は、版にかかわらずいつでも通す。
- 同意文の中身と、どの版を承認済みにするかは利用者が決める〔未決 U3 の残り〕。決まるまで、この表に行を入れない。**行が無い間は、DB の上で誰も共有を始められない。** WEB の C6 を通らずに `fm_group_set_share` を PostgREST から直接呼んでも同じ。
- 行を入れるのは、利用者が版を承認したときの移行（または運用の手順）だけ。どちらで入れるかは U3 の残りと一緒に決める。

#### 版の取り下げ

- **この表から版の行を消すことを、取り下げとする。** 取り下げの列は足さない。
- 取り下げた版で始まった共有は止める。本人にもう一度同意してもらう〔決定 2026-12-10 10:40、利用者、質問カード〕。
- 〔観測〕main の共有の移行（元の番号 000500、いまは `20261210001200_fm_group_condition_shares.sql`）は、版の行を消しても、その版で始めた共有を残す。版を調べるときに版の行のロックも取らない。この移行は本番に未適用だが main にあるので中身は書き換えず、新しい移行 `20261210001300_fm_group_share_withdrawn_consent.sql` で直す（§11 の C10）。
- 〔記録 2026-12-10〕本番は 000700・000800 を先に適用済みで、000500・000600 は未適用だった。番号の順と適用の順をそろえるため、2つを 001200・001300 に付け替えた（中身は変えていない）。

実装の予定〔案〕:

- 読み出し（`fm_group_condition_shares`）は、範囲の行の `policy_version` がこの表に無い人を `hidden` として返す。ほかの人には今日の記録の有無も見せない。
- 本人には「もう一度同意が要る」と分かるようにする（自分の範囲の API の応答に `consent_current` を足す。共有中なのに版が取り下げられていれば false）。範囲の行は消さず、本人がもう一度同意したときに承認済みの版で上書きする。
- 共有を始めるとき（`fm_group_set_share` で `hidden` 以外を選ぶとき）、版の行を `for share` でロックしてから範囲を書く。取り下げ（行の削除）はそのロックが外れるのを待つので、取り下げと同時に始まった共有も、取り下げのあとの読み出しでは `hidden` になる。
- 同じ版名をあとで承認し直すと、取り下げ前の共有が戻ってしまう。防ぎ方は、同意が有効なのを、範囲の行の `confirmed_at` がその版の `approved_at` 以降のときだけにする（C10、移行 001300。元の 000600）。テストで固定する。

### どの画面で選ぶか

| 場所 | 役割 | 状態 |
|---|---|---|
| WEB 設定 ›「共有」（`#share`。`TeamShell.tsx` L96-97 に入口だけある） | 範囲を選ぶ・変える・すべて非公開にする | 〔決定 2026-12-09 23:18、要件 §3.4〕。同意の文言は確定してから出す〔決定 2026-12-10 10:40〕。中身は〔未決 U3 の残り〕 |
| WEB 参加の画面 | 参加時に範囲を選ぶ | 招待の発行経路が未実装（`groups.ts` L65 の `TODO(Q17)`）。この計画の範囲外 |
| iPhone 設定 | どのグループにどの範囲で出ているかを見る・すべて非公開にする（要件 §7 の M3） | 見る＋すべて非公開だけ。iPhone では範囲を選ばない〔決定 2026-12-10 10:40、利用者、質問カード。U10 ア〕 |
| iPhone 設定の説明文 | 「サーバーには目安の点数だけを送ります」（`Settings/HealthSettings.swift` L20）、「このiPhoneの中にだけあります」（`Settings/SettingsView.swift` L70）を、共有できるようになった事実に合わせる（M1） | 必須。文言は確定してから出す〔決定 2026-12-10 10:40〕。中身は〔未決 U3 の残り〕 |

## 5. RLS／関数

### 読み取り口の作り方の比較

| 案 | 内容 | 判断 |
|---|---|---|
| **security definer の関数（推す）** | 引数はグループだけ。戻りの列を明示する | 推す |
| ビュー | 所有者権限のビューで `fm_condition_daily` を絞る | `security_invoker` にすると本人の RLS で他人の行が読めない。所有者権限だと PostgREST から任意の絞り込みで読め、日付を縛るのも「非公開／更新待ち」の行を返すのも難しい。採らない |
| 写しの表 | §2 の B | 採らない |

### 読み取り関数 〔案〕`public.fm_group_condition_shares(p_group_id uuid)`

- `security definer`、`stable`、`set search_path = ''`。実行権限は `authenticated` だけ（`public`・`anon` から外す）。
- 戻りの列は `user_id, state, level, sleep_band, schedule_band, updated_at` の6つ。

規則:

1. 呼んだ人が、そのグループの active メンバーで、グループが `active` であること。`fm_group_role(p_group_id, true)` が null なら `insufficient_privilege`。
2. 返すのは、そのグループの active メンバー全員（自分も含む）。pending・left・removed は返さない。
3. 日付は関数の中で「今日（4 時区切り、Asia/Tokyo）」に固定する。**日付を引数に取らない。** 過去の日を引き出せないようにするため（保存期間は〔未決 U2〕）。
4. `state` の決め方:
   - 範囲が `hidden`（行なしを含む）→ `hidden`。ほかの列はすべて null。今日の記録の有無も分からない。
   - 範囲が `overall`／`axes` で今日の行なし → `waiting`。
   - それ以外 → `shared`。
5. `level` は `overall`・`axes` のとき。`sleep_band`・`schedule_band` は `axes` のときだけ。
6. **`score`・`*_score` を SELECT しない。`select *` と `d.*` を使わない。** 列で漏れない作りにする。
7. `recovery_band` は返さない。WEB に回復の軸を出すかは〔未決 U5〕（Q3 の決定は Slack の話）。出すと決まったら、列を足す移行を別 PR で書く。

- 自分の行も、ほかの人から見える形で返す。設定画面の「見え方の見本」に使える。自分の詳細は既存の `GET /v1/condition`。
- 既存の表のポリシーは変えない（`fm_condition_daily` は本人だけのまま）。

### 書き込み関数 〔案〕

- `public.fm_group_set_share(p_group_id uuid, p_scope text, p_policy_version text)`
  - 本人の行だけを upsert する。
  - `hidden` 以外は、active メンバーで、グループが `active` で、`p_policy_version` が承認済みの版の表（§4）にあるときだけ。
  - `hidden` にする操作は、いつでも通す。
- `public.fm_group_hide_all_shares()`: 本人の全グループの行を `hidden` にする。

## 6. API

- 置き場所は `backend/api/src/routes/group-shares.ts`（新設）。`index.ts` L25 の `groupApi` に足す。
- `/v1/groups/*` には WEB 向けの CORS が既にある（`index.ts` L31-39）。許可メソッドに PUT は無い（L38）ので **PATCH を使う**。
- 新しい表名と関数名を `backend/api/src/upstream-log.ts` の一覧（L2、L8-14）に足す。
- 検証は既存の `validate`・`groupParam`（`backend/api/src/group-http.ts`）を使う。

| メソッドとパス | 役割 |
|---|---|
| `GET /v1/groups/:groupId/conditions` | グループの今日の段階（関数を呼ぶ） |
| `GET /v1/groups/:groupId/share` | 自分の範囲 |
| `PATCH /v1/groups/:groupId/share` | 自分の範囲を変える |
| `GET /v1/groups/shares` | 自分の範囲の一覧（WEB の「ほかのチーム」、iPhone の一覧）。行が無いグループは非公開として扱う。一覧が PostgREST の行数の上限で切れたら 502 にする。上限は Supabase の既定 1000 を前提にする |
| `POST /v1/groups/shares/hide-all` | すべて非公開にする |

`/shares` は `/:groupId` より先に登録する（`groupParam` は UUID だけを通すため）。

```ts
// 型のスケッチ（案）。zod の strictObject で検証し、余分な列が来たら 502 にする。
type Scope = "hidden" | "overall" | "axes";
type Level = "good" | "steady" | "low";
type Band = "high" | "mid" | "low";

type ConditionsResponse = {
  members: Array<
    | { user_id: string; state: "hidden" }
    | { user_id: string; state: "waiting" }
    | { user_id: string; state: "shared"; level: Level;
        axes: { sleep: Band | null; schedule: Band | null } | null;  // 軸の段階が両方とも無いとき null
        updated_at: string }
  >;
};
type ShareResponse = { scope: Scope; confirmed_at: string | null; policy_version: string | null };
type SharePatch = { scope: "hidden" } | { scope: "overall" | "axes"; policy_version: string };  // hidden に版を付けると 400
type SharesResponse = { shares: Array<{ group_id: string } & ShareResponse> };
```

- `axes` が null になるのは、範囲が `overall` の人と、範囲が `axes` でも今日の軸の段階が両方とも無い人。C1 の関数は範囲を返さないので、この2つは同じ形になる。
- 範囲を返さないのは、返すと「軸まで選んだのに記録が無い」ことまで他の人に見えるため。狭い側に倒す。
- そのため C7 の表示は「総合だけを共有」と言い切らず、出ているものだけを言う（例:「軸の段階なし」）。

| 場合 | 応答 |
|---|---|
| 入力の不正 | 400 `invalid_input` |
| トークンなし・不正 | 401 `missing_token`／`invalid_token`（`backend/api/src/auth.ts` L50-58） |
| メンバーでない・pending・グループが停止 | 403 `forbidden`（関数の `insufficient_privilege` が `backend/api/src/db.ts` L75 で 403 になる） |
| 共有を始めるときの版が承認済みの表に無い（§4） | 409（例 `consent_version_not_approved`）。承認する版が決まって表に行が入るまでは〔未決 U3 の残り〕、`hidden` 以外の変更はすべてこれになる |
| DB の応答が型に合わない | 502 `unexpected_data`（`index.ts` L60） |

- 応答に `score` を含めない（AC-1-10）。
- 応答に `Cache-Control: no-store` を付ける。

## 7. WEB の表示

- デザインは `~/felsmata-design-harness` の `AGENTS.md` を読んでから。構成は `docs/rebuild/butchingu/02_mock-spec.md` §3.8 と §6 の 5 に合わせる。細部はここで決めない。
- 「状態」（`/t/:teamId/condition`）: `ConditionPage.tsx` と `conditions.ts` を新設。データの読み方は `tasks.ts` の `taskRepository` と同じ形（`apiRequest`・`readJson`・`zod/mini`）。`TeamShell.tsx` L185-190 の分岐に足す。
- 出すもの: メンバーごとに、総合の段階、（軸まで共有の人だけ）睡眠と予定の段階、更新時刻。並びは「余裕は少なめ → いつもどおり → 余裕あり → 更新待ち → 非公開」。点数・順位・過去の推移は出さない。
- 言葉（モック §3.8 と同じ）:
  - 総合: 「余裕あり」「いつもどおり」「余裕は少なめ」「更新待ち」「非公開」
  - 睡眠: 「長め／基準付近／短め」
  - 予定: 「ゆとりあり／ゆとり少なめ／ゆとりほぼなし」
- 画面の下の注記: 「これは今日の余裕の目安で、体の状態を判定するものではありません。」
- 使わない言い方: 「疲れている」「ストレスが高い」「休むべき」などの断定と指示、`！`と絵文字、赤とオレンジ。
- 設定 ›「共有」: 3つの選択肢、見え方の見本、「すべて非公開にする」。文言は確定してから出す〔決定 2026-12-10 10:40〕。中身は〔未決 U3 の残り〕。取り下げた版で共有していた人には「もう一度同意が要る」と出す（§4）。
- 回復の列は作らない〔未決 U5〕。モックにはあるので、決まったら足す。
- 名前は、いまの仮の表示（`tasks.ts` L57-58）のまま。`display_name` は、範囲の設定とは別に、参加の時点で見えるものとして同意の文言に書く〔決定 2026-12-10 10:40、利用者、質問カード。U9〕。出すのは C8 で、その文言が確定してから。
- 画面を開いたときと前面に戻ったときに読み直す。結果を `localStorage` に置かない（AC-1-11）。

## 8. Jev の判定の入力に使う部分

- 〔決定 Q19〕判定は「本人のコンディションのベースラインをもとに、会議の辞退が妥当かを AI（Jev）が判断」。
- 〔観測〕ベースラインとの比較は、いま端末の中で済んでいる。`level` は過去 28 日の本人の点数との比較の結果（`ConditionEstimator.swift` L138-148）で、軸の段階も本人のふだんとの比較。
- 〔観測〕サーバーには本人の日ごとの `level`・`*_band`（と点数）が最大 370 日ぶん読める形である（`profile.ts` L81）。
- 判定は本人の操作の中で、本人のトークンで動く。読むのは本人の行だけなので、`fm_condition_daily` の RLS は変えなくてよい。他人の行は読まない。
- 〔案〕入力の組み立ては `backend/api` に純粋な関数として置く（例: `judge-facts.ts`）。
  - 今日の `level` と軸の段階。
  - 直近 N 日の `level` の並びから作る要約（例:「直近 7 日のうち low の日数」）。
  - 点数と実測値は Jev に送らない（要件 §3.2.8.4）。
- 「ベースライン」は、端末で計算済みの段階を使い、サーバーは直近の段階の並びを数えるだけ〔決定 2026-12-10 10:40、利用者、質問カード。U6 ア〕。
- 定期の通知（本人のトークンが無い）で読む資格は Q12 のまま未決。この計画では扱わない。
- 今日の行が無い日は「記録なし」で、判定は許さない側になる（要件 §3.2.8.3）。§3 の鮮度がそのまま効く。
- 会議の情報を判定に入れるか（Q20）、条件の中身、Jev への送信の同意の文言、法務の確認は未決。

## 9. 取り消し・脱退・グループ停止のときの消し方

写しを持たないので、消すのは範囲の行だけ。

| 出来事 | すること | 残すもの |
|---|---|---|
| 本人が非公開にする | `scope = hidden` に更新。次の読み込みから `state: hidden` | 行（hidden）。`fm_condition_daily` は本人のものなので触らない |
| すべて非公開 | 本人の全行を `hidden` | 同上 |
| 脱退・取り外し（active → left／removed） | 所属の更新のトリガーで、そのグループの本人の行を削除。再参加は行なし＝非公開から | 所属の行（既存） |
| グループ停止 | 関数が `active` のグループでしか返さないので、その時点から誰にも見えない。あわせて、停止のトリガーでそのグループの行を全部削除 | グループとタスク（既存の扱い） |
| アカウント削除 | `on delete cascade` で消える | — |

- 脱退のトリガーは、既存の `fm_private.remove_team_assignments`（`20261210000200_fm_group_tasks.sql` L83-90）と同じ形で足す。
- 停止のトリガーは、既存の `group_stopped`（`fm_group_core.sql` L105-111）とは別に足す。停止したグループは再開できない（`owner_update` は `status = 'active'` の行だけ。同 L122-123）。
- 関数は所属を毎回確かめるので、トリガーが無くても見えない。トリガーは、残った同意が再参加で生き返らないため。
- Slack に投稿済みの文は消えない。通知の PR の範囲。
- 監査ログ（AC-1-16）は保持期間が未決（Q15。`20261210000300_fm_group_actions.sql` L2 の TODO）。この計画では作らない。

## 10. テスト

| 層 | 場所 | 確かめること |
|---|---|---|
| DB | `backend/supabase/tests/group_condition_shares.sql`（新設）。`run.sh` L23-24 の並びに足す。書き方は `groups.sql` の `pg_temp.login`・`pg_temp.expect` | 既定（行なし）は hidden。overall は level だけ、axes は sleep・schedule も。hidden の人は今日の行があっても全列 null。今日の行なしは waiting。前日の行は出ない。グループ外・pending・left・removed・匿名は拒否。停止したグループは拒否。hidden への変更が次の呼び出しで効く。承認済みの版の表に無い版では共有を始められず（表が空の間はすべて）、表にある版なら通る。hidden への変更は版にかかわらず通る。脱退・停止で行が消え、再参加は hidden。戻りの列名に `score`・`recovery` が無い。他人の範囲の行は SELECT できず、表への直接の書き込みは拒否。`fm_condition_daily` を他人が直接読めないまま |
| API | `backend/api/test/group-shares.test.ts`（`groups.test.ts` の `fakeDb`・`request` の形） | 応答の形。`score` を含む行が DB から来たら 502。不正な scope は 400 で DB に届かない。403 の写し。`/shares` が `/:groupId` に食われない。許可した WEB の Origin からの PATCH のプリフライトが通る |
| iOS | `apps/felsmata/ios/FELSMATATests/` | 共有の一覧の復号、「すべて非公開」が `POST /v1/groups/shares/hide-all` を呼ぶ、失敗時に表示を戻す。既存の `ConditionPlacementTests.swift` の送信条件のテストは変えない。背景送信を入れる場合は、同じ日に二重に送らないこと、4 時前に当日ぶんを送らないこと |
| WEB | `apps/butchingu/web/test/`（vitest。`tasks.test.tsx` の形） | 3つの state の表示、並び順、overall の人に軸が出ない、点数と回復が DOM に無い、禁止語が無い、範囲の変更後に読み直す、失敗時の表示 |

各 PR の終了前に `slopguard check --worktree` を通す。

## 11. PR の分け方（コンディション編）

- 1機能1PR。順は backend → iOS → WEB。
- `.slopguard.json` の追加行の上限（要件 §13 によれば 400）を超えそうなら、さらに割る。
- 見積もりは、AI による実装と検証の時間の目安。実績の記録が無いので根拠は薄い。
- 本番への移行の適用・デプロイ・TestFlight は、どの PR にも含めない。利用者の指示があるときだけ行う。

| # | PR | 目的 | 触るファイル | テスト | 依存する未決 | 目安 |
|---|---|---|---|---|---|---|
| C1 | backend: 共有範囲と読み取り関数（main に入った。本番には未適用） | §4 の表と承認済みの版の表（空）、§5 の関数3つ、§9 のトリガー | `backend/supabase/migrations/2026121000xx_fm_group_condition_shares.sql`、`backend/supabase/tests/group_condition_shares.sql`、`run.sh` | §10 DB | なし（今日だけ・回復なし・既定は非公開の、最も狭い形で作る） | 5〜7 時間 |
| C2 | backend: API | §6 の5本 | `backend/api/src/routes/group-shares.ts`、`index.ts`、`upstream-log.ts`、`backend/api/test/group-shares.test.ts` | §10 API | なし。C1 のあと | 3〜4 時間 |
| C3 | iOS: 設定の説明文（M1） | 共有できる事実に文言を合わせる | `Settings/HealthSettings.swift` L20、`Settings/SettingsView.swift` L70 | 文言の単体テスト（禁止語） | **U3 の残り（文言の中身）**。文言は確定してから出す〔決定 10:40〕 | 1〜2 時間 |
| C4 | iOS: 共有の状態と停止（M3） | どのグループにどの範囲で出ているかの表示、「すべて非公開にする」 | `Settings/` に1画面、`Data/APIModels.swift` | §10 iOS | なし（U10 は ア に決定 10:40）。C2 のあと | 4〜6 時間 |
| C5 | iOS: 背景での送信（M4） | アプリを開かない日も当日の段階を送る | `Health/HealthReader.swift`、`Health/ConditionUpload.swift`、`App/FELSMATAApp.swift`、`App/Info.plist`、entitlements | §10 iOS と実機での確認 | **U7 の続き**。U7 は ア（今日だけ出し、開かない日は「更新待ち」）に決定 10:40。ウ（背景で送る）は利用の様子を見て決めるので、それまで作らない | 8〜12 時間（実機しだい） |
| C6 | WEB: 共有設定 | 設定 ›「共有」で範囲を選ぶ・すべて非公開 | `apps/butchingu/web/src/SettingsPage.tsx`（新設）、`shares.ts`（新設）、`TeamShell.tsx` | §10 WEB | **U3 の残り（文言の中身と承認する版）**。C2 と C3 のあと | 4〜6 時間 |
| C7 | WEB: 「状態」の画面 | グループの今日の段階を出す | `ConditionPage.tsx`、`conditions.ts`、`condition.css`（新設）、`TeamShell.tsx` | §10 WEB | なし。C2 のあと | 5〜7 時間 |
| C8 | backend＋WEB: 表示名 | メンバーの名前を出す | 移行1本、`groups.ts`、`tasks.ts`（WEB） | DB・API・WEB | **U3 の残り（`display_name` を書いた同意の文言）**。U9 は決定 10:40 | 3〜4 時間 |
| C9 | backend: Jev の入力の組み立て | §8 の関数 | `backend/api/src/judge-facts.ts`（新設）、テスト | 入力を固定する単体テスト | **Q19 の残り、Q20**（U6 は ア に決定 10:40） | 4〜6 時間 |
| C10 | backend: 取り下げた版の共有を止める | §4「版の取り下げ」。読み出しで hidden 扱い、本人には再同意が要ると分かる形、共有を始めるときに版の行を `for share` でロック | 新しい移行 `20261210001300_fm_group_share_withdrawn_consent.sql`（001200、元の 000500 の中身は書き換えない）、`backend/supabase/tests/`、必要なら `group-shares.ts` とテスト | 取り下げた版の人がほかの人に hidden で、今日の行の有無も出ない。本人には再同意が要ると分かる。同時の共有の開始と取り下げ。同じ版名の承認し直しで古い共有が戻らない | なし（U3 の取り下げは決定 10:40）。版の中身は決めない | 3〜5 時間 |

- 共有を始められるかは、DB の承認済みの版の表（§4）で決まる。表は空で作るので、利用者が版を承認し（U3 の残り）、表に行が入るまでは、C6 を通っても PostgREST から直接呼んでも共有は始まらない。C6 は C3（説明文）のあとに出す。
- C7 は先に出しても、全員が「非公開」と出るだけで漏れない。

## 12. 未決事項

利用者が決めていないことは、この計画では決めていない。決まった行には〔決定 2026-12-10 10:40、利用者、質問カード〕と書き、選択肢と推す案は経緯として残す。

### コンディション編

| # | 論点 | 選択肢（長所／短所） | 推す案と理由 | 止める PR |
|---|---|---|---|---|
| U1 | 健康データ由来の値（段階）を、他人に見せる形でサーバーに置く扱い。法務の確認はしていない | ア 既存の表を関数で出し、確認が済むまで本番で有効にしない（実装が進む／確認待ちが残る）／イ 確認まで実装も止める（最も慎重／全部止まる）／ウ 写しの表にする（点数と物理的に分かれる／同期と消し忘れ） | ア。新しく置くデータが無く、既定が非公開なので、実装だけなら誰の段階も出ない。**決定: ア**〔決定 2026-12-10 10:40、利用者、質問カード〕。いまの表を関数で出す。法務の確認が済むまで本番では有効にしない | PR は止めない。**本番への適用を、法務の確認が済むまで止める**<br>**更新**〔決定 2026-12-11 F、利用者〕: 仮の同意文 v1（段階だけ）でチーム共有を有効にしてよい。有効にするのは管理者が版の行を入れる1手で、手順は `06_share-policy-v1.md`。上の「法務の確認が済むまで」はこの決定で置き換える |
| U2 | グループに見せる段階の保存期間（Q15） | 今日だけ（推測されにくい／傾向が見えない）／7日／30日（傾向が見える／体調の履歴に近づく） | 今日だけ。広げるのは後からできるが、狭めても見せたものは戻らない | 止めない（C1 は今日だけで作る） |
| U3 | 同意の文言と版、取り消しの見せ方。iPhone の説明文の直し方。あわせて、承認を取り下げた版で始まった共有を止めるか（main の 000500〔いまは 001200〕の DB は、版の承認を取り消しても、その版で始めた既存の共有は残る。版を調べるときに行のロックも取らない） | 文言: ア 利用者が文言を確定してから出す／イ 仮の文言で出して後で版を上げる（早い／同意の前提が弱い）。取り下げ: ア 止める（取り消した版の共有を非公開にし、同時の取り消しに備えて版の行をロックする）／イ 残す（本人が自分で非公開にするまで続ける） | 文言は ア。同意は文言が前提。文案は C3・C6 の PR で出し、利用者が確定する。DB では、承認済みの版の表（§4）に行が入るまで共有を始められないので、ア が仕組みで守られる。<br>**決定**〔決定 2026-12-10 10:40、利用者、質問カード〕:<br>(1) 文言は確定してから出す（ア）。<br>(2) 取り下げた版で始まった共有は止める（もう一度同意してもらう）。取り下げは版の表から行を消すこと。読み出しで hidden 扱いにし、本人には再同意が要ると分かるようにし、共有を始めるときに版の行を `for share` でロックする（§4、C10）。<br>(3) ~~未決のまま~~ **更新**〔決定 2026-12-11 F、利用者〕: 仮の同意文 v1 を使う。見せるのは今日の段階と更新時刻だけで、DB でも版の `scopes` を `overall` に絞る（`20261211000300_fm_share_scopes.sql`）。文言と手順は `06_share-policy-v1.md`。法務の確認を経た版は、あとで新しい名前で入れる | **C3、C6、C8**（文言の中身と承認する版が決まるまで）。版の表への行の追加。C10 は止めない |
| U4 | 共有範囲の既定値 | 非公開（安全／共有が始まるまで1手間）／総合の段階（手間なし／本人が選ぶ前に出る） | 非公開。Q1 の「本人が選ぶ」に合う。Q1 で答えが出ている可能性があり、利用者に確かめる（それまで未決のまま） | 止めない（非公開で作る） |
| U5 | 回復の軸を WEB に出すか（Q3 は Slack だけの決定） | 出さない（推測につながりにくい／モックと要件 §3.1.1 B の3軸とずれる）／軸を選んだ人は出す（モックどおり／HRV と心拍に由来）／回復だけ別に選べる（細かい／選択肢が4つ） | 出さない。Slack と同じ線にそろう。後から足すのは列1つ。Q3「回復の軸は出さない」で答えが出ている可能性があり、利用者に確かめる（それまで未決のまま） | 止めない（C1・C7 は出さない形）。「出す」なら小さな追加 PR |
| U6 | Jev の「ベースライン」の中身と計算場所 | ア 端末で計算済みの段階を使い、サーバーは直近の段階の並びを数えるだけ（新しい送信なし／粗い）／イ サーバーが点数の履歴から計算し直す（細かい／計算が2か所）／ウ iPhone から基準値を新しく送る（正確／「新たに送らない」に反する） | ア。**決定: ア**〔決定 2026-12-10 10:40、利用者、質問カード〕 | 止めない（C9 は Q19 の残りと Q20 で止まったまま） |
| U7 | 鮮度: 何日前までを出すか、背景で送るか | ア 今日だけ出し、開かない日は「更新待ち」（正直／通知と判定が動かない日がある）／イ 前日の段階を「昨日」と明示して出す（空きが減る／古い値で判断される）／ウ 背景で送る（HealthKit の背景配信、定期の背景処理、サイレントプッシュ。新しい／実機での確認と審査上の説明が要り、確実には動かない） | ア で始め、利用の様子を見て ウ を決める。**決定: ア**〔決定 2026-12-10 10:40、利用者、質問カード〕 | **C5**（ウ を決めるまで作らない） |
| U8 | 欠番（計画の元の出力にも U8 の論点は無い） | — | — | — |
| U9 | メンバーの表示名をグループに出すか（`tasks.ts` L57-58 の TODO） | `fm_profiles.display_name` を出す（分かりやすい／iPhone 用に入れた名前がチームに出る）／グループ用の名前を別に持つ／出さない | `display_name` を、範囲の設定とは別に、参加の時点で見えるものとして同意の文言に書く。**決定: この案**〔決定 2026-12-10 10:40、利用者、質問カード〕 | **C8**（U9 では止まらない。`display_name` を書いた同意の文言が確定するまで。U3 の残り） |
| U10 | iPhone で共有範囲を扱う範囲 | ア 見る＋すべて非公開（持ち主の端末に止める道／画面1つ）／イ iPhone でも範囲を選べる／ウ iPhone には置かない（WEB だけ） | ア。**決定: ア**〔決定 2026-12-10 10:40、利用者、質問カード〕 | 止めない（C4 は C2 のあと） |
| — | Q19 の残り（条件の中身、Jev への同意の文言）、Q20、Q12 | 要件 §12 のとおり | 決めない | **C9**、通知と無理ぽの PR（この計画の外） |

前提の確認（決定ではなく実測）: iPhone と WEB で、同じ Google アカウントが同じ `auth.users` になるか。本番では未確認。違えば WEB では誰の段階も自分のタスクも出ない。要件 §13 の PR 1。

### タスク編（詳細は §14）

4つとも〔決定 2026-12-10 10:40、利用者、質問カード〕。推す案のとおりに決まった。

| # | 論点 | 推す案 | 決定 | 止める PR |
|---|---|---|---|---|
| T-A | `fm_tasks` と `fm_group_tasks` の関係 | 橋渡しの表（リンク） | **イ 橋渡しの表** | 止めない（T3、T4、T5 は T-A で止まらない） |
| T-B | どちらで作ったものを、どちらで編集できるか | 作った側で編集。反対側は完了だけ | **作った側だけで編集。反対側は完了だけ** | 止めない |
| T-C | FELSMATA のタスクをグループに見せる範囲 | 本人が1件ずつ選ぶ | **本人が1件ずつ選んで、題名つきで出す** | 止めない |
| T-D | チームタスクを FELSMATA の計画に入れるか | 担当本人が選んだものだけ、Inbox 経由 | **担当本人が選んだものだけ、Inbox 経由で入れる** | 止めない |

### PR ごとの一覧

10:40 の決定〔決定 2026-12-10 10:40、利用者、質問カード〕で更新した。「進める」は未決で止まらないという意味で、本番への適用は含まない。

| PR | 進める | 未決が解けるまで止める |
|---|---|---|
| C1 backend 共有範囲と関数 | ○ | |
| C2 backend API | ○ | |
| C3 iOS 説明文 | | U3 の残り（文言の中身） |
| C4 iOS 共有の状態と停止 | ○（U10 ア に決定） | |
| C5 iOS 背景での送信 | | U7 の続き（ア に決定。ウ は利用の様子を見て決める） |
| C6 WEB 共有設定 | | U3 の残り（文言の中身と承認する版） |
| C7 WEB 状態の画面 | ○ | |
| C8 表示名 | | U3 の残り（`display_name` を書いた同意の文言）。U9 は決定 |
| C9 Jev の入力 | | Q19 の残り、Q20（U6 は ア に決定） |
| C10 backend 取り下げた版の共有を止める | ○（U3 の取り下げは決定） | |
| T1 backend 自分のタスクを WEB から読めるようにする | ○ | |
| T2 WEB 自分の FELSMATA のタスク（読むだけ） | ○ | |
| T3 橋渡しのスキーマと API | ○（T-A・T-B・T-C を決定） | |
| T4 iOS チームタスクを計画へ | ○（T-A・T-D を決定） | |
| T5 WEB 選んで見せる・編集 | ○（T-A・T-B・T-C を決定）。T3 のあと | |
| 本番への適用・デプロイ・TestFlight | | U1 の法務の確認と、利用者の指示 |

---

# タスク編

## 13. いまタスクがどこにあるか

### FELSMATA（個人）〔観測〕

- 正は Supabase の `public.fm_tasks`（`fm_core.sql` L30-43）と `fm_task_steps`（L45-54）。RLS は本人だけ（L146-164）。
- 後から足された列: `planned_at`（`20261209000100_fm_call_reflection.sql` L3）、`external_id`（`20261209000300_fm_notion.sql` L17-19）、`decompose_failed`（`20261209000600_fm_task_decompose_failed.sql` L1）。
- iPhone は端末にタスクの表を持たない。端末内 DB にあるのは `DailyMetrics`・`TranscriptRecord`・`MemoryRecord`・`CallOutcome` だけ（`LocalDatabase.swift` L5、L38、L48、L62）。画面のタスクは `GET /v1/tasks` の結果をメモリに持つ（`Store.swift` L103、L212-217）。

タスクが生まれる経路は、どれもサーバーに書く:

| 経路 | 場所 |
|---|---|
| 手入力 | `Store.swift` L328（`POST /v1/tasks`） |
| 取り込み | `Import/TaskImport.swift` L286（`POST /v1/tasks`） |
| 通話 | `Calls/CallSession.swift` L289・L308（`/v1/calls/:id/apply`）→ サーバーの関数が挿入（`20261209000800_fm_call_task_decompose_failed.sql` L47） |
| Watch の録音 | `APIModels.swift` L352（`/v1/capture/extract`）→ サーバーが挿入（`20261207120210_fm_captures.sql` L20） |
| 外部 AI | `fm_mcp_add_task`（`20261209000400_fm_mcp_oauth.sql` L419） |

- 変更と削除は `Store.swift` L301、L309、L343、L351、L359。受け口は `backend/api/src/routes/tasks.ts` L139-181、L192-210。
- 端末だけに残るのは、タスクになる前の素材と、送信中の操作。
  - 未処理の Watch の録音（`Capture/WatchCaptureLibrary.swift`）。
  - 送れなかった通話の文字起こし（48 時間。`Store.swift` L24）。
  - 送信中の一歩のチェック（メモリ。`Store.swift` L57、L283-296）。
- **端末だけのタスクは見つからなかった。iOS 側の同期は既にある。タスクのために iOS を直す PR は要らない。**

### ブッチング（チーム）〔観測〕

- 別の表 `public.fm_group_tasks`（`20261210000200_fm_group_tasks.sql` L12-23）と `fm_group_task_assignments`（L28-38）。
- 個人タスクは、作成者が active の間だけグループに見える（L107-111）。
- `fm_tasks` とはつながっていない（同 L2 のコメント、`apps/butchingu/web/src/tasks.ts` L5）。
- API は `backend/api/src/routes/group-tasks.ts`。

### 2つの違い 〔観測〕

| | `fm_tasks` | `fm_group_tasks` |
|---|---|---|
| 状態 | inbox／open／done | todo／doing／done |
| 期限 | `due_at` timestamptz | `start_at`・`due_at` date |
| 付くもの | 一歩、集中の記録、配置、下ごしらえ、目的、重さ | 種類、担当 |
| 完了 | 一歩がすべて済むと完了（`tasks.ts` L192-209）、`fm_complete_task`（L170-171） | 状態の更新だけ |
| 見える人 | 本人だけ | グループの active メンバー |

### WEB から自分の `fm_tasks` を読めるか 〔観測〕

- 権限は足りる。`GET /v1/tasks` は本人のトークンで読み、RLS が本人の行に絞る（`auth.ts` L50-58、`tasks.ts` L139-147）。
- **ブラウザからは届かない。** WEB 向けの CORS は `/v1/groups/*` にしか掛かっていない（`index.ts` L31-39）。
- 応答には一歩・目的・下ごしらえの結果も入る（`tasks.ts` L58-62）。本人のものなので出してよいが、WEB で使うのは題名・期限・状態だけでよい。

## 14. 関係づけの選択肢（T-A〜T-D は決定）

08:12 の発言（「FELSMATA から登録したタスクをブッチングでも拾う。両者でエコシステムを作る」）は、要件 §3.3.3 の「フェーズ1は別の表、`fm_tasks` には触らない」より新しい。つなぐ方向は 08:12 に、つなぎ方は 10:40 に決まった〔決定 2026-12-10 10:40、利用者、質問カード〕。以下の各節は、推す案のとおりに決まった。選択肢は経緯として残す。

### T-A 表の関係

| 案 | 内容 | 長所 | 短所 |
|---|---|---|---|
| ア 別の表のまま、API と画面で並べて見せる | スキーマは変えない | iOS の RLS と動作に触れない。すぐできる（§15） | 同じ用事が2か所に生まれる。グループには見えない |
| **イ 橋渡しの表（推す）** | 例: `fm_group_task_links`（`fm_task_id`、`group_task_id`、`user_id`）。本人が選んだ `fm_tasks` をグループに映す／担当になったチームタスクを本人の `fm_tasks` に映す | `fm_tasks` の RLS を緩めない。どれを出すかを1件ずつ本人が握れる。一歩・集中の記録は個人側に残る | 完了と題名の同期の向きを決める必要がある（T-B）。表が1つ増える |
| ウ 1つの表に寄せる | `fm_tasks` にグループと担当を足す | 表が1つ | 「本人の行だけ」の RLS を緩めることになり、一歩・配置・通話の関数まで影響が及ぶ。状態と期限の型が違う |

推す理由（イ）: ア の上に足せて、ウ のように iPhone の土台を動かさない。

**決定: イ 橋渡しの表**〔決定 2026-12-10 10:40、利用者、質問カード〕。

### T-B どちらで編集できるか

| 案 | 長所 | 短所 |
|---|---|---|
| **作った側だけで編集。反対側は完了だけ（推す）** | 同期するのは完了の1点。`fm_tasks` の完了は一歩と結びついているので、ほかの項目を双方向にすると崩れやすい | 題名を直すには作った側を開く |
| 作った側だけ。反対側は読むだけ | 最も単純 | iPhone で終えてもブッチングで「完了」にならない |
| 全部どちらでも | 自由 | 競合の解決が要る。状態と期限の対応を決める必要がある |

**決定: 作った側だけで編集。反対側は完了だけ**〔決定 2026-12-10 10:40、利用者、質問カード〕。

### T-C FELSMATA のタスクをグループに見せる範囲

| 案 | 長所 | 短所 |
|---|---|---|
| 出さない（本人が WEB で読むだけ） | 漏れない | 「拾ってくる」が本人の画面だけにとどまる |
| **本人が1件ずつ選んで出す。題名つき（推す）** | 通話や録音から生まれた私的なタスクが勝手に出ない。コンディションの「本人が選ぶ」と同じ考え方 | 選ぶ手間 |
| 件数や時間帯だけ出す | 負荷は伝わり、中身は出ない | 割り当ての判断には粗い |
| 全部出す | 手間なし | 私的なタスクがチームに出る |

**決定: 本人が1件ずつ選んで、題名つきで出す**〔決定 2026-12-10 10:40、利用者、質問カード〕。

### T-D チームタスクを FELSMATA の計画に入れるか

| 案 | 長所 | 短所 |
|---|---|---|
| 入れない | 変更なし | 割り当てられた仕事が、就寝を守る配分に乗らない |
| **担当本人が選んだものだけ、Inbox 経由で入れる（推す）** | 外部 AI からの追加と同じ扱い（本人が確認するまで計画に入らない。`backend/api/src/mcp-tools.ts` L96） | `source` の値を足す移行と、API・iOS の対応が要る（`fm_core.sql` L39、`tasks.ts` L34、`models.ts` L50） |
| 自動で入れる | 手間なし | 他人の操作で本人の計画が変わる |

**決定: 担当本人が選んだものだけ、Inbox 経由で入れる**〔決定 2026-12-10 10:40、利用者、質問カード〕。

## 15. 決めずに進められる部分

| 候補 | 判断 | 根拠 |
|---|---|---|
| 本人が自分の FELSMATA のタスクを WEB で読むだけ | 進められる。ただし backend の変更が1つ要る | RLS と `GET /v1/tasks` は足りるが、CORS が無い（§13）。読むだけ・本人だけなので、T-A〜T-D のどれにも触れない |
| iOS の未同期の経路を backend に同期する | 対象なし | 端末だけのタスクは無い（§13） |

- T1（backend）: `GET /v1/tasks` に、`/v1/groups/*` と同じ Origin の判定の CORS を、GET だけ掛ける。判定は1つの関数にまとめて両方で使う。新しい読み取り口は作らない。
- T2（WEB）: タスクの画面の「個人」の表示に、読むだけの区画「FELSMATA のタスク」を足す。
  - 出すのは題名・期限・状態（未完了のもの）。
  - 「あなただけに見えます」と添える。
  - 編集・完了・グループへの共有のボタンは置かない。
  - Inbox（未確認の候補）は出さない。
  - 置き方の細部は design-harness に従う。

## 16. タスク編の PR の分け方と見積もり

| # | PR | 目的 | 触るファイル | テスト | 依存する未決 | 目安 |
|---|---|---|---|---|---|---|
| T1 | backend: 自分のタスクを WEB から読めるようにする | `GET /v1/tasks` に WEB の Origin の CORS（GET だけ） | `backend/api/src/index.ts`、`backend/api/test/app.test.ts` か新しいテスト | 許可した Origin のプリフライトと GET が通る。ほかの Origin と、POST・PATCH・DELETE は通らない。iOS（Origin なし）の動きが変わらない | なし | 1〜2 時間 |
| T2 | WEB: 自分の FELSMATA のタスク（読むだけ） | §15 | `apps/butchingu/web/src/myTasks.ts`（新設）、`TasksPage.tsx`、`tasks.css`、テスト | 自分のタスクが出る。Inbox と完了が出ない。編集の操作が無い。失敗時の表示。ほかのメンバーの画面に出ない（グループの API を通らない） | なし。T1 のあと | 3〜5 時間 |
| T3 | backend: 橋渡しのスキーマと API | 選んだ `fm_tasks` をグループに映す | 移行、`group-tasks.ts`、DB と API のテスト | RLS（本人だけが映せる、脱退で消える、題名がグループ外に出ない）、完了の同期 | なし（T-A・T-B・T-C は決定 10:40） | 6〜9 時間 |
| T4 | backend＋iOS: チームタスクを計画へ | 担当本人が選んだものを Inbox に入れる | 移行（`source`）、`tasks.ts`、`models.ts`、iOS の `Data/`・`UI/InboxRow.swift` | 取り込みの冪等、完了の同期、iOS の表示 | なし（T-A・T-D は決定 10:40） | 8〜12 時間 |
| T5 | WEB: 選んで見せる・編集 | T2 の区画に「グループに出す」を足す | `TasksPage.tsx`、`TaskEditor.tsx` | 出す・やめるの反映 | なし（T-A・T-B・T-C は決定 10:40）。T3 のあと | 4〜6 時間 |

決めずに進められる合計の目安: コンディション編（C1・C2・C7）13〜18 時間、タスク編（T1・T2）4〜7 時間。

10:40 の決定で進められるようになった分の目安: C4 4〜6 時間、C10 3〜5 時間、T3〜T5 18〜27 時間。
