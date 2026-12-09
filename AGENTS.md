# felsmata-platform repository guidance

FELSMATA アプリ（個人）とブッチング（チーム）を作り直すためのリポジトリ。2026-12-06 作成。いまはコードがなく、作り直しに必要なコンテキストだけを置いている。

## 最初に読むもの

1. [docs/rebuild/00_brief.md](docs/rebuild/00_brief.md) — 作り直しの前提と、まだ決まっていないこと
2. [docs/felsmata-context/00_要約.md](docs/felsmata-context/00_要約.md) — 事業の現在の正（基準日 2026-11-18）
3. [docs/rebuild/03_current-understanding.md](docs/rebuild/03_current-understanding.md) — 資料から読み取った最新の内容。本人の確認前で、E の論点は未決
4. 作業に関係する1ファイルだけを [docs/README.md](docs/README.md) の表から選ぶ

## 置き場所

- `apps/felsmata/` — FELSMATA アプリ（個人・iPhone）。予定とタスク、自分のコンディション、通話
- `apps/butchingu/` — ブッチング（チーム・WEB）。メンバーのコンディション、チームのタスクと割り当て、会議の調整
- `backend/` — 2つが共有する土台（Supabase、API、MCP）
- `docs/` — 両アプリにまたがるもの（作り直しの前提、事業コンテキスト、共通の要件、表現の境界）
- 会社の資料（Vision、ブランド、ピッチ、インタビュー）はここに置かない。`kentoaine/FELSMATA` にある。分担は [docs/company.md](docs/company.md)

`docs/sources/` と `apps/*/docs/sources/` は旧リポジトリから写した凍結資料で、合計 500KB を超える。全部を読まない。見出しを Grep して該当する節だけ開く。

## 旧コードの扱い

旧リポジトリのコードは選んで使う。丸ごと持ち込まない。移すのは [docs/rebuild/05_legacy-reuse.md](docs/rebuild/05_legacy-reuse.md) の目録にある機能を、1機能1PRで、テストと一緒に。ルールの全文は [docs/rebuild/04_structure.md](docs/rebuild/04_structure.md)。アプリどうしは直接つながず `backend/` を通す。健康の実測値を WEB と API の応答に出さない。

iOS から API に送る UUID は `APIClient` が小文字にそろえる。呼び出し側での小文字化は不要。

## 正の順序

1. 本人（鹿角謙人）の最新の発言
2. `docs/rebuild/`（このリポジトリで決めたこと）
3. `docs/felsmata-context/00_要約.md` と `01_現在の正`
4. 凍結資料（`docs/sources/`、`apps/*/docs/sources/`。写した時点の資料。日付の新しいものを優先）

食い違いを見つけたら、どちらが新しいかを示して本人に確認する。推測で埋めない。

## 守ること

- [docs/rebuild/02_open-questions.md](docs/rebuild/02_open-questions.md) の未決事項を自分で決めない。技術構成の残り（WEB の作り方、API の置き場所、計画ロジックの仕組み）と、どの旧コードを移すかも未決に含まれる。
- 旧リポジトリ（`kentoaine/FELSMATA-app`、`kentoaine/butchingu`）と、その本番環境（Worker、Supabase、TestFlight）は、本人の指示なしに変更しない。場所は [docs/rebuild/01_legacy-map.md](docs/rebuild/01_legacy-map.md)。
- 健康に関わる文言は [docs/legal/expression-guardrails.md](docs/legal/expression-guardrails.md) に従う。診断・治療・効果を断定しない。
- UI は `kentoaine/felsmata-design-harness`（ローカルは `~/felsmata-design-harness`）の `AGENTS.md` を読んでから触る。
- APIキー・トークンは secret-broker 経由で扱い、秘密値の入ったファイルをコミットしない。
- チームメンバーやインタビュー協力者の名前と生活・健康の情報が凍結資料に含まれる。新しく書く文書には名前を出さず「最初の利用者」と書く。外部に出す文書へ写さない。
- `main` への直接 push、PR のマージ、本番デプロイ、TestFlight 配信は本人の指示があるときだけ行う。
- 終了前に `slopguard check --worktree` を通す。

## 表記

FELSMATA（会社・ブランド・個人向けアプリの表示名）、FELSTUNING（個人向けプロダクトの旧名・並行する旧アプリ）、ブッチング（リポジトリ名は `butchingu`）、ETSUZAN。ゆれは [docs/felsmata-context/06_用語と表記ゆれ.md](docs/felsmata-context/06_用語と表記ゆれ.md)。
