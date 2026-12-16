"""ElevenLabs に FELSMATA の通話エージェントを作る。

使い方:
  python3 backend/agent/create_agent.py                      新しく作る。できたエージェントの ID を標準出力に 1 行で出す。
  python3 backend/agent/create_agent.py --update AGENT_ID    既存のエージェントに、記録を残さない設定と認証の設定を当て直す。
  python3 backend/agent/create_agent.py --update AGENT_ID --with-prompt
                                                             上に加えて、system-prompt.md の指示文も当て直す。
鍵は画面に出さずに入力する。

通話の記録について: 録音はしない。文字起こしは ElevenLabs の中で一時的に保持されるが、保持日数 0（定期削除の対象）にし、
通話の終わりと Worker の定期実行で会話ごと消す。zero_retention_mode は使わない（本人が 2026-10-31 に、Luna を保つため一時保持と通話後削除を承認）。
通話はサーバーが発行する conversation token で始めるので、エージェント ID だけでは話せないよう認証を必須にする。
声を変えるときは環境変数 FELSMATA_VOICE_ID、モデルを指定するときは FELSMATA_AGENT_LLM を使う。
既定の声は「Goro - Kansai/Osaka Dialect」。関西弁の話者から作られた日本語の声で、旧アプリで本人が試聴して選んだ。
TTS のモデルと数値も、そのとき本人が承認した組み合わせ（音声タグなし）に合わせている。
"""

import getpass
import json
import os
import pathlib
import sys
import urllib.error
import urllib.request

API = "https://api.elevenlabs.io/v1/convai"

PRIVACY = {
    "record_voice": False,
    "delete_audio": True,
    "delete_transcript_and_pii": True,
    "retention_days": 0,
    "zero_retention_mode": False,
}
PLATFORM_SETTINGS = {
    "auth": {"enable_auth": True},
    "privacy": PRIVACY,
}
HERE = pathlib.Path(__file__).parent

VOICE_ID = "OixLI492Bx532sSKQRim"
TTS_MODEL = "eleven_v4_turbo"

PLACEHOLDERS = {
    "call_kind": "manual",
    "call_goal": "いまの空き時間に置く作業を1つ決める。",
    "opening_line": "おつかれさん。いま5分で、次の25分を決めよか。",
    "user_name": "テスト",
    "now_local": "14:00",
    "today_local": "2026-12-12（土）",
    "condition_note": "いつもどおりの余裕がある。",
    "schedule": "16:00-17:00 ミーティング",
    "proposed_plan": "14:10 発表資料の作成「スライドの見出しを3つ」25分",
    "open_tasks": "発表資料の作成（締切 12/8、残り3歩、ゴール未設定）",
    "categories": "FELSMATA、Lab",
    "bedtime": "0:00",
    "memory": "まだ記録はない",
    "task_kinds": "スライド作成(単位: 枚): 固定30分+1枚あたり8分(20枚なら合計190分)。聞くこと: スライドは全部で何枚くらいになりそうですか?",
    "task_weights": "まだない",
}

NOTE_TOOL = {
    "type": "client",
    "name": "note_item",
    "description": "通話の中で合意したこと・新しいやること・次に役立つ事情を拾ったときに呼ぶ。拾うたびに1回。",
    "expects_response": False,
    "parameters": {
        "type": "object",
        "properties": {
            "group": {
                "type": "string",
                "description": "task=新しいやること / plan=いつ何をやるかの合意 / memory=本人の好みや生活の事情（家では集中しにくい、図書館だと進む、夜のほうが重い作業が進む、ゼミは水曜3限など）。体調・病気・薬・休息・座標は記憶に入れない。",
                "enum": ["task", "plan", "memory"],
            },
            "title": {"type": "string", "description": "拾った内容を短い日本語で。40字まで。タスクの締切や開始日時は別の欄に入れる。"},
            "due": {
                "type": "string",
                "description": "task・plan で締切が決まったとき。「2026-12-15 18:00」の形。時刻を言わなかったら「2026-12-15」。決まっていなければ空文字。",
            },
            "start": {
                "type": "string",
                "description": "task・plan でそれをやり始める時刻を合意したとき。「2026-12-12 19:00」の形。合意していなければ空文字。",
            },
        },
        "required": ["group", "title"],
    },
}


def send(method: str, path: str, body: dict | None, key: str) -> dict:
    request = urllib.request.Request(
        f"{API}/{path}",
        data=None if body is None else json.dumps(body).encode(),
        headers={"xi-api-key": key, "Content-Type": "application/json"},
        method=method,
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        sys.exit(f"ElevenLabs が {error.code} を返した（{path}）: {error.read().decode()[:600]}")


def post(path: str, body: dict, key: str) -> dict:
    return send("POST", path, body, key)


def check_settings(agent: dict) -> None:
    """当てた設定が返ってきた設定と一致するかを確かめる。黙って別の設定に置き換わっていたら止める。"""
    settings = agent.get("platform_settings") or {}
    privacy = settings.get("privacy") or {}
    for name, value in PRIVACY.items():
        if privacy.get(name) != value:
            sys.exit(f"privacy.{name} が {privacy.get(name)!r} のまま（期待 {value!r}）。")
    if (settings.get("auth") or {}).get("enable_auth") is not True:
        sys.exit("auth.enable_auth が true になっていない。")


def update_note_tool(agent: dict, key: str) -> None:
    """エージェントにつないだ note_item を、NOTE_TOOL の定義（締切と始める時刻の欄）にそろえる。"""
    prompt = ((agent.get("conversation_config") or {}).get("agent") or {}).get("prompt") or {}
    for tool_id in prompt.get("tool_ids") or []:
        tool = send("GET", f"tools/{tool_id}", None, key)
        if (tool.get("tool_config") or {}).get("name") == NOTE_TOOL["name"]:
            send("PATCH", f"tools/{tool_id}", {"tool_config": NOTE_TOOL}, key)
            return
    sys.exit("エージェントに note_item のツールがつながっていない。")


def update(agent_id: str, key: str, with_prompt: bool) -> None:
    body: dict = {"platform_settings": PLATFORM_SETTINGS}
    if with_prompt:
        body["conversation_config"] = {"agent": {"prompt": {"prompt": (HERE / "system-prompt.md").read_text()}}}
        update_note_tool(send("GET", f"agents/{agent_id}", None, key), key)
    send("PATCH", f"agents/{agent_id}", body, key)
    check_settings(send("GET", f"agents/{agent_id}", None, key))
    sys.stdout.write(f"{agent_id}\n")


def main() -> None:
    args = sys.argv[1:]
    key_from_stdin = "--key-from-stdin" in args
    if key_from_stdin:
        args.remove("--key-from-stdin")
    if args and args[0] not in ("--update",):
        sys.exit("使い方: create_agent.py [--update AGENT_ID [--with-prompt]]")
    if args and (len(args) < 2 or any(arg not in ("--with-prompt",) for arg in args[2:])):
        sys.exit("使い方: create_agent.py [--update AGENT_ID [--with-prompt]]")
    key = sys.stdin.readline().strip() if key_from_stdin else getpass.getpass("ElevenLabs の API キー（表示されない）: ").strip()
    if not key:
        sys.exit("キーが空。")
    if args:
        update(args[1], key, "--with-prompt" in args)
        return

    tool = post("tools", {"tool_config": NOTE_TOOL}, key)
    tool_id = tool.get("id")
    if not tool_id:
        sys.exit(f"ツールの ID が返らなかった: {json.dumps(tool)[:300]}")

    prompt: dict = {"prompt": (HERE / "system-prompt.md").read_text(), "tool_ids": [tool_id]}
    if os.environ.get("FELSMATA_AGENT_LLM"):
        prompt["llm"] = os.environ["FELSMATA_AGENT_LLM"]
    tts = {
        "model_id": TTS_MODEL,
        "voice_id": os.environ.get("FELSMATA_VOICE_ID", VOICE_ID),
        "expressive_mode": False,
        "stability": 0.5,
        "similarity_boost": 0.75,
        "speed": 1.0,
    }

    agent = post("agents/create", {
        "name": "FELSMATA 通話（felsmata-api）",
        "conversation_config": {
            "agent": {
                "first_message": "{{opening_line}}",
                "language": "ja",
                "prompt": prompt,
                "dynamic_variables": {"dynamic_variable_placeholders": PLACEHOLDERS},
            },
            "tts": tts,
            "turn": {"turn_timeout": 7, "turn_eagerness": "normal"},
            "conversation": {
                "max_duration_seconds": 600,
                "client_events": [
                    "conversation_initiation_metadata", "audio", "interruption", "user_transcript",
                    "agent_response", "agent_response_correction", "client_tool_call",
                ],
            },
        },
        "platform_settings": PLATFORM_SETTINGS,
    }, key)
    agent_id = agent.get("agent_id")
    if not agent_id:
        sys.exit(f"エージェントの ID が返らなかった: {json.dumps(agent)[:300]}")
    check_settings(send("GET", f"agents/{agent_id}", None, key))
    sys.stdout.write(f"{agent_id}\n")


if __name__ == "__main__":
    main()
