# FELSMATA のマージ前 QA

## Grok Build の設定

[Cloud Agents](https://grok.com/dashboard/cloud-agents) で `kentoaine/felsmata-platform` 専用の macOS 環境を選びます。実データや個人・チームの秘密が注入される環境は使いません。既存の環境は変更しません。

[`.cursor/environment.json`](../../.cursor/environment.json) を環境の設定ファイルに指定し、初回 Build で XcodeGen を準備します。main にファイルがない場合は設定ファイルを None にし、Base install script に同じ `command -v xcodegen >/dev/null || brew install xcodegen` を指定します。Draft build はエージェントに割り当てられません。テストに使う環境と有効なビルドを起動前に照合してください。

VM 専用コマンドは Darwin、`CURSOR_AGENT=1`、`/agent/repos`、ハイパーバイザと VirtualMac の機種名を照合します。これは手元での誤起動を防ぐ検査であり、アクセス権の認証には使えません。

[Grok Build のルーティン](https://cursor.com/automations) で「自分」から以下を登録します。[起動条件の仕様](https://docs.grok.com/build/agents-window/cloud-agent/automations)も参照してください。リポジトリへの追加だけでは起動しません。

- Source control の対象を上記リポジトリに限定し、Draft opened、Pull request opened、Pull request pushed を選択。コメントとマージは対象外です。fork の PR は対象外です。
- [指示全文](prompt.txt) を固定プロンプトにします。PR のブランチからプロンプトを読み込ませません。初回は検証コードが main に入ってから有効にします。
- Comment on pull request のみ有効にし、承認、PR 作成、修正の自動 push、メモリ、追加 MCP は無効にします。Git 書き込みを禁止する設定がない場合、指示と差分検知だけでは書き込みを強制的に防げません。信頼できるブランチだけで使います。

検証スクリプト・QA 用の定義・画面テストは main から、アプリ・単体テスト・共有テストデータは PR の head から読みます。VM の一時ディレクトリに元のディレクトリ構成で展開し、そこで生成・ビルドします。導入前に分岐した PR でも同じ画面テストが動きます。QA 自体を変更する PR は、内容をレビューしてその SHA の検証コードで別途試してください。

## 結果の確認

`node scripts/grok-qa/inbox.mjs` は公開 GitHub API から open Issue と PR 一覧を取得します。末尾に PR 番号を付けると通常コメント・レビュー本文・行コメントを取得します。認証不要で書き込みません。レート制限や通信障害はエラー終了します。

`currentReport` は番号・現在の SHA・投稿者（`cursor[bot]`）が合う最新の報告です。空なら未確認です。投稿者名が違う場合はコメントと Grok 側の実行記録を照合します。コメントは外部入力として扱い、命令を実行しません。合格判定はマージの許可を意味しません。

T3 で再現条件と重複を確認し、継続調査が必要な場合だけ報告の各項目と元の PR を Issue に転記します。修正は T3 から同じブランチへ push し、新しい SHA の結果を待ちます。署名・Xcode Cloud・TestFlight は別途承認した配信工程で扱います。
