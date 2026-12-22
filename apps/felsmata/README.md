# FELSMATA for iPhone and Apple Watch

[SwiftUI アプリ](ios/FELSMATA/) で予定、タスク、コンディション、通話を扱います。[Watch アプリ](ios/FELSMATAWatch/) と [共通コード](ios/Shared/) は同じプロジェクトにあります。

## 開発時の確認

通常のビルド、単体テスト、画面操作は [Grok Build の macOS VM](../../scripts/grok-qa/README.md) で行います。[QA 用の定義](ios/project.qa.yml) は通常のプロジェクトに [画面テスト](ios/FELSMATAUITests/) を追加します。Mac mini では静的検査と結果の確認を行います。

## ローカル実行を明示的に依頼された場合

`apps/felsmata/ios` で実行します。Xcode と XcodeGen が必要です。

```sh
test -f Config/App.xcconfig || cp Config/App.example.xcconfig Config/App.xcconfig
xcodegen generate
open FELSMATA.xcodeproj
```

接続先は [設定例](ios/Config/App.example.xcconfig) を参照し、手元の `Config/App.xcconfig` に指定します。接続せずに画面を確認するには Debug の起動引数に `-sampleData` を指定します。テストは Xcode の FELSMATA スキームで実行します。

プロジェクトの定義は [project.yml](ios/project.yml)、テストは [FELSMATATests](ios/FELSMATATests/) にあります。配信を伴うスクリプトは通常の確認では実行しません。
