"""ElevenLabs に FELSMATA の通話エージェントを作る。

使い方: python3 backend/agent/create_agent.py
鍵は画面に出さずに入力する。できたエージェントの ID を標準出力に 1 行で出す。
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
HERE = pathlib.Path(__file__).parent

VOICE_ID = "OixLI492Bx532sSKQRim"
TTS_MODEL = "eleven_v4_turbo"

PLACEHOLDERS = {
    "call_kind": "manual",
    "call_goal": "いまの空き時間に置く作業を1つ決める。",
    "opening_line": "おつかれさん。いま5分で、次の25分を決めよか。",
    "user_name": "テスト",
    "now_local": "14:00",
    "condition_note": "いつもどおりの余裕がある。",
    "schedule": "16:00-17:00 ミーティング",
    "proposed_plan": "14:10 発表資料の作成「スライドの見出しを3つ」25分",
    "open_tasks": "発表資料の作成（締切 12/8、残り3歩、ゴール未設定）",
    "categories": "FELSMATA、Lab",
    "bedtime": "0:00",
    "memory": "まだ記録はない",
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
                "description": "task=新しいやること / plan=いつ何をやるかの合意 / memory=事情や好み",
                "enum": ["task", "plan", "memory"],
            },
            "title": {"type": "string", "description": "拾った内容を短い日本語で。40字まで。"},
        },
        "required": ["group", "title"],
    },
}


def post(path: str, body: dict, key: str) -> dict:
    request = urllib.request.Request(
        f"{API}/{path}",
        data=json.dumps(body).encode(),
        headers={"xi-api-key": key, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        sys.exit(f"ElevenLabs が {error.code} を返した（{path}）: {error.read().decode()[:600]}")


def main() -> None:
    key = getpass.getpass("ElevenLabs の API キー（表示されない）: ").strip()
    if not key:
        sys.exit("キーが空。")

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
        "platform_settings": {"privacy": {"record_voice": False, "retention_days": 30}},
    }, key)
    agent_id = agent.get("agent_id")
    if not agent_id:
        sys.exit(f"エージェントの ID が返らなかった: {json.dumps(agent)[:300]}")
    sys.stdout.write(f"{agent_id}\n")


if __name__ == "__main__":
    main()
