# 配信とデプロイの手順（felsmata-platform）

作成: 2026-12-07。PR #10 の配信で実際にやった手順の記録。2026-12-07 夜、監査の指摘を反映して手順の順と参照先を直した。秘密値は書かない。

マージ、本番へのマイグレーション適用、Worker のデプロイ、ロールバック、TestFlight の配信は、その回ごとに本人の指示が要る。

## 状態（2026-12-07 時点）

| 項目 | 状態 |
|---|---|
| Worker（`backend/api`）の本番デプロイ | 済み。`d782c8d` から。Version ID `f3a7c418-889a-46ca-b08f-89cbe57b1520` |
| iOS の TestFlight 配信 | **未完了**。署名と認証が足りず、`scripts/morning.sh 6` まで進んでいない（下の「足りないもの」） |
| マイグレーション | PR #10 に新規のファイルは無かった。リポジトリには `backend/supabase/migrations/20261207000100_fm_core.sql` と `20261207000200_fm_mcp.sql` がある。本番への適用状況は、この配信では確認していない。適用もしていない |

## 1. マージ

本人の指示が要る。

- リポジトリは merge commit・squash・rebase のすべてを許可している。これまでの PR（#1、#6、#10）は merge commit。
- main の保護ルールは、GitHub の無料プランのため API から読めない。回避しない。
- 手順: PR の head が監査済みの SHA のままで、CI がすべて pass していることを確かめる。そのうえで `gh pr merge <番号> --merge --match-head-commit <監査済みの SHA>`。
- 監査済み以外の SHA が head になっていたら、マージされない（`--match-head-commit`）。

## 2. Worker のデプロイ

本人の指示が要る。秘密値は Worker の secret にあり、リポジトリにもログにも出さない。

`scripts/morning.sh 1` は lint・テストのあとにすぐ `wrangler deploy` する。マイグレーションの確認と、戻し先 Version ID の記録は入っていない。本番へのデプロイは、次の順で行う。

1. マージ後の `origin/main` から worktree を作る（例: `git worktree add --detach <path> origin/main`）。作業中のチェックアウトには触らない。
2. `backend/api` で `npm ci`、`npm run lint`、`npm test`、`npm run typecheck`。
3. **マイグレーションを確認する（デプロイの前）。** 前回デプロイしたコミットから `origin/main` まで、`backend/supabase/migrations/` に差分があるかを見る。新しいファイルがあれば、デプロイも適用もせずに止めて本人に報告する。本番への適用は、その回の本人の指示があるときだけ（`scripts/morning.sh 3` が案内する SQL Editor での実行を含む）。
4. **戻し先を控える。** `backend/api` で `npx wrangler deployments list`（必要なら `--json`）。いま本番にある Version ID を、ロールバックの戻し先として控える。
5. `npx wrangler deploy --dry-run --outdir <一時ディレクトリ>` でバインディングと変数を確認する。
6. `npx wrangler deploy`。出力の `Current Version ID` を、新しく出した版として控える。
7. 確認:
   - `GET /health` が 200 `{"ok":true}`
   - トークンなしの `POST /v1/calls` が 401 `{"error":"missing_token"}`
   - 認証つきで DB を通る経路を 1 つ叩く（例: `GET /v1/me` または `GET /v1/tasks`。どちらも PostgREST を通る）。テーブルが無ければ `502 database_error` などになる。トークンや応答の中身はログに残さない。
8. 確認が失敗したら、次の「ロールバック」に従い、本人に報告する。

2026-12-07 の結果: lint 成功、test は 6 ファイル 31 件成功、typecheck 成功。デプロイ後、`/health` は 200、トークンなしの `POST /v1/calls` は 401 `missing_token`。認証つきの DB 確認は、このとき実行していない。

### ブッチングのグループ招待（PR #50）

本番には **migration 000700 → API → WEB** の順に反映する。API を先に出すと `join_approval` 列がなく、`GET /v1/groups` が 502 になる。WEB を先に出すと古い API の応答にこの項目がなく、全画面でチーム一覧の読み込みに失敗する。

000700 の適用から API を出すまでの間も、既存の招待リンクから参加した人は、初期設定のグループでは承認なしで `active` になる。API の反映後、認証つきの `GET /v1/groups` が 200 を返し、所属グループに `join_approval` が含まれることを確認してから WEB を出す。

#### MVP で作っていないもの

- 招待リンクの人数上限・使用回数の制限と、上限に達したときの案内（AC-1-04）
- 参加時にコンディションの共有範囲を選ぶ画面（AC-1-06、AC-1-07）
- WEB の脱退ボタン
- 承認待ちの一覧で、以前に取り外した人を区別する表示

### ロールバック

本人の指示が要る。ただし、その回のデプロイ手順で確認が失敗したときの差し戻しは、上の手順 8 の一部として行う。

- 戻すコマンド（`backend/api`）: `npx wrangler rollback <戻し先の Version ID>`（必要なら `-m` で理由を書く）。`wrangler rollback --help` で確認する。
- 戻したあと、手順 7 の確認をもう一度行い、結果を本人に報告する。
- `wrangler rollback` では、Durable Object の `[[migrations]]`（この Worker では `CallScheduler` の `v1`）と、secret の値は戻らない。

## 3. TestFlight（iOS、`apps/felsmata`）

本人の指示が要る。配信先はスクリプトが扱う内部グループだけ。外部テスターへの配信と、App Store 審査への提出は、これらのスクリプトには無い。別途、その回の本人の指示が要る。

[02_open-questions.md](02_open-questions.md) の 6（既存の Supabase プロジェクト・利用者・Bundle ID・TestFlight のグループを引き継ぐか、新しく作るか）は未決。6 が決まるまで、TestFlight の手順（`scripts/morning.sh 6`、`apps/felsmata/ios/scripts/testflight.sh`、`distribute.py`）は実行せずに止める。実行すると、既存の Bundle ID `com.felsmata.app` と、設定ファイルの `internal_group_id`（旧ツールと同じグループ）に配信される。配信の指示を受けるときは、この引き継ぎでよいかも本人に確認する。今回の配信作業では、Bundle ID `com.felsmata.app` で署名なしの archive を試した。引き継ぐかどうかは決めていない。

### 使うスクリプト（このリポジトリのもの）

手作業の archive / export 経路は使わない。次のスクリプトに合わせる。設定ファイルの場所は旧リポジトリ（`kentoaine/FELSMATA-app`）の配信ツール `tools/felsmata-testflight` と同じだが、スクリプト自体は旧 CLI のコピーではない。

1. `scripts/morning.sh 5`  
   デプロイした Worker の URL を聞く。`GET /health` を確認したうえで、無ければ `apps/felsmata/ios/Config/App.example.xcconfig` を `apps/felsmata/ios/Config/App.xcconfig` にコピーし、`FELSMATA_API_URL` を書き込む。このファイルは Git の管理外で、コミットしない。
2. `scripts/morning.sh 6`  
   `apps/felsmata/ios/scripts/testflight.sh` を実行する。
3. `testflight.sh` は、設定ファイル（既定: `~/Library/Application Support/FELSMATA-TestFlight/config.json`。環境変数 `FELSMATA_TESTFLIGHT_CONFIG` で変えられる）から、API キーの **場所と ID だけ** を読む（鍵の中身は標準出力に出さない）。`apps/felsmata/ios/Config/App.xcconfig` が無い、または `REPLACE` が残っていると止まる。
4. ビルド番号は、App Store Connect の最新番号に 1 を足す方式ではない。`date +%Y%m%d%H%M`（例: `202612072051`）を `CURRENT_PROJECT_VERSION` に渡し、`MARKETING_VERSION` は 0.2.0 のままにする。
5. `xcodegen generate` のあと、scheme `FELSMATA`・Release で archive し、export の method は `app-store-connect`、`destination` は `upload`、`signingStyle` は `automatic`、Team は `VNKR8Z6NX4`。認証は `-allowProvisioningUpdates` と API キー。成果物とログは `apps/felsmata/ios/.build/testflight-<ビルド番号>/` に置く。
6. アップロード後、同じスクリプトが `apps/felsmata/ios/scripts/distribute.py` を呼ぶ。30 秒おきに処理状態を確認し（待ち時間の上限は設定の `processing_timeout_seconds`、無ければ 1800 秒）、`VALID` になったら設定の `internal_group_id` へビルドを足し、`IN_BETA_TESTING` になることを確かめる。終わると「\<ビルド番号\> を「\<internal_group_name\>」に配った。」と出る。

`docs/rebuild/06_morning-checklist.md` にも、手順 6 の前に Xcode の Accounts でチーム `VNKR8Z6NX4` へサインインすること、自動署名が `com.felsmata.app.liveactivity` と `com.felsmata.app.watchkitapp` を作ることが書いてある。

### 2026-12-07 に確認したこと

- キーチェーンの配布用証明書（Apple Distribution）は 0 件。Apple Development は 1 件。
- プロビジョニングプロファイルは 0 件（`~/Library/MobileDevice/Provisioning Profiles` が空）。
- Release の archive は、署名なし（`CODE_SIGNING_ALLOWED=NO`）では `** ARCHIVE SUCCEEDED **` だった。コンパイルは通る。配信用ではない。
- `scripts/morning.sh 6` は実行していない。上の証明書やプロファイルが無いときに、スクリプトのどの段階で止まるかは未確認。

### 足りないもの（この Mac mini、スクリプトが要求する前提に照らして）

- App Store Connect API キーのファイル。`testflight.sh` は設定ファイルからパスを読む。設定ファイル自体は `~/Library/Application Support/FELSMATA-TestFlight/config.json` にある。標準の置き場所（`~/.appstoreconnect/private_keys`、`~/.private_keys`）にはキーが無かった。設定が指すパスにファイルがあるかは、秘密値を出さないため、この手順では設定の中身を読んでいない。
- Xcode にチーム `VNKR8Z6NX4` の Apple ID がサインインしているかは、確認できていない（`06_morning-checklist.md` の前提）。
- 新しい証明書・キーは自動で作らない。本人が用意するか、作成を明示的に頼む。スクリプトが使えないあいだは、手作業の別経路は使わず、上の前提が揃うか、スクリプトを直す。

## 4. やらないこと

- 外部テスターへの配信、App Store 審査への提出（本人の指示があるときだけ）。
- 本番へのマイグレーション適用（本人の指示があるときだけ）。
- secret の変更、ElevenLabs エージェントの作成・更新（本人の指示があるときだけ）。
- 履歴の書き換え（amend、rebase、force push）。
