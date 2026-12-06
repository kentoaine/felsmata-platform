# Sarashinaで相談文を作成する

2026-11-01確認。文章作成の既定モデルをSB Intuitionsの`Sarashina3 mini`にしていました（2026-11-26に後継の`sarashina3.2-mini-thinking`へ変更。下記「思考モデルへの切替」）。`COMPOSITION_PROVIDER`未指定または`sarashina`の場合に使い、OpenAIは`openai`を明示した場合だけ使います。Jevによる参加検討・根拠の適格性判定は既存のままです。旧モデルの導入時に配信した版はiOS 0.5.0 (17)です。0.8.0のモデル切替は、本人用stagingでの実測と内部配信を控えています。[配信と検証の記録](release-0.5.0-17.md)を参照してください。

## 接続と同意

| 設定 | 値 |
| --- | --- |
| `COMPOSITION_PROVIDER` | `sarashina`（未指定時も同じ） |
| `SARASHINA_MODEL` | `sarashina3.2-mini-thinking`（省略時の既定値。提供終了予定の`sarashina3-mini`を指定しても後継へ寄せ、`composition_model_redirected`をログに出す） |
| Worker Secret | `SARASHINA_API_KEY` |
| 固定送信先 | `https://api.sarashina.ai/v1/chat/completions` |
| 同意ポリシー | `composition-sarashina-v1` |

APIキーはiOSやGitに含めません。OpenAIのキーは流用せず、失敗時も他のAIに転送しません。OpenAIへの既存同意ではSarashinaへ送信できません。未指定の既定値が変わる場合も、新しいiOS画面で送信先・送信項目・保持条件を表示し、その内容を確認した本人が許可します。切替前の送信待ちAI下書きも同意の不一致で停止します。稼働環境に`COMPOSITION_PROVIDER=openai`が残っている場合は、その明示設定の変更も必要です。

現在の文章生成では、適格と判定した健康・予定・振り返りの集計と基準値を送ります。生サンプル、氏名、会議名、日時、ユーザーID、自由記述は送りません。会議名は検証後にWorker内で差し込みます。相談相手に送る文には健康数値を自動で含めません。

## 無料キーでの接続確認

リポジトリルートで次を実行します。APIキーの入力は画面・シェル履歴に表示せず、ファイル保存もしません。送信するのはスクリプト内の架空の予定負荷だけで、健康データや実際の予定は読みません。

```sh
node scripts/probe-sarashina.mjs
```

実装と同じ生成・出力検証を一度実行し、検証済みの相談文と所要時間を表示します。失敗時は再送せず終了します。これはAPI接続・一例の検証であり、日本語品質全般やiPhoneでの動作、配信を証明するものではありません。

## 稼働環境で有効にする前の確認

無料サービスの[利用規約](https://sarashina.ai/terms)は、第11条で入力・出力の学習等への利用、有償プランに限ったオプトアウトを定めています。第10条には個人を識別できる情報の入力禁止があり、第16条には製品の一部として第三者に利用させる場合の事前同意条件があります。ブッチングの他の利用者へ提供する際は、その条件と集計データの取扱いを提供元へ確認してください。アプリ内の本人同意は、提供元の組込利用に関する同意の代わりにはなりません。

接続確認と利用条件の確認後、対象WorkerのSecretへ`SARASHINA_API_KEY`を登録し、公開設定に上記provider/modelを指定してデプロイします。既存の`AI_BUDGET_ENABLED`、`AI_BUDGET_EXPIRES_AT`、個人・全体の日次上限も必要です。Jevと文章生成の予算は共通です。キー登録・デプロイには既存の環境別運用手順を使い、キーをコマンド引数やログへ含めないでください。

新iOSで許可→下書き→編集確認まで実機で検証します。実Slack送信は本人が宛先と文面を確認して選ぶ操作です。今回の本人用試用枠はJevと文章生成を合わせて1人20回/日、全体100回/日、2026-12-01 09:00 JSTまでです。期限到来後はAI生成を停止するため、継続時には利用実績を確認して枠を更新します。本人の同意は自動で付与していません。

## 日本語の品質を評価する範囲

依頼に関係する審査済みの根拠文と、日程変更・欠席・非同期参加に対応するお願いを組み合わせます。日程変更は都合のよい時間帯を尋ね、欠席は共有してほしい点を伝え、非同期参加はメッセージでの進め方を相談します。DMでは個人に、チャンネルでは参加者全員に丁寧に尋ねます。候補日時は本人が選んだものを別枠で添付します。

例えば、他の予定と重なった人がDMで日程変更を相談する場合は「『定例』の時間に別の予定が入っています。日程を変更できますか。ご都合のよい時間帯を教えていただけると助かります。」と書けます。Workerは根拠の参照、会議名の差し込み箇所、依頼と宛先に合う結びを検証します。検証に失敗した場合や有効な同意・根拠がない場合は、本人が空欄から文面を入力できます。

## 思考モデルへの切替（2026-11-26）

公式のモデル一覧では、`sarashina3-mini`は2026年11月27日以降に提供終了予定で、後継は思考モデルの`sarashina3.2-mini-thinking`です。既定モデルを後継へ変更しました。送信項目・送信先・保持条件は変わらないため、同意ポリシー`composition-sarashina-v1`は据え置きます。

| 項目 | 値と理由 |
| --- | --- |
| `model` | 毎回明示。暗黙の既定に頼らない |
| `reasoning_effort` | 思考モデルにだけ`low`を明示（既定値は未記載。非思考モデルは400を返す） |
| `max_completion_tokens` | 4096。思考トークンも上限に含まれ、上限到達時は本文なしの`finish_reason=length`になりうるため1500から引き上げ。出力JSONは約150トークン |
| 応答サイズ上限 | 256 KiB。思考モデルの応答には暗号化された`reasoning`が付く |
| タイムアウト | 8秒のまま。下書き作成はJev（8秒）の後に呼ばれ、iOSの通常要求は15秒で打ち切るため、端末側の変更なしに延ばさない |
| 429 | 再送しない。`Retry-After`秒（未指定時60秒）の間、同じisolateからは送らず`rate_limited`で手書きへ戻す |

失敗は`composition_failed`ログに理由コード（`truncated`、`timeout`、`upstream_rate_limited`、`schema_mismatch`、`ungrounded`など）、HTTP状態、`finish_reason`、トークン数だけを記録します。本文・入力・キーは記録しません。`OBSERVABILITY_ENABLED=true`のときは成功時の所要時間とトークン数も`composition_completed`に出します。

本人用stagingの実測は架空入力5件です。`node scripts/probe-sarashina.mjs --broker-request=N`（Nは1〜5）で各リクエストを生成し、Capability Brokerの `http_request` に渡します。HTTPステータス、ヘッダー、応答本文を `{status,headers,body}` として `node scripts/probe-sarashina.mjs --broker-check=N` の標準入力へ渡すと、Workerの検証器で文面と根拠を照合できます。記録するのは合否、モデル、理由コード、トークン数と実通信の所要時間です。承認待ちの時間は計測から除き、実通信時間が得られない場合は8秒以内かを未確認とします。`--dry-run --samples=5` は外部通信なしで検証できます。

## 公式仕様

- [モデル一覧](https://docs.sarashina.ai/models)：miniは会話・文章作成の候補。
- [Chat Completions](https://docs.sarashina.ai/api-reference/chat-completions)：system/user、`max_completion_tokens`、JSON Schemaを使用。`finish_reason=stop`だけを受け付け、サーバー側で内容も検証。
- [レート制限](https://docs.sarashina.ai/rate-limits)：モデルごとに30 RPM（60秒固定窓）。ブッチング側の予算も適用。429時は自動再試行せず、`Retry-After`の間は送信を止める。
- [無償ベータ提供開始](https://www.sbintuitions.co.jp/news/press/20261013_01/)：組み込みの技術検証と利用データの品質改善利用について。
