# felsmata-platform

FELSMATA アプリ（個人の予定とタスク）とブッチング（FELSMATA 利用者のチーム）を、1つのリポジトリで作り直すための場所。

2026-12-06 時点ではコードを置いていない。作り直しに必要なコンテキストと素材を、次のように分けて置いた。

| 層 | 場所 | 中身 |
|---|---|---|
| FELSMATA アプリ（個人・iPhone） | [apps/felsmata/](apps/felsmata/) | 資料、キャラクターの素材、モック |
| ブッチング（チーム・WEB） | [apps/butchingu/](apps/butchingu/) | 資料、アイコンとロゴの案、モック |
| 共有バックエンド | [backend/](backend/) | 2つが共有する Supabase・API・MCP の置き場所 |
| 作り直しの前提 | [docs/rebuild/](docs/rebuild/) | 目的と範囲、旧資産の地図、未決事項、最新版の言語化、構成と旧コードの扱い、移す候補の目録 |
| 事業コンテキスト | [docs/felsmata-context/](docs/felsmata-context/) | 現在の正、置き換わった前提、判断原則、ブッチングとの関係 |
| 両アプリ共通の凍結資料 | [docs/sources/](docs/sources/) | 統合要件 v1.0 と判定表（写した時点のもの） |

読む順番と各ファイルの用途は [docs/README.md](docs/README.md)、AI 向けの指示は [AGENTS.md](AGENTS.md)。

## 関連リポジトリ

| リポジトリ | 役割 |
|---|---|
| `kentoaine/FELSMATA-app` | 旧 FELSMATA アプリ（SwiftUI、Cloudflare Worker、Supabase） |
| `kentoaine/butchingu` | 旧ブッチング（SwiftUI、Cloudflare Workers） |
| `kentoaine/felsmata-design-harness` | 両アプリ共通の UI 原則・トークン・レビュー基準 |
| `kentoaine/FELSMATA` | 会社の戦略・ブランド資料。分担は [docs/company.md](docs/company.md) |
| `kentoaine/FELSMATA-lp` | 公開 LP |
