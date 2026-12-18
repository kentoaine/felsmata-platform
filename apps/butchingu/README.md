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
