#!/bin/zsh
# 朝の一括手順。番号を選ぶと、その手順だけを実行する。値は画面に出さない。
# 使い方: scripts/morning.sh        （メニュー）
#         scripts/morning.sh 3      （手順 3 だけ）
# Keychain とローカル審査を使う自動デプロイ: node ops/cli.mjs run deploy:backend
set -eu
root=${0:A:h:h}
api=$root/backend/api
ios=$root/apps/felsmata/ios
project_ref=yxqccwkucrmpemuzsghv

say() { print -P "%F{cyan}$1%f"; }

put() {
  say "→ $1 を入れる（貼り付けて Enter。表示されない）。飛ばすときは Ctrl+C ではなく空のまま Enter。"
  (cd $api && npx wrangler secret put "$1") || say "  $1 は入らなかった。あとでもう一度 scripts/morning.sh 2"
}

step1() {
  say "1. Worker felsmata-api をデプロイする"
  say "MCP 接続の本番の順番: 手順 3（migration）→ OAUTH_CODE_HMAC_KEY を入れる → 手順 1（このデプロイ）→ ログの確認。"
  say "デプロイ前に backend/api で npx wrangler secret list を実行し、OAUTH_CODE_HMAC_KEY の名前を確認する。値は表示されない。"
  say "一覧に名前がなければ、同じディレクトリで npx wrangler secret put OAUTH_CODE_HMAC_KEY を実行して登録する（値は 32 文字以上）。"
  (cd $api && npm ci --silent && npx tsc --noEmit && npx vitest run && npx wrangler deploy)
  say "上に出た https://felsmata-api.〜.workers.dev を控える（手順 5 で使う）。"
}

step2() {
  say "2. Worker に値を入れる（8 個）。旧 Worker と同じ値でよいもの: SUPABASE_PUBLISHABLE_KEY / OPENAI_API_KEY / ELEVENLABS_API_KEY / APNS_KEY_ID"
  for name in SUPABASE_PUBLISHABLE_KEY OPENAI_API_KEY ELEVENLABS_API_KEY APNS_KEY_ID OURA_CLIENT_ID OURA_CLIENT_SECRET NOTION_CLIENT_ID NOTION_CLIENT_SECRET; do
    put $name
  done
  say "→ APNs の鍵ファイル（AuthKey_XXXX.p8）の場所を入れる。Finder からこの窓にドラッグしてよい。"
  read -r "p8?  .p8 のパス: "
  p8=${p8//\\ / }
  if [[ -f $p8 ]]; then
    (cd $api && npx wrangler secret put APNS_PRIVATE_KEY < $p8)
  else
    say "  ファイルが見つからない。あとでもう一度 scripts/morning.sh 2"
  fi
  say "NOTION_* は Notion の公開インテグレーションの値。作り方と戻り先の URL は docs/rebuild/06_morning-checklist.md の「Notion の取り込み」。"
  say "APNS_TEAM_ID・OPENAI_MODEL・ELEVENLABS_AGENT_ID は秘密ではないので wrangler.toml の [vars] にある。"
}

step3() {
  say "3. 本番 Supabase にテーブルを作る（fm_ で始まる新しいテーブルだけ。旧テーブルには触らない）"
  for file in $root/backend/supabase/migrations/*.sql; do
    pbcopy < $file
    open "https://supabase.com/dashboard/project/$project_ref/sql/new"
    say "→ ${file:t} をクリップボードに入れた。開いた SQL Editor に Cmd+V で貼り、Run を押す。"
    read -r "?  Success と出たら Enter: "
  done
  say "確認: Table Editor に fm_profiles / fm_tasks / fm_calls が見えれば OK。"
}

step4() {
  say "4. ElevenLabs に通話エージェントを作り、その ID を Worker に入れる"
  agent_id=$(python3 $root/backend/agent/create_agent.py)
  say "  できた: $agent_id"
  sed -i '' "s|^ELEVENLABS_AGENT_ID = .*|ELEVENLABS_AGENT_ID = \"$agent_id\"|" $api/wrangler.toml
  (cd $api && npx wrangler deploy)
  open "https://elevenlabs.io/app/agents/agents/$agent_id"
  say "→ 開いた画面で、声（Voice）とモデル（LLM）を選んで保存する。速さを優先するなら応答の速いモデルを選ぶ。"
}

step5() {
  say "5. アプリの接続先を、デプロイした Worker に合わせる"
  read -r "url?  手順 1 で出た URL（https://felsmata-api.〜.workers.dev）: "
  url=${url%/}
  [[ $url == https://*.workers.dev ]] || { say "  URL の形が違う。"; return 1; }
  curl -fsS "$url/health" && print
  config=$ios/Config/App.xcconfig
  [[ -f $config ]] || cp $ios/Config/App.example.xcconfig $config
  escaped="https:/\$()/${url#https://}"
  if grep -q '^FELSMATA_API_URL' $config; then
    sed -i '' "s|^FELSMATA_API_URL.*|FELSMATA_API_URL = $escaped|" $config
  else
    print "FELSMATA_API_URL = $escaped" >> $config
  fi
  say "  $config を書き換えた。"
}

step6() {
  say "6. TestFlight に上げる（0.2.0）"
  $ios/scripts/testflight.sh
}

run() {
  case $1 in
    1) step1 ;; 2) step2 ;; 3) step3 ;; 4) step4 ;; 5) step5 ;; 6) step6 ;;
    *) say "1〜6 を選ぶ。" ;;
  esac
}

say "自動デプロイは node ops/cli.mjs run deploy:backend（初回設定は docs/rebuild/10_ops-automation.md）。"
if [[ $# -gt 0 ]]; then
  run $1
  exit
fi
while true; do
  print "\n1 デプロイ / 2 値を入れる / 3 テーブルを作る / 4 通話エージェント / 5 アプリの接続先 / 6 TestFlight / q 終わる"
  read -r "choice?番号: "
  [[ $choice == q ]] && break
  run $choice || say "  この手順は途中で止まった。直してからもう一度同じ番号を選ぶ。"
done
