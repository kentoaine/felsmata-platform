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

- 「AIと始める」で Claude のアプリ、Muse、Dot、Grok Bot を選ぶと、依頼文をコピーして相手のアプリを開けます。Claude Code、Codex、Grok Build は Mac のターミナルでつなぎます。画面に手順が出て、相手が最初の問いを受け取るとフクロウ猫との対話に切り替わります。✓ を押した基礎情報と、見送らずに通話へ進んだときの残りは、この iPhone に置き、「設定」の「あなたのこと」で見て消せます。「AI の利用」に同意しているあいだは、通話を始めるときに通話の相手の AI へ渡します。接続しなくても初回設定を終えられます。初回の自動着信は明示的に選ぶまでオフです。
- 答えの文に出てくる人の名前は、[NameMask](ios/FELSMATA/Introduction/NameMask.swift) が画面と声に出す前に端末の中で伏せます。読み上げにも伏せた文だけを渡します。漏れと誤りは `NameMaskTests` で確認します。
- 用件のほかの答えは、問いごとに件数だけを出し、押すと中身が開きます。用件は、対話の最後にプロジェクトごとの一覧で見せます。サーバーが受け取れる件数を超えて候補に入らなかった用件は、破線で囲んで分け、「通話で確かめる」の件数に含めません。対話の画面と「確認」のどちらから「通話で確かめる」を押しても、残りの答えを反映してから通話に進みます。`IntroductionCandidateTests` で確認します。
- 対話の進み具合は端末に残り、アプリを閉じても終了しても同じ対話に戻ります。中断後の再開と回答の反映は `IntroductionTalkTests`、読み上げの順番、消音、音声の再取得と通話との切り替えは `TalkPlaybackTests`、AI ごとのリンク、コピー文と手順は `AgentHandoffTests` で確認します。[接続先と対話の契約](../../backend/README.md#felstuning-と接続先-ai-の対話)も参照してください。
- 題名だけの追加では開始・締切とも未指定です。日付だけの締切、固定した開始の解除、週をまたぐ配分、途中の申告と今日の見送りは `QuickTaskDraftTests`、`TaskSchedulingUITests`、`TaskPlanningTests`、`ActionCheckpointTests`、`DayRepliesTests` で確認します。計画日は日本時間の午前4時に切り替わります。
- タスクを開くと締切までの行動を日別に読めます。先の時間帯は最長42日、500区間までです。欠ける日は配分の対象にしません。旧APIでは受け取れた範囲までを表示し、進捗欄のない行動に途中の申告は出しません。配分と表示は `TaskDayPlanTests.swift` と `TaskDayPlanUITests.swift` で確認します。
- 「AI の利用」に同意しているあいだは、通話を始めるときに、今日と明日の予定の題名（40件、各40字まで。終日の予定は除く）を開始時刻と一緒に渡します。計画の入力には題名を入れません。同意の版が上がると、前の版に同意した人にはアプリを開いたときに一度だけ確かめます。同意するまで基礎情報と題名は送らず、前の版で同意した範囲はそのまま使います。文面は `SettingsCopyTests`、送る項目は `CallEventTitleTests` と `CallFactTests`、確かめ直しは `AIConsentTests` で確認します。
- 予定を取得できなかった日は、明日の空きを確認済みとして通話に渡しません。計画と通話に渡す項目は `CallStartInputTests` で確認します。
- 睡眠・HRV・安静時心拍は取得元を端末で記録します。取得元が不明な旧記録を別の取得元の比較に使わないことを `MetricSourceTests` で確認します。
- 前面表示中は同じ機種、近い時間帯の HRV を比較します。直近のサンプルは端末のメモリに限り、個人の計画の一時的な調整と、共有対象になり得る日次判定を分けます。期限切れと更新の中断は `HRVSampleTests`、`ForegroundRecoveryTests`、`RecoverySyncTests` で確認します。
- Watchで録音を始める前に、サインインしたiPhoneから録音の所有者を同期します。旧形式の自動送信設定は引き継ぎません。録音開始後の許可、許可の撤回、アカウント切替、日付をまたぐ再送は `WatchCaptureBoundaryTests` と `WatchCaptureRecoveryTests` で確認します。
- タスク詳細で一歩の「AIに下準備を頼む」を開きます。対応する接続に `schedule` と `context` の両方を許可すると、時刻を決めずに依頼できます。接続先が次に読み出す方式で、依頼による自動起動はありません。未着の間は、接続を解除した後も取り消せます。依頼文のコピーは別操作です。`PreparationRequestTests`、`AgentConnectionsTests`、`AgentSettingsTests` で確認します。
- 通話で「発表の原稿は半分書いた。今日はここまで」と伝えた場合、進捗とそのタスクの当日休止をiPhoneで別々に確認します。終話時の確認と送信内容は `CallActionProgressTests`、見送った固定時刻の通知は `DeclinedReminderTests` で確認します。

## 指定グループへの内部配信

未署名の検証環境では設定例を使い、署名用の鍵や実サービスの設定を渡しません。検証したコミットと手元の配信元が一致し、iOS配下に差分がないことを確認します。配信設定ではアプリ、チーム、内部グループと登録人数を検査します。

配信処理のテストは `ios` で `python3 -m unittest discover -s scripts` と `zsh -n scripts/testflight.sh` を実行します。いずれもアップロードしません。許可された配信時には検証済みの完全なコミットIDを `FELSMATA_QA_SHA` として渡します。生成物は `.build/dd` に置きます。

通常は本人1名に限ります。現在の内部グループ2名への明示的な配信許可がある場合に限り、`python3 scripts/distribute.py "$config" --pair-fingerprint` の出力をその配信の `FELSMATA_APPROVED_PAIR` に渡します。自動配布がオフのグループを使い、アプリ、グループ、登録者2名が変わっていないかをアップロード前と割り当ての前後で確認します。中断後も同じ照合値を使います。

## 4つのタブと声かけの確認

下のタブは左から「ホーム」「コンディション」「タスク」「通話」です。設定はどのタブからでも開けます。

- 「ホーム」で全身のキャラクターを押すと「通話」に移ります。電話ボタンを押すまで通話は始まりません。キャラクターの下に今やることを1枚で示し、着信の案内、AIとの対話、確認待ちは必要なときにその下に表示します。
- [今日のタイムライン](ios/FELSMATATests/Planning/TimelineTests.swift)には予定、作業、休憩、就寝を朝から順に並べます。カードが指す行、現在時刻を含む行、次に始まる行の順で1行を選びます。候補がなければ強調しません。先の予定はその下の「これから」に表示します。
- [コンディション](ios/FELSMATATests/Health/ConditionViewTests.swift)には目安の点数と段階、1週間の推移、今日の余力を表示します。睡眠と回復の両方が欠ける日は点数と段階を出しません。余力の帯を押すと内訳、各指標の行を押すと詳細が開きます。
- 「タスク」は未着手・実施中・完了で絞り込み、開くと工程と日ごとの見込みを確認できます。絞り込みは `TaskListingTests`、先の予定は `UpcomingDayTests`、タスクの計画は `TaskPlanningTests` で確認します。
- [通話](ios/FELSMATATests/Calls/CallViewTests.swift)には前回の通話時刻、まとめ直せる通話の件数、未確認の項目数を表示します。「まとめ直す」で表示した時刻の1件を再送します。「未確認」でホームの「確認」を開きます。

### 確認待ちと短い電話

- 初回の2歩目でカレンダーを許可すると、予定のない時間に作業を置きます。電話は初めはオフで、オンにするとマイクの許可を求めます。朝と夜の電話の時刻は、あとから設定で変えられます。
- 確認待ちは「ホーム」の「確認」に集まります。質問の通知からも同じ一覧を開きます。チーム依頼の「今日は見送る」は、この端末で翌朝4時まで非表示にします。[確認待ちの順序](ios/FELSMATATests/Inbox/ConfirmationQueueTests.swift)と[タブの移動とホームの操作](ios/FELSMATATests/Today/TodayNavigationTests.swift)を確認します。
- Debug の起動引数 `-sampleData` で、接続なしに最初の計画、数字つきの代替案、前提の修正、記憶の置き換え、下準備を試せます。`-sampleData -sampleOnboarding` で呼び名からの初回を再生できます。見本のデータは架空で、再起動すると元に戻ります。`-sampleData -sampleKeep` では端末の記録と「AIと始める」の対話を残し、終了して開き直したときの続きを試せます。`-sampleData -samplePreviousConsent` では、前の版に同意した人が開いたときの確認が出ます。
- 短い電話は「ホーム」「通話」の案内や設定から有効にします。案内では「ふつう」か「控えめ」を選べます。有効にするまで着信への応答と端末の識別子は送りません。集中・休憩・一時停止のあいだは開始の通知を出さず、電話を避ける時間をサーバーに伝えます。電話がオフでも、「今日はここまで」にした作業の合意した開始はサーバーに伝えてその日の声かけを止め、「今日の候補に戻す」で元に戻します。休憩が終わるまでに声かけが来る合意した開始は、休憩の終わりまで待たせます（`WithdrawnStartTests`）。
- 行動に要るものがあるときは、行動の詳細と分け直しの確認に表示します。通話で電話を控えるよう頼むと、その日の電話は通知に替わり、「通話」から「今日は電話を再開」で戻せます。
- 通話のあとの確認では、決めた時刻、迷った時刻、候補の引き受けと見送り、手順を分けて表示します。迷った時刻は未選択です。通話で「締切は無い」と答えたものには「締切なし」と出します。「候補から外す」を選んだまま反映すると、その候補は一覧から消えます。表示と反映は `CallTaskDecisionTests` で確認します。
- 照合できなかった合意は題名つきで「確認」に残り、確かめ直す案は未選択で表示します。短い電話は切った時点で画面を閉じ、まとめは「確認」に届きます。サーバーが鳴らした短い電話は、つながって 90 秒で終わります。通知の「電話で相談」など、本人が始めた相談は時間で切りません（`ShortCallTests`）。
- `-sampleData -sampleCall reminder` で、通知から「始める」でタイマー、「今はしない」で理由と次の案を試せます。末尾を `prompts`、`duringFocus`、`recovered`、`before_event`、`action`、`at_risk`、`evening`、`decisions` に替えると、案内、集中中の別の開始、合意の確かめ直し、予定前、促し、締切、夜の確認、候補の採否と手順の確認を再生できます。

### 朝の予定を調整する

- 初期状態では無効です。iOS の Info.plist に真偽値 `FELSMATA_MORNING_TIMELINE` を設定した版で、ホームから「今日の予定を確認・調整」を開けます。サーバーは #187 の `/v1/plan/today/proposal` と `draft`、`adjust`、`approve`、`withdraw` を使います。
- **配布順（W3）**　アプリを先に配布します。既存アプリにも影響するため、対象者が全員この画面を使える版へ更新したことを確認するまで、サーバーの `MORNING_DRAFT_ENABLED` は無効のままにします。未更新者が残る環境では一括で有効にできません。
- **着手の電話（W4）**　案を作る前から画面に停止条件を表示します。仮案だけの日は、別途約束した着手の電話も止まります。確定後も承認枠の作業・工程・開始時刻と一致しない電話は止まります。承認だけで新しい電話は予約されません。閉じても確定・取り下げは行いません。
- 日本時間の午前4時が計画日の境界です。編集と承認は作成時の基準時刻で再検査します。再起動、競合、開始済みの可動枠がある場合は再計算します。工程または当日の取り下げは当日中に戻せません。端末の通知は先に抑止し、送信結果が不明な間は同じ操作を再送できます。取り下げの識別子と版、承認枠の時刻は本人・計画日別に端末に保存します。再起動後も未反映の取り下げを再送できます。機能を無効にしても取り下げた工程の通知は停止したままです。サーバーが無効な間は「利用準備中」と表示します。


### Enablement judgment — W4 (morning draft / Screen B)

`Grok Bot judgment, not owner-approved.`

- **Decision:** Option 1 — keep separately agreed start calls ringing until withdrawn.
- **Before enable:** #187 follow-up required; Screen B warning is interim only.
- Flags stay default-off (reversible).
