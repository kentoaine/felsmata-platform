# Jevによる会議参加の提案

2026-10-21 / attendance-v2 / feature schema 2

## 提供する体験

会議ごとに本人が重要度、日程変更の可否、非同期で共有できるかを選び、Jevに参加方法の提案を求める。授業・作業・移動・私用も時間を占める予定として判断材料にする。提案の対象はバックエンドが会議として分類した時間指定のbusy予定だけで、授業などを会議の辞退対象にしない。結果は本人が確認する。JevもこのAPIも予定を変更せず、Slackメッセージも送信しない。

日次の睡眠・回復の目安は、会議中の測定値ではない。会議によってストレスが生じたという因果関係を推定しない。会議後の体感は別に本人が記録する。

## 接続仕様

- 宛先はTypeSafe公式の`POST https://api.typesafe.ai/v1/systemone`に固定。
- 認証はWorkerの`TYPESAFE_API_KEY`。アプリには配布せず、ログ、API応答に含めない。
- 既定モデルは安定版`jev-1.13.0`。変更する場合は`JEV_MODEL`に検証済みのバージョンIDを指定する。移動するエイリアスは受け付けない。
- リクエストは`{model,state,questions}`。参加方法と主な判断材料を2つのChoice質問として同時に問い合わせる。
- 8秒のタイムアウト、リダイレクト拒否、応答64 KiBまで。通信失敗時にルールベースの代替結果をJevの結果として表示しない。
- 同一ユーザーの問い合わせは5分あたり10回まで。自動リトライは行わない。

仕様確認元：[HTTP API](https://docs.typesafe.ai/api)、[モデル一覧](https://docs.typesafe.ai/models)、[Confidence](https://docs.typesafe.ai/confidence)、[データの扱い](https://docs.typesafe.ai/legal)。公式モデル一覧では1.13がstable、1.14はpreviewとして記載されている。2026-10-20に本人のキーをローカル入力で受け取り、架空データで認証済みAPI応答（model `jev-1.13.0` / choice）を確認し、専用staging Workerへ登録した。実アカウントの会議に対する提案の品質は別途検証する。

## 外部に送る特徴

| 特徴 | 形式 |
| --- | --- |
| 日次キャパシティ・睡眠・回復 | ample / caution / low / unknownの区分。日次コンテキストであることを明示 |
| 会議の負荷 | 会議数、合計分数、最長連続分数 |
| 全予定の負荷 | busy予定の件数、meeting / class / focus / travel / personal / unknown別件数、分類が推定の件数、匿名busy区間の件数、重複を統合した分数・最長連続分数、基準稼働時間の密度、基準外の分数、対象会議前後の間隔・重複 |
| 終日予定 | busyの終日件数。09–18時・12–13時休憩という基準時間の空き状況を拘束するものとして扱い、24時間労働には換算しない |
| 会議の性質 | 会議分類とその確実性、時間、参加人数の区分、本人が主催者か、本人が選んだ重要度・変更可否・非同期可否 |
| 参加形式と場所 | online / in_person / hybrid / unknown、物理的な場所情報の有無。前後に隣接する時間指定busy予定との場所がsame / different / unknown / no_adjacent_eventか |
| 移動の確認 | 隣接予定と会議の両方が対面かつ場所が明示され、場所が異なる場合だけ確認材料にする。異なる場所かつ15分未満の間隔はreview_needed。距離・交通手段・所要時間・到達可否は推測しない |
| 最近の本人の体感 | 14日以内・最大30件の件数と、relaxed / neutral / strainedの分布 |

健康の実測値・生サンプル、予定名・本文・日時、場所名・住所・会議URL、参加者名・メールアドレス、ユーザーID・チームID、振り返りのタグ・自由記述は送信しない。場所の文字列はWorker内だけで比較し、外部には上記の区分だけを送る。オンラインURLだけのlocationは物理的な場所として数えない。hybridは本人が対面で参加する証拠にならない。基準時間帯の密度は本人が設定した勤務時間ではなく表示用の規約であり、勤務時間外のbusy分数も別に渡す。

タイトル・カレンダー名・参加人数から推定した分類は`inferred`、本人またはproviderの明示分類は`confirmed`。unknownを確定情報に置き換えず、busy=falseの予定は負荷・間隔・競合の計算に加えない。匿名busy区間も空き状況に加えるが、場所を推測しない。

会議の最長連続分数と全busyの最長連続分数は別に算出する。どちらも15分未満の間隔はひと続きとして扱い、その間隔を含む長さを連続分数とする。合計busy分数・合計会議分数には空き時間を含めず、重複も二重計上しない。匿名busy区間は複数の予定を表す可能性があるため、予定の件数・種別件数に混ぜず別の件数で渡す。

日次区分も個人に関する情報であるため、送信項目とTypeSafeへの送信をアプリ上に表示し、初期状態は未許可とする。v2で授業・作業・参加形式・場所区分を追加したため、v1の許可は引き継がない。有効な許可revisionは`attendance-v2:`で始まる。許可を有効化するPUTには`policy_version:"attendance-v2"`が必須で、古い画面から`{enabled:true}`だけを送っても`decision_policy_changed`で拒否する。無効化はversionなしでも可能。

許可は本人が撤回でき、180日で再確認する。撤回・再許可でrevisionを更新し、古い提案を削除する。送信開始後の撤回で送信済みのデータを取り戻すことはできないが、処理中の応答は保存・表示しない。TypeSafeのゼロ保持契約が存在するとは仮定しない。

## 戻り値とアプリ側の検証

`decision`は`attend / defer / async / decline / abstain`。`reason_codes`は固定の選択肢、`confidence`はChoiceの確かさ。TypeSafeの確かさは選択肢の確率分布から算出される値であり、このアプリの正解率ではない。

Workerは全選択肢の確率が存在すること、合計が1に近いこと、最大確率と選択値が一致すること、公式の計算式とconfidenceが一致することを検証する。未知の列挙値やモデルIDは拒否する。

以下では`abstain`にする。別の参加方法を勝手に生成しない。

- confidenceが0.75未満。
- 変更不可の会議をdefer、非同期不可の会議をasyncと判断した場合。
- 必須・重要な会議、または本人が主催する会議をdeclineと判断した場合。
- 時間が重複している会議をattendと判断した場合。
- Jev自身がabstainを選んだ場合。

理由も実際の入力に裏付けられたもののみ表示する。裏付けがない理由、または理由のconfidenceが0.75未満の場合は`insufficient_context`に置き換える。

| 理由コード | Workerが確認する条件 |
| --- | --- |
| `event_priority` | 本人がessentialまたはimportantを選択 |
| `recovery_margin` | 日次睡眠または回復区分がcaution / low |
| `schedule_density` | 重複、会議240分以上、連続会議120分以上、前後15分未満のいずれか |
| `calendar_load` | 重複、全busy240分以上、基準時間の密度75%以上、全busy連続120分以上、前後15分未満のいずれか |
| `participation_mode` | 記録上のonline / in_person区分。オンラインでも非同期可とは推測しない |
| `venue_transition` | 前後どちらかで、両方が対面・物理的な場所が明示され、場所区分がdifferent |
| `recent_feedback` | 体感3件以上、過半数がstrained |
| `async_suitable` | 本人がasync_possibleを許可 |
| `insufficient_context` | 特定の判断材料を示さない |

数値の0.75は保守的な初期しきい値であり、実利用に対する検証済みの正解率を示さない。全結果で`requires_confirmation=true`、`calendar_modified=false`。

本人が選択したカレンダーが最新であること、対象が当日の未来の会議であること、睡眠または回復の実データに基づく基準があることを送信前に検証する。データ不足時は`insufficient_data`とし、欠損値を中間値・満点で埋めない。

送信前・応答後・保存後に、本人のデータ世代と許可revisionを検証する。応答後に会議や特徴が変化した場合は提案を破棄する。周辺予定・参加形式・場所・分類・busy・終日予定・匿名busy区間のrevisionもWorker内のハッシュで照合し、区分や丸め値が同じまま変化した場合も古い提案を表示しない。ハッシュも外部には送信しない。提案は5分で失効し、再表示時にも入力・会議・許可を検証する。

## API

| Method / path | 入出力 |
| --- | --- |
| GET `/v1/decisions/config` | 接続設定の有無、許可状態、送信・除外項目、モデル・ポリシー・しきい値 |
| PUT `/v1/decisions/consent` | `{enabled:boolean,policy_version?}` → 更新したconfig。enabled=trueでは`attendance-v2`必須 |
| POST `/v1/decisions` | `{event_id,priority,flexibility,async_possible}` → 提案。クライアントの生理データや実行命令は受け付けない |
| GET `/v1/decisions/:id` | 所有者・期限・会議・特徴・許可を再検証した提案 |
| GET `/v1/reflections` | 本人の30日以内の体感記録。最大100件 |
| PUT `/v1/reflections/:eventId` | `{mood,tags}`。終了済みの本人の会議、7日以内、タグ最大3個 |
| DELETE `/v1/reflections/:eventId` | 本人の体感記録を削除 |

提案のstatusは`ready / needs_consent / needs_configuration / insufficient_data / provider_unavailable / abstained`。成功していない接続や判断を成功表示しない。`id`、`confidence`、`model`、`expires_at`は未実行時null。

振り返りはrelaxed / neutral / strainedと固定タグのみ。タグは`clear_agenda / good_pace / safe_atmosphere / useful_outcome / unclear_goal / too_long / too_many_people / no_break`。重複、4個以上、自由入力は拒否する。気持ちを健康測定値として取り扱わない。

体感記録と判断payloadは所有者をAADに含めて暗号化する。振り返りは30日、提案は5分で保持期間を終える。クラウドデータ削除・アカウント削除の既存経路から新規テーブルも削除する。チーム・Slackに体感やJev提案を公開するAPIは追加しない。

既存のSlack相談経路も会議限定に統一する。授業などへの変更が下書き後・承認後・DMを開く間に起きた場合、投稿直前の再確認で停止する。参加人数だけでは会議と見なさない。振り返りも同じ分類条件と本人の選択カレンダーを確認し、暗号化後の保存条件にも分類・タイトル・カレンダーの一致を含める。相談の候補日時は、匿名busyだけでなく授業・作業を含むbusy予定にも衝突しないことを確認する。これらの経路でJevの提案だけを根拠に送信することはない。

## 検証と次の段階

D1上で、所有者境界、世代変更・消去との競合、許可撤回、保持期限、古いカレンダー・不足する基準、入力の最小化、Jev応答の不正値、通信失敗、アプリ側の参加条件を検証する。実接続の成立、端末からの送信許可、提案の品質、TestFlightでの利用可否はそれぞれ別に確認する。

条件付きの自律調整は、この版の対象外。導入には、実データでの提案品質の評価、本人が定めた操作・相手・時間帯・重要度の範囲、主催権限、最新の予定との照合、冪等性、通知・取り消し、実行監査を定義してから別の実行経路を追加する。
