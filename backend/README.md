# 共有バックエンド

FELSMATA アプリ（iPhone）とブッチング（WEB）が共有する土台。2026-12-06 の本人の発言「FELSTUNING と同じ Supabase などのバックエンドを共有した WEB アプリにする」を受けて用意した。

## 中身

| 場所 | 中身 |
|---|---|
| [api/](api/) | Cloudflare Workers + Hono の API `felsmata-api`。Supabase の JWT を確かめ、本人のトークンで PostgREST を呼ぶ（RLS で本人の行だけ）。MCP の出口と、定時の着信（Durable Object）もここ |
| [rhythm/](rhythm/) | 計画ロジック（25 分単位の配置、就寝を守る） |
| [supabase/](supabase/) | `fm_` で始まるテーブルの定義と、RLS の検査（`supabase/tests/run.sh`） |
| [agent/](agent/) | ElevenLabs の通話エージェントの指示文と、作成スクリプト |

```bash
cd backend/api && npm ci && npx vitest run && npx tsc --noEmit
```

デプロイと値の投入は [../scripts/morning.sh](../scripts/morning.sh)。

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

- API は Cloudflare Workers で動かす。計画ロジックは旧実装の TypeScript（rhythm）を移した。本番の Supabase を引き継ぎ、新しいテーブル（`fm_`）を足す。旧データは移さない。〔決定 12-06〕

## 決まっていないこと

- 会話と感情の記録のうち、何をここに置いてよいか

移す候補の旧コードは [../docs/rebuild/05_legacy-reuse.md](../docs/rebuild/05_legacy-reuse.md) の B。
