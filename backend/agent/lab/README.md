# 架空の通話を手元で確かめる

[scenes.ts](scenes.ts) の12場面を、API と同じ計画エンジンと用件書の組み立てに通します。API の開発用依存関係を用意した状態で、リポジトリのルートから実行します。出力先にはまだ存在しないディレクトリを指定してください。

```sh
cd backend/api
node_modules/.bin/vite-node --script ../agent/lab/generate.ts /tmp/felstuning-calls
npm test -- test/calls/brief/scenes.test.ts
```

- `<場面>.json` に用件書、冒頭の一言、音声側に渡す文字列 `call_brief`、場面ごとの道具の模擬応答が入ります。
- `<場面>.simulation.json` は ElevenLabs の `POST /v1/convai/agent-testing/create` 用です。本人役の振る舞い、成功条件、動的変数を含みます。通話の印と ID は空です。スクリプトは通信もテストの登録も行いません。

## 模擬応答をテストに組み込む

すべての道具を模擬対象にし、一致する応答がないときはエラーを返す設定です。道具を使う場面を試すには、テスト対象の道具 ID を書いた JSON を第2引数に渡します。次の例の値はダミーです。API キーや通話の印は不要です。

```json
{"note_item":"local_note","task_detail":"local_detail","find_times":"local_find","check_change":"local_change"}
```

```sh
node_modules/.bin/vite-node --script ../agent/lab/generate.ts /tmp/felstuning-mocked /tmp/tool-ids.json
```

模擬応答は各場面の想定条件で事前計算します。予定の延長を扱う `after` では正午から17時までを除き、夜の枠を返します。時間帯を指定する場面では、指定のない呼び出しにも同じ条件で一日の枠を返します。実際に渡した時間帯の検査や通話の印の照合は、API の `npm test -- test/calls/brief/` で確認できます。
