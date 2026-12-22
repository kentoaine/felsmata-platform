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
