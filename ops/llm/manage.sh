#!/bin/sh
set -eu
label=com.felsmata.llm-guard
domain="gui/$(id -u)"
here=$(cd "$(dirname "$0")" && pwd)
render() {
  node --input-type=module - "$here/$label.plist.template" "${FELSMATA_LLM_MODEL_PATH:?GGUF のパスを指定してください}" <<'JS'
import { readFileSync, realpathSync } from "node:fs";
const [template, model] = process.argv.slice(2);
const path = realpathSync(model).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
process.stdout.write(readFileSync(template, "utf8").replace("__MODEL__", () => path));
JS
}
case "${1:-}" in
  health) curl --noproxy '*' -fsS --max-time 5 http://127.0.0.1:8001/health ;;
  status) launchctl print "$domain/$label" ;;
  render-plist) render ;;
  start)
    dir="$HOME/.local/state/felsmata-ops"
    umask 077
    mkdir -p "$dir"
    render > "$dir/$label.plist"
    launchctl bootstrap "$domain" "$dir/$label.plist"
    ;;
  stop) launchctl bootout "$domain/$label" ;;
  *) echo '使い方: manage.sh status|health|start|stop|render-plist' >&2; exit 2 ;;
esac
