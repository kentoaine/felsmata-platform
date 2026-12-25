# ブッチング Web

[React アプリ](web/src/) でグループ、チームのタスクと会議、メンバーごとの共有範囲を扱います。個人向けアプリと [バックエンド](../../backend/README.md) を共有しています。

## 開発用の準備

`apps/butchingu/web` で実行します。

```sh
npm ci
test -f .env.local || cp .env.example .env.local
```

[設定例](web/.env.example) に従ってローカルの接続先と公開可能なクライアント用キーを設定し、`npm run dev` で起動します。管理者キーはクライアントに渡しません。別オリジンで配信する場合は API の許可先と Web の接続先を両方確認します。

```sh
npm run lint
npm run typecheck
npm test
npm run build
```

## 会議と分担

「会議」では参加者本人が終了前に出欠を記録できます。連絡文の作成、コピー、送信、出欠の更新は独立しています。一度保存した回答は訂正でき、未回答にも戻せます。カレンダーの招待は変更しません。

「タスク」の未割当の提案で依頼しても、引き受けるまでは担当が付きません。理由を入力せずに見送るか、依頼元が撤回できます。同じ作業を見送った人には再提案しません。既存の直接編集で担当を付けると、返答待ちの依頼は取り消されます。

テストは `npm test -- meetings muripo task-requests distribution` で絞り込めます。会議の回答と依頼の権限・競合は共有の [DBテスト](../../backend/supabase/tests/run.sh) でも確認します。
