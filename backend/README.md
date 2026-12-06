# 共有バックエンド

FELSMATA アプリ（iPhone）とブッチング（WEB）が共有する土台。2026-12-06 の本人の発言「FELSTUNING と同じ Supabase などのバックエンドを共有した WEB アプリにする」を受けて場所だけ用意した。コードはまだ置いていない。

## 受け持つもの

- 利用者とチーム（Supabase の認証）
- タスク、計画、実績
- コンディションの「段階」（実測値そのものではない）
- 同意と共有範囲
- 外部 AI への出口（MCP）。Dots や Muse に、タスクと最小限の文脈を渡す

## 決まっていること

- Supabase を2つのアプリで共有する。〔決定 12-06〕
- DB の定義はここだけが持つ。〔[../docs/rebuild/04_structure.md](../docs/rebuild/04_structure.md)〕
- チームに出すコンディションは、本人が選ぶ段階だけ。健康の実測値をチームの画面や API の応答に入れない。〔決定 12-06〕

## 決まっていないこと

- API をどこで動かすか（旧実装は Cloudflare Workers）
- 計画ロジックの仕組み（旧実装の TypeScript か、数理ソルバーか）
- 既存の本番の Supabase と利用者を引き継ぐか
- 会話と感情の記録のうち、何をここに置いてよいか

移す候補の旧コードは [../docs/rebuild/05_legacy-reuse.md](../docs/rebuild/05_legacy-reuse.md) の B。
