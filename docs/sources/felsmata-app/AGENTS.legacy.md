# FELSMATA app repository guidance

## Scope

- This repository contains the FELSMATA application and its product-specific documentation.
- 2026-10-31 に FELSTUNING（`kentoaine/FELSFIX-app` の `main` 84f54de）から履歴なしで分岐した。FELSTUNING は並行して存続する。引き継いだ FELSTUNING の資料は土台であり、仕様の正は `docs/product/felsmata-mvp-requirements.md`。
- **iPhone 本線フロントは SwiftUI** (`native/ios/`). バックエンドは Supabase に Cloudflare を連携する。FELSTUNING から引き継いだ Flutter 一式（`lib/`・`app/`・`android/` など）と Even G2 アプリは 2026-11-11 に削除した。必要なら `kentoaine/FELSFIX-app` の 84f54de を参照する。Worker は `apps/felsmata-worker/`、計画ロジックは `packages/felsmata-rhythm/`。
- Company strategy, brand source files, and business documents belong in `kentoaine/FELSMATA`.
- The public landing page belongs in `kentoaine/FELSMATA-lp`.

## Setup

- SwiftUI iOS: Mac で `native/ios/README.md` を参照。既存の `Config/Secrets.xcconfig` は上書きしない。
- Never commit `.env` / `Secrets.xcconfig` or credentials. Use the `*.example` templates.
- iOS Bundle ID は `com.felsmata.app`、App Group は `group.com.felsmata.app`、URL スキームは `felsmata`（2026-10-31 本人決定）。本人の決定なしに変えない。Swift のモジュール名（`PRODUCT_NAME: FELSTUNING`）と Oura の `felstuning-oura` スキームは FELSTUNING のまま。

## Validation

Worker や `packages/felsmata-rhythm` を変えたら、それぞれのディレクトリで `npm test` と型チェックを実行する。

For SwiftUI-only or documentation-only changes, check paths, Info.plist keys, and references in `docs/engineering/user-setup-checklist.md`.

## Review rules

- Treat committed secrets, credentials, private keys, or `.env` / `Secrets.xcconfig` files as blocking.
- Keep health data and other sensitive personal data out of logs and exception messages.
- Follow `docs/legal/expression-guardrails.md` for health and AI-generated wording.

## Git flow

正は `main` だけ。詳細は [docs/engineering/git-flow.md](docs/engineering/git-flow.md)。

- 作業は `origin/main` から切った短命ブランチだけ。別の feature / `cursor/*` / `codex/*` から切らない。
- 1 作業 = 1 ブランチ = 1 PR。名前は `feat|fix|docs|chore/<topic>`。寿命は同じセッション、長くても 48 時間。merge したらブランチを消す。
- 同時に生きてよい feature は最大 2 本。同じレーンの平行 PR は禁止。
- レーン: `ios-today` = `native/ios/Felstuning/Rebuild/`、`ios-other` = それ以外の `native/ios/`、`edge` = `supabase/`、`docs` = `docs/`。
- 同時に触らない: `native/ios/project.yml`、`native/ios/Felstuning/Info.plist`、`docs/engineering/user-setup-checklist.md`、この `AGENTS.md`。
- 開始時は `git fetch` → `main` を fast-forward → `gh pr list --state open`。重なる open PR があれば止まる。
- `main` へ直接 commit / push しない。指示なしに PR を merge しない。rebase で大きなコンフリクトが出たら推測で解かない。

## Reference scope

- `CLAUDE.md` はこのファイルへの案内。
- 資料の日付・対象実装を確認し、過去の仕様やセットアップ時点の未完了事項を現在の状態とみなさない。
- 検証は変更に応じて選ぶ。文書変更だけでアプリ全体のビルドや新規テスト作成を要求しない。
