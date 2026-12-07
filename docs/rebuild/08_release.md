# 配信とデプロイの手順（felsmata-platform）

作成: 2026-12-07。PR #10 の配信で実際にやった手順の記録。秘密値は書かない。

## 状態（2026-12-07 時点）

| 項目 | 状態 |
|---|---|
| Worker（`backend/api`）の本番デプロイ | 済み。`d782c8d` から。Version ID `f3a7c418-889a-46ca-b08f-89cbe57b1520` |
| iOS の TestFlight 配信 | **未完了**。署名と認証が足りず、アップロードまで進んでいない（下の「足りないもの」） |
| Supabase のマイグレーション | PR #10 には無い。本番への適用は未実施 |

## 1. マージ

- リポジトリは merge commit・squash・rebase のすべてを許可している。これまでの PR（#1、#6、#10）は merge commit。
- main の保護ルールは、GitHub の無料プランのため API から読めない。回避しない。
- 手順: PR の head が監査済みの SHA のままで、CI がすべて pass していることを確かめる。そのうえで `gh pr merge <番号> --merge --match-head-commit <監査済みの SHA>`。
- 監査済み以外の SHA が head になっていたら、マージされない（`--match-head-commit`）。

## 2. Worker のデプロイ

前提: wrangler がログイン済み（`wrangler whoami` で確認）。秘密値は Worker の secret にあり、リポジトリにもログにも出さない。

1. マージ後の `origin/main` から worktree を作る（例: `git worktree add --detach <path> origin/main`）。作業中のチェックアウトには触らない。
2. `backend/api` で `npm ci`、`npm run lint`、`npm test`、`npm run typecheck`。
3. `npx wrangler deploy --dry-run --outdir <一時ディレクトリ>` でバインディングと変数を確認する。
4. `npx wrangler deploy`。出力の `Current Version ID` を控える。
5. 確認:
   - `GET /health` が 200 `{"ok":true}`
   - トークンなしの `POST /v1/calls` が 401 `{"error":"missing_token"}`
6. マイグレーションが要る変更は、適用せずに止めて本人に報告する。

2026-12-07 の結果: lint 成功、test は 6 ファイル 31 件成功、typecheck 成功。デプロイ後、`/health` は 200、トークンなしの `POST /v1/calls` は 401 `missing_token`。

## 3. TestFlight（iOS、`apps/felsmata`）

### 設定の事実

- Bundle ID `com.felsmata.app`、Team `VNKR8Z6NX4`、署名は自動（`CODE_SIGN_STYLE: Automatic`）。
- `MARKETING_VERSION` 0.2.0、`CURRENT_PROJECT_VERSION` 1（`project.yml`）。
- App Store Connect の既存アプリ ID `6829217374` は旧リポジトリの配信ツール（`tools/felsmata-testflight`）の README にある。同じ Bundle ID。旧 TestFlight の最新版は 0.1.0 (48) と記録されている（`01_legacy-map.md`）。
- `Config/App.xcconfig` は Git の管理外。配信用のビルドでは一時的に置き、コミットしない。
- 配信先は内部テスターだけ。外部テスターへの配信と、App Store 審査への提出は、本人の指示があるときだけ。

### 2026-12-07 に確認したこと

- Release の archive は、署名なし（`CODE_SIGNING_ALLOWED=NO`）では `** ARCHIVE SUCCEEDED **` だった。コンパイルは通る。
- 署名つきの archive・export・アップロードは、下の「足りないもの」のため実行していない。

### 足りないもの（この Mac mini）

- 配布用の署名証明書（Apple Distribution）。キーチェーンにあるのは Apple Development 1 件だけ。
- プロビジョニングプロファイル。`~/Library/MobileDevice/Provisioning Profiles` が空。
- App Store Connect API キー。標準の置き場所（`~/.appstoreconnect/private_keys`、`~/.private_keys`）に無い。旧配信ツールの設定ファイルがあるが、その使い方は Secret Broker 経由が必須で、この手順では使えていない。
- Xcode に Apple ID のサインインがあるかは、確認できていない。
- 新しい証明書・キーは自動で作らない。本人が用意するか、作成を明示的に頼む。

### 進められるようになったら

1. 配信用の worktree（main）に `Config/App.xcconfig` を一時的に置く。
2. ビルド番号は App Store Connect にある最新の番号より大きくする（最新番号の確認には API キーか Xcode のアカウントが要る）。
3. `xcodebuild archive`（scheme `FELSMATA`、Release）→ export（内部配信）→ アップロード。`xcodebuild` は `-derivedDataPath` を他の作業と分ける。
4. App Store Connect で処理が VALID になったことと、内部グループに付いたことを確かめる。
5. 旧ツールの方針（内部グループの ID で確認する、グループ作成や新規テスターの招待をしない）に合わせる。

### 未決

- 旧アプリの Bundle ID・TestFlight グループを引き継ぐか（`02_open-questions.md` の 6）。この配信は、既存の Bundle ID `com.felsmata.app` にそのまま載せる前提。引き継ぎの判断は本人。

## 4. やらないこと

- 外部テスターへの配信、App Store 審査への提出。
- Supabase 本番へのマイグレーション適用（本人の指示があるときだけ）。
- secret の変更、ElevenLabs エージェントの作成・更新。
