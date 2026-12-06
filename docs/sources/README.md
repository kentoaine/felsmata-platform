# 凍結資料の出典

2026-12-06 に旧リポジトリと作業フォルダから写した。本文は変えていない。**写した時点の資料であり、作り直しの仕様ではない。** 資料内の相対リンクとコードのパスは元のリポジトリのもので、ここでは開けない。

置き場所は3つ。両アプリにまたがる要件はこのフォルダの `requirements/`、FELSMATA アプリだけの資料は `apps/felsmata/docs/sources/`、ブッチングだけの資料は `apps/butchingu/docs/sources/`。出典はまとめてここに書く。

更新はしない。元の資料が変わっても追従しない。作り直しで決めたことは `docs/rebuild/` に書く。

## requirements/

| ファイル | 出典 | 日付 |
|---|---|---|
| `requirements-v1.0-2026-12-03.md` | Google ドキュメント「FELSTUNING 完成形・統合要件定義書 v1.0」（ID `1G7N2cyr5mNCKG8GwzX8dmS-z29VTRFvzkDyBvw8dsGM`）を取得した `~/felsmata-req/requirements-v1.md`。図のバイナリは省略 | 2026-12-03 |
| `req-coverage-2026-12-04.md` | `~/felsmata-features-run/ctx/req-coverage.md`。基準は FELSMATA-app PR #46（`9a1b570`、TestFlight 0.1.0 (47)） | 2026-12-04 |
| `feature-list-2026-12-04.md` | `~/felsmata-features-run/feature-list.md`。同じ基準 | 2026-12-04 |

どれも git 管理されていなかった資料。

## apps/felsmata/docs/sources/

`kentoaine/FELSMATA-app` のブランチ `fix/character-home-notion-task-mcp`（`9a507ad`、2026-12-05、PR #178）から。`origin/main`（`5ed1150`）より新しい。

| ファイル | 元のパス |
|---|---|
| `product/felsmata-mvp-requirements.md`（v1.4、2026-11-19） | `docs/product/` |
| `product/felsmata-product-requirements-2026-11-19.md` | `docs/product/` |
| `engineering/core-design-2026-12-04.md` | `docs/engineering/` |
| `engineering/felsmata-architecture.md` | `docs/engineering/` |
| `engineering/night-plan-2026-12-05.md` | `docs/plan/night-2026-12-05.md` |
| `apps/felsmata/mocks/ui-proposals-2026-12-04/README.md` | `docs/design/ui-proposals-2026-12-04.md`（モックの画像と一緒に置いた） |
| `AGENTS.legacy.md` | `AGENTS.md` |
| `slopguard.legacy.json` | `.slopguard.json`（旧コードのパスに結びついたルール。新しい設定の材料） |

次の3つは上のブランチになく、`~/Desktop/FELSMATA-app` の作業ツリーから写した（コミット済みかは未確認）。

| ファイル | 元のパス |
|---|---|
| `product/felsmata-core-design-2026-11-18.md` | `docs/product/` |
| `product/felsmata-butchingu-ecosystem-2026-11-16.md` | `docs/product/` |
| `engineering/felsmata-completion-tech-stack-2026-11-16.md` | `docs/engineering/` |

## apps/butchingu/docs/sources/

`kentoaine/butchingu` のブランチ `feat/felsmata-bridge`（`fb1fca0`、2026-12-05、PR #14）から。`release/0.8.0-21`（`02854b1`）を含み、`origin/main`（`8aad7e5`、2026-10-31）より新しい。

| ファイル | 元のパス |
|---|---|
| `README.md` | `README.md` |
| `team-api.md`、`team-mvp.md` | `docs/` |
| `jev-attendance-contract.md`、`sarashina-composition.md`、`resource-budget.md` | `docs/` |
| `felsmata-bridge-2026-12-05.md` | `docs/` |
| `json-contracts-README.md` | `docs/json-contracts/README.md`（スキーマ本体は写していない） |

## docs/felsmata-context/ と docs/legal/ について

この2つは凍結資料ではなく、このリポジトリで使い続ける。

- `docs/felsmata-context/`: `~/Desktop/FELSMATA-app/docs/felsmata-context/` から `履歴/` を除いて写した（`~/butchingu` の写しと同一であることを確認）。同じ内容がチャッピー履歴 Vault・FELSMATA・FELSMATA-app・butchingu にもあり、ここが5か所目になる。
- `docs/legal/expression-guardrails.md`: FELSMATA-app `9a507ad` の `docs/legal/` から。
