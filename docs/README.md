# 資料の地図

知りたいことから、開くファイルを1つ選ぶ。

## 作り直しそのもの

| 知りたいこと | ファイル |
|---|---|
| なぜ・何を作り直すか、決まっていること | [rebuild/00_brief.md](rebuild/00_brief.md) |
| 旧コード・ブランチ・本番環境・配信の現状 | [rebuild/01_legacy-map.md](rebuild/01_legacy-map.md) |
| 決めてほしいこと | [rebuild/02_open-questions.md](rebuild/02_open-questions.md) |
| 資料から読み取った「いまの FELSMATA」と、認識がずれていそうな点 | [rebuild/03_current-understanding.md](rebuild/03_current-understanding.md) |
| 会社のリポジトリとアプリ別フォルダの分担 | [company.md](company.md) |
| リポジトリの構成、境界、旧コードを汚さずに使うルール | [rebuild/04_structure.md](rebuild/04_structure.md) |
| 旧コードのうち移す候補（機能・パス・規模） | [rebuild/05_legacy-reuse.md](rebuild/05_legacy-reuse.md) |

## アプリ別

| アプリ | 入口 | 素材 | モック |
|---|---|---|---|
| FELSMATA アプリ（個人・iPhone） | [../apps/felsmata/README.md](../apps/felsmata/README.md) | [キャラクター、アイコン](../apps/felsmata/assets/README.md) | [UI 提案 12-04](../apps/felsmata/mocks/README.md) |
| ブッチング（チーム・WEB） | [../apps/butchingu/README.md](../apps/butchingu/README.md) | [アイコン、ロゴの案](../apps/butchingu/assets/README.md) | [Slack の見本](../apps/butchingu/mocks/README.md) |

## 事業と考え方

| 知りたいこと | ファイル |
|---|---|
| 現在の正を1枚で | [felsmata-context/00_要約.md](felsmata-context/00_要約.md) |
| 使ってはいけない古い前提 | [felsmata-context/03_置き換わった前提.md](felsmata-context/03_置き換わった前提.md) |
| 判断原則と設計の信念 | [felsmata-context/04_考え方と判断原則.md](felsmata-context/04_考え方と判断原則.md) |
| 個人とチームの受け持ち | [felsmata-context/05_ブッチングとの関係.md](felsmata-context/05_ブッチングとの関係.md) |
| 健康に関わる表現の境界 | [legal/expression-guardrails.md](legal/expression-guardrails.md) |

`felsmata-context/` の基準日は 2026-11-18。それ以降（Yレポート第1報 11-29、統合要件 v1.0 12-03、5タブ構成とキャラクター主体のホーム 12-04〜05）は未反映で、下の凍結資料が新しい。

## 要件と設計（凍結資料）

出典と写した時点は [sources/README.md](sources/README.md)。両アプリにまたがる要件は `docs/sources/requirements/`、片方だけの資料は `apps/<アプリ>/docs/sources/` にある。

| 知りたいこと | ファイル |
|---|---|
| 2プロダクトを通した完成形の要件（301項目） | [sources/requirements/requirements-v1.0-2026-12-03.md](sources/requirements/requirements-v1.0-2026-12-03.md) |
| 要件ごとの旧実装の状態（実装済み107／一部97／未実装97） | [sources/requirements/req-coverage-2026-12-04.md](sources/requirements/req-coverage-2026-12-04.md) |
| 機能一覧と、UI への本人のフィードバック | [sources/requirements/feature-list-2026-12-04.md](sources/requirements/feature-list-2026-12-04.md) |
| FELSMATA のコアと設計の信念（本人の言葉） | [../apps/felsmata/docs/sources/product/felsmata-core-design-2026-11-18.md](../apps/felsmata/docs/sources/product/felsmata-core-design-2026-11-18.md) |
| 2プロダクトの最終形と共通基盤 | [../apps/felsmata/docs/sources/product/felsmata-butchingu-ecosystem-2026-11-16.md](../apps/felsmata/docs/sources/product/felsmata-butchingu-ecosystem-2026-11-16.md) |
| 旧アプリの MVP 要件 v1.4 | [../apps/felsmata/docs/sources/product/felsmata-mvp-requirements.md](../apps/felsmata/docs/sources/product/felsmata-mvp-requirements.md) |
| 完成形と個人向け MVP の選定 | [../apps/felsmata/docs/sources/product/felsmata-product-requirements-2026-11-19.md](../apps/felsmata/docs/sources/product/felsmata-product-requirements-2026-11-19.md) |
| 計画ロジック（睡眠と余暇を守る配分、破綻検知） | [../apps/felsmata/docs/sources/engineering/core-design-2026-12-04.md](../apps/felsmata/docs/sources/engineering/core-design-2026-12-04.md) |
| 旧アプリの構成 | [../apps/felsmata/docs/sources/engineering/felsmata-architecture.md](../apps/felsmata/docs/sources/engineering/felsmata-architecture.md) |
| 技術選定（通話、集中、端末の制約） | [../apps/felsmata/docs/sources/engineering/felsmata-completion-tech-stack-2026-11-16.md](../apps/felsmata/docs/sources/engineering/felsmata-completion-tech-stack-2026-11-16.md) |
| 5タブへの作り直し計画（12-04 夜） | [../apps/felsmata/docs/sources/engineering/night-plan-2026-12-05.md](../apps/felsmata/docs/sources/engineering/night-plan-2026-12-05.md) |
| UI 提案 A1〜A4・B1〜B3 | [../apps/felsmata/mocks/ui-proposals-2026-12-04/README.md](../apps/felsmata/mocks/ui-proposals-2026-12-04/README.md) |
| ブッチングの現状（0.8.0 候補） | [../apps/butchingu/docs/sources/README.md](../apps/butchingu/docs/sources/README.md) |
| ブッチングの API と構成 | [../apps/butchingu/docs/sources/team-api.md](../apps/butchingu/docs/sources/team-api.md)、[../apps/butchingu/docs/sources/team-mvp.md](../apps/butchingu/docs/sources/team-mvp.md) |
| FELSMATA とブッチングをつなぐ契約 v1.1 | [../apps/butchingu/docs/sources/felsmata-bridge-2026-12-05.md](../apps/butchingu/docs/sources/felsmata-bridge-2026-12-05.md) |
| ブッチングの会議参加の判断（Jev）と相談文の生成 | [../apps/butchingu/docs/sources/jev-attendance-contract.md](../apps/butchingu/docs/sources/jev-attendance-contract.md)、[../apps/butchingu/docs/sources/sarashina-composition.md](../apps/butchingu/docs/sources/sarashina-composition.md) |

## このリポジトリの外にあるもの

| 中身 | 場所 |
|---|---|
| UI 原則・トークン・部品規約・本人の UI フィードバック記録 | `~/felsmata-design-harness`（`kentoaine/felsmata-design-harness`） |
| ブランドルール | `~/FELSMATA/docs/design/ブランドルール/FELSMATA_tonemanner.md` |
| Yレポート第1報（2026-11-29、事業方針の一次資料） | `~/Desktop/FELSMATA-app/最終版_Yレポート_第1報.pdf` |
| 他のエージェントへの依頼書と実装レポート | `~/felsmata-briefs` |
| ChatGPT 会話の生ログ（約 8MB） | `~/Desktop/FELSMATA-app/docs/felsmata-context/履歴/`。本人が会話を指定したときだけ開く |
