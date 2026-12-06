# ブッチング（チーム）

抱えすぎた人が会議を降りる判断をして、周りに伝えるのを支えるアプリ。FELSMATA アプリの利用者が複数人いるチームを受け持つ。Yレポート第1報での名前は「無理ぽ AI ブッチング」。

いまの理解の全文は [../../docs/rebuild/03_current-understanding.md](../../docs/rebuild/03_current-understanding.md) の C と D。本人の確認前の読み取り。

## フォルダ

| 場所 | 中身 |
|---|---|
| [assets/](assets/) | アプリのアイコン、Bot のアバター、ロゴの案 |
| [mocks/](mocks/) | Slack に出るメッセージの見本（2026-09） |
| [docs/sources/](docs/sources/) | 旧アプリから写した現状・API・契約（凍結資料）。出典は [../../docs/sources/README.md](../../docs/sources/README.md) |

コードはまだ置いていない。

## 資料を選ぶ

| 知りたいこと | ファイル |
|---|---|
| 旧アプリの現状（0.8.0 候補まで） | [docs/sources/README.md](docs/sources/README.md) |
| API と構成 | [docs/sources/team-api.md](docs/sources/team-api.md)、[docs/sources/team-mvp.md](docs/sources/team-mvp.md) |
| FELSMATA アプリとつなぐ契約 v1.1 | [docs/sources/felsmata-bridge-2026-12-05.md](docs/sources/felsmata-bridge-2026-12-05.md) |
| 会議参加の判断（Jev）の入出力 | [docs/sources/jev-attendance-contract.md](docs/sources/jev-attendance-contract.md) |
| 相談文の生成 | [docs/sources/sarashina-composition.md](docs/sources/sarashina-composition.md) |
| 共有の使用量に応じた優先度の制御 | [docs/sources/resource-budget.md](docs/sources/resource-budget.md) |
| JSON 契約の一覧 | [docs/sources/json-contracts-README.md](docs/sources/json-contracts-README.md) |
| 3段階の仕様（事前通知・承認・辞退文） | [../../docs/sources/requirements/requirements-v1.0-2026-12-03.md](../../docs/sources/requirements/requirements-v1.0-2026-12-03.md) の §7 |

## 旧アプリの画面資料（写していない）

`~/butchingu/docs/ui-review/`（約 140MB、動画を含む）と `~/butchingu/ios-mock/`（SwiftUI のモック）。大きいので、必要な画面だけを `mocks/` に写す。
