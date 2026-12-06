# FELSTUNING プロトタイプ・iOS 版（2026-12-06）

[../prototype-2026-12-06/](../prototype-2026-12-06/) の HTML プロトタイプを、本人の指示「モックは iOS で組んで」を受けて SwiftUI で組み直したもの。画面の構成、フィードバックの原文と反映の対応は HTML 版の README にある。

モックであり、アプリ本体のコードではない。通信・ヘルスケア・通話・通知の制限はつないでおらず、数値・予定・通話の台詞はすべて見本。本体へは持ち込まない（[../../../../docs/rebuild/04_structure.md](../../../../docs/rebuild/04_structure.md)）。

## 動かし方

`FelstuningMock.xcodeproj` を Xcode で開き、iPhone のシミュレータで実行する。iOS 17 以上。

プロジェクトは `project.yml` から XcodeGen で作っている。ファイルを足したら `xcodegen generate` で作り直す。

## 中身

| ファイル | 中身 |
|---|---|
| `App.swift` | 4タブ（ホーム・コンディション・タスク・通話）と、集中タイマー・設定の出し方 |
| `Store.swift` | 見本のタスク・Inbox・時間割と、その操作 |
| `Theme.swift` | 色と共通の部品 |
| `HomeView.swift` | キャラクター、いまやる1つ、今日の時間割 |
| `FocusView.swift` | 集中タイマー。通知オフと SNS 制限のしるし |
| `ConditionView.swift` | 今日の余裕のゲージ、1週間、内訳 |
| `TasksView.swift` | Inbox、タスクの展開、サブタスク、区分の切り替え、追加 |
| `CallView.swift` | 発信、通話中の字幕、通話後の確認 |
| `SettingsView.swift` | 設定のシート |
| `Assets.xcassets` | キャラクター（`../../assets/character/` の縮小版）とアイコン |

## 確認したこと

2026-12-06、iPhone 18 Pro のシミュレータ（iOS 27.0）でビルドし、4タブ、タスクの展開、集中タイマー、通話から確認・反映までを操作した。実機、最大の文字サイズ、VoiceOver では見ていない。
