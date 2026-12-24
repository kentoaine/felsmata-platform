# FELSMATA for iPhone and Apple Watch

[SwiftUI アプリ](ios/FELSMATA/) で予定、タスク、コンディション、通話を扱います。[Watch アプリ](ios/FELSMATAWatch/)、[共有シートの拡張](ios/FELSMATAShare/)、[共通コード](ios/Shared/) は同じプロジェクトにあります。拡張は受け取った文章を端末の受け箱に置くだけで、通信はアプリが行います。

## 開発用の準備

`apps/felsmata/ios` で実行します。Xcode と XcodeGen が必要です。

```sh
test -f Config/App.xcconfig || cp Config/App.example.xcconfig Config/App.xcconfig
xcodegen generate
open FELSMATA.xcodeproj
```

接続先は [設定例](ios/Config/App.example.xcconfig) を参照し、手元の `Config/App.xcconfig` に指定します。接続せずに画面を確認するには Debug の起動引数に `-sampleData` を指定します。テストは Xcode の FELSMATA スキームで実行します。

プロジェクトの定義は [project.yml](ios/project.yml)、テストは [FELSMATATests](ios/FELSMATATests/) にあります。配信を伴うスクリプトは通常の確認では実行しません。

## 計画と取り込みの確認

- 題名だけの追加では開始・締切とも未指定です。日付だけの締切、固定した開始の解除、週をまたぐ配分、途中の申告と今日の見送りは `QuickTaskDraftTests`、`TaskSchedulingUITests`、`TaskHorizonTests`、`ActionCheckpointTests`、`DayRepliesTests` で確認します。計画日は日本時間の午前4時に切り替わります。
- 先の時間帯は最長42日、500区間までです。欠ける日は配分の対象にしません。旧APIでは受け取れた範囲までを表示し、進捗欄のない行動に途中の申告は出しません。
- 睡眠・HRV・安静時心拍は取得元を端末で記録します。取得元が不明な旧記録を別の取得元の比較に使わないことを `MetricSourceTests` で確認します。
- Watchで録音を始める前に、サインインしたiPhoneから録音の所有者を同期します。旧形式の自動送信設定は引き継ぎません。録音開始後の許可、許可の撤回、アカウント切替、日付をまたぐ再送は `WatchCaptureBoundaryTests` と `WatchCaptureRecoveryTests` で確認します。
- タスク詳細で一歩の「AIに下準備を頼む」を開きます。接続先に `schedule` と `context` の両方が必要です。コピー操作は依頼や保存の完了に数えません。接続と依頼文は `AgentConnectionsTests` と `AgentSettingsTests` で確認します。

## 本人向けの内部配信

未署名の検証環境では設定例を使い、署名用の鍵や実サービスの設定を渡しません。検証したコミットと手元の配信元が一致し、iOS配下に差分がないことを確認します。配信設定ではアプリ、チーム、内部グループと登録人数を検査します。

配信処理のテストは `ios` で `python3 -m unittest discover -s scripts` と `zsh -n scripts/testflight.sh` を実行します。いずれもアップロードしません。許可された配信時には検証済みの完全なコミットIDを `FELSMATA_QA_SHA` として渡します。生成物は `.build/dd` に置きます。
