# FELSMATA アプリ（個人・iPhone）

講義・会議・友人との予定は動かさず、空き時間のどこでどのタスクをやるかを決めるアプリ。締切から逆算して少しずつ配り、就寝時刻を守れる計画にする。Yレポート第1報と統合要件 v1.0 での名前は FELSTUNING。

自分のコンディション（Apple ヘルスケアなど）もここが受け持つ。旧ブッチングの iPhone アプリにあった分は、こちらに組み込む。〔決定 2026-12-06〕 握るのはタスクとコンディションで、作業の支援は MCP の先の外部 AI に任せる。

いまの理解の全文は [../../docs/rebuild/03_current-understanding.md](../../docs/rebuild/03_current-understanding.md) の B。本人の確認前の読み取り。

## フォルダ

| 場所 | 中身 |
|---|---|
| [assets/](assets/) | キャラクターの画像（全身 20、顔 10）、アプリのアイコン |
| [mocks/](mocks/) | UI 提案のモック（2026-12-04、A1〜A4・B1〜B3）と本人のフィードバック |
| [docs/sources/](docs/sources/) | 旧アプリから写した要件・設計（凍結資料）。出典は [../../docs/sources/README.md](../../docs/sources/README.md) |

| [ios/](ios/) | アプリ本体（iPhone と Apple Watch、SwiftUI）。下の「アプリを動かす」を参照 |

構成と旧コードの扱いは [../../docs/rebuild/04_structure.md](../../docs/rebuild/04_structure.md)、移す候補は [../../docs/rebuild/05_legacy-reuse.md](../../docs/rebuild/05_legacy-reuse.md) の A。

## アプリを動かす

```bash
cd apps/felsmata/ios
cp Config/App.example.xcconfig Config/App.xcconfig   # 接続先を書く。Git には入らない
xcodegen generate
open FELSMATA.xcodeproj
```

- サーバーなしで画面を見るときは、起動引数に `-sampleData` を付ける（Debug だけ）。
- テストは scheme `FELSMATA` の Test。計算（余裕の目安、睡眠のまとめ、着信の予定、取り込み、記憶の検索）と、代役のサーバーにつないだ読み込みを確かめる。
- TestFlight は `ios/scripts/testflight.sh`。朝の手順は [../../docs/rebuild/06_morning-checklist.md](../../docs/rebuild/06_morning-checklist.md)。
- 健康の数値、通話の文字起こし、覚えたこと、電話に出たかどうかは端末の中（SQLite）にだけ置く。サーバーに送るのは余裕の目安の点数と、通話の要約・反映した項目。

## 資料を選ぶ

| 知りたいこと | ファイル |
|---|---|
| コアと設計の信念（本人の言葉、11-18） | [docs/sources/product/felsmata-core-design-2026-11-18.md](docs/sources/product/felsmata-core-design-2026-11-18.md) |
| 旧アプリの MVP 要件 v1.4 | [docs/sources/product/felsmata-mvp-requirements.md](docs/sources/product/felsmata-mvp-requirements.md) |
| 完成形と個人向け MVP の選定（11-19） | [docs/sources/product/felsmata-product-requirements-2026-11-19.md](docs/sources/product/felsmata-product-requirements-2026-11-19.md) |
| ブッチングとの最終形と共通基盤（11-16） | [docs/sources/product/felsmata-butchingu-ecosystem-2026-11-16.md](docs/sources/product/felsmata-butchingu-ecosystem-2026-11-16.md) |
| 計画ロジック（睡眠と余暇を守る配分、破綻検知） | [docs/sources/engineering/core-design-2026-12-04.md](docs/sources/engineering/core-design-2026-12-04.md) |
| 旧アプリの構成 | [docs/sources/engineering/felsmata-architecture.md](docs/sources/engineering/felsmata-architecture.md) |
| 技術選定（通話、集中、端末の制約） | [docs/sources/engineering/felsmata-completion-tech-stack-2026-11-16.md](docs/sources/engineering/felsmata-completion-tech-stack-2026-11-16.md) |
| 5タブへの作り直し計画（12-04 夜） | [docs/sources/engineering/night-plan-2026-12-05.md](docs/sources/engineering/night-plan-2026-12-05.md) |
| 両アプリを通した要件（301 項目） | [../../docs/sources/requirements/](../../docs/sources/requirements/) |
