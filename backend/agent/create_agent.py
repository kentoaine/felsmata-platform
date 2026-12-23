"""ElevenLabs に FELSMATA の通話エージェントを作る。

使い方:
  python3 backend/agent/create_agent.py                      新しく作る。できたエージェントの ID を標準出力に 1 行で出す。
  python3 backend/agent/create_agent.py --update AGENT_ID    既存のエージェントに、通話モデルと記録・認証の設定を当て直す。
  python3 backend/agent/create_agent.py --update AGENT_ID --with-prompt
                                                             上に加えて、system-prompt.md と通話中の道具も当て直す。
鍵は画面に出さずに入力する。

通話の記録について: 録音はしない。文字起こしは ElevenLabs の中で一時的に保持されるが、保持日数 0（定期削除の対象）にし、
通話の終わりと Worker の定期実行で会話ごと消す。zero_retention_mode は使わない（本人が 2026-10-31 に、Luna を保つため一時保持と通話後削除を承認）。
通話はサーバーが発行する conversation token で始めるので、エージェント ID だけでは話せないよう認証を必須にする。
声を変えるときは環境変数 FELSMATA_VOICE_ID を使う。通話の主モデルと予備モデルは AGENT_LLMS の順に固定する。
既定の声は「Goro - Kansai/Osaka Dialect」。関西弁の話者から作られた日本語の声で、旧アプリで本人が試聴して選んだ。
TTS のモデルと数値も、そのとき本人が承認した組み合わせ（音声タグなし）に合わせている。
"""

import getpass
import json
import os
import pathlib
import sys
import urllib.error
import urllib.parse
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
AGENT_LLMS = ("gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-luna")

PLACEHOLDERS = {
    "call_kind": "manual",
    "call_goal": "頭の中を話す。本人の話を聞く。",
    "question_text": "なし",
    "question_options": "[]",
    "interview": "なし",
    "next_action": "見出しを決める（20分）",
    "opening_line": "聞いてるで。まとまってなくてもええよ。",
    "user_name": "テスト",
    "now_local": "14:00",
    "today_local": "2026-12-12（土）",
    "condition_note": "いつもどおりの余裕がある。",
    "schedule": "16:00-17:00 ミーティング",
    "proposed_plan": "次は14:10 発表資料の作成「見出しを決める」（20分）",
    "open_tasks": "発表資料の作成（締切 12/18、残り3個、次は「スライドの見出しを決める」）",
    "deadline_risk": "締切が迫っているものはない",
    "categories": "FELSMATA、Lab",
    "bedtime": "0:00",
    "memory": "まだ記録はない",
    "task_kinds": "スライド作成（単位は枚）",
    "task_weights": "まだない",
}
DYNAMIC_VARIABLES = {"dynamic_variable_placeholders": PLACEHOLDERS}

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
                "description": "task=新しいやること / plan=既存タスクの締切変更や、いつ何をやるかの合意 / memory=本人の好みや生活の事情（家では集中しにくい、図書館だと進む、夜のほうが重い作業が進む、ゼミは水曜3限など）。体調・病気・薬・休息・座標は記憶に入れない。",
                "enum": ["task", "plan", "memory"],
            },
            "title": {"type": "string", "description": "拾った内容を短い日本語で。40字まで。タスクの締切や合意した開始日時は別の欄に入れる。個数や所要時間は題名に含めない。"},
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


CONFIRM_TOOL = {
    "type": "client",
    "name": "confirm_context",
    "description": "「確かめること」の1つに本人がはっきり答えたときに呼ぶ。答えるたびに1回。",
    "expects_response": True,
    "response_timeout_secs": 6,
    "pre_tool_speech": "off",
    "tool_error_handling_mode": "passthrough",
    "parameters": {
        "type": "object",
        "properties": {
            "number": {"type": "integer", "description": "確かめたことの番号。"},
            "correct": {"type": "boolean", "description": "本人が合っていると答えたら true、違うと答えたら false。"},
        },
        "required": ["number", "correct"],
    },
}


def slot_tool(name: str, description: str, argument: str, when: str) -> dict:
    return {
        "type": "client",
        "name": name,
        "description": description,
        "expects_response": True,
        "response_timeout_secs": 6,
        "pre_tool_speech": "off",
        "tool_error_handling_mode": "passthrough",
        "parameters": {
            "type": "object",
            "properties": {
                argument: {"type": "string", "description": when + "「2026-12-12 19:00」の形。"},
                "minutes": {"type": "integer", "description": "案にある行動の分数。分割しているときはその一片だけ。変数で渡された値だけを使う。"},
            },
            "required": ["start", "minutes"] if argument == "start" else ["minutes"],
        },
    }


TOOLS = {tool["name"]: tool for tool in (
    NOTE_TOOL,
    CONFIRM_TOOL,
    slot_tool("check_slot", "指定時刻から指定した分数の集中が1回取れるかを確かめる。置けないときは理由と近い候補を最大3つ返す。",
              "start", "確かめたい開始日時。"),
    slot_tool("find_slots", "指定時刻以降に指定した分数の集中が1回取れる開始候補を時刻順に最大3つ返す。",
              "after", "この日時以降で探す。省略時はいまから。"),
)}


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


def prompt_settings(with_prompt: bool) -> dict:
    primary, *backups = AGENT_LLMS
    settings = {
        "llm": primary,
        "backup_llm_config": {"preference": "override", "order": backups},
    }
    if with_prompt:
        settings["prompt"] = (HERE / "system-prompt.md").read_text()
    return settings


def agent_prompt(agent: dict) -> dict:
    return ((agent.get("conversation_config") or {}).get("agent") or {}).get("prompt") or {}


def connected_tools(agent: dict, key: str) -> dict[str, str]:
    connected = {}
    for tool_id in agent_prompt(agent).get("tool_ids") or []:
        config = send("GET", f"tools/{tool_id}", None, key).get("tool_config") or {}
        name = config.get("name")
        if name not in TOOLS:
            continue
        if config.get("type") != "client" or name in connected:
            sys.exit(f"{name} の接続先を一意の client tool に特定できない。")
        connected[name] = tool_id
    return connected


def workspace_tool_id(name: str, key: str) -> str | None:
    query = {"types": "client", "search": name}
    matches = set()
    seen = set()
    while True:
        page = send("GET", "tools?" + urllib.parse.urlencode(query), None, key)
        for tool in page["tools"]:
            config = tool.get("tool_config") or {}
            if config.get("name") == name and config.get("type") == "client":
                matches.add(tool["id"])
        if not page.get("has_more"):
            break
        cursor = page.get("next_cursor")
        if not cursor or cursor in seen:
            sys.exit("ツール一覧の続きを取得できない。")
        seen.add(cursor)
        query["cursor"] = cursor
    if len(matches) > 1:
        sys.exit(f"{name} と同名のツールが複数あるため更新できない。")
    return next(iter(matches), None)


def sync_tools(agent: dict, key: str) -> list[str]:
    ids = list(agent_prompt(agent).get("tool_ids") or [])
    connected = connected_tools(agent, key)
    targets = {name: connected.get(name) or workspace_tool_id(name, key) for name in TOOLS}
    for name, tool_id in targets.items():
        tool = TOOLS[name]
        if tool_id:
            send("PATCH", f"tools/{tool_id}", {"tool_config": tool}, key)
        else:
            tool_id = post("tools", {"tool_config": tool}, key).get("id")
            if not tool_id:
                sys.exit(f"{name} の ID が返らなかった。")
        if tool_id not in ids:
            ids.append(tool_id)
    return ids


def check_settings(agent: dict, *, tools_key: str | None = None) -> None:
    """当てた設定が返ってきた設定と一致するかを確かめる。黙って別の設定に置き換わっていたら止める。"""
    settings = agent.get("platform_settings") or {}
    privacy = settings.get("privacy") or {}
    for name, value in PRIVACY.items():
        if privacy.get(name) != value:
            sys.exit(f"privacy.{name} が {privacy.get(name)!r} のまま（期待 {value!r}）。")
    if (settings.get("auth") or {}).get("enable_auth") is not True:
        sys.exit("auth.enable_auth が true になっていない。")
    prompt = agent_prompt(agent)
    for name, value in prompt_settings(with_prompt=False).items():
        if prompt.get(name) != value:
            sys.exit(f"conversation_config.agent.prompt.{name} が {value} になっていない。")
    if tools_key is not None:
        connected = connected_tools(agent, tools_key)
        missing = [name for name in TOOLS if name not in connected]
        if missing:
            sys.exit("エージェントにつながっていない道具: " + "、".join(missing))


def update(agent_id: str, key: str, with_prompt: bool) -> None:
    prompt = prompt_settings(with_prompt)
    if with_prompt:
        prompt["tool_ids"] = sync_tools(send("GET", f"agents/{agent_id}", None, key), key)
    body = {
        "platform_settings": PLATFORM_SETTINGS,
        "conversation_config": {"agent": {
            "prompt": prompt,
            **({"dynamic_variables": DYNAMIC_VARIABLES} if with_prompt else {}),
        }},
    }
    send("PATCH", f"agents/{agent_id}", body, key)
    check_settings(send("GET", f"agents/{agent_id}", None, key), tools_key=key if with_prompt else None)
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

    tool_ids = sync_tools({}, key)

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
                "prompt": {**prompt_settings(with_prompt=True), "tool_ids": tool_ids},
                "dynamic_variables": DYNAMIC_VARIABLES,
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
    check_settings(send("GET", f"agents/{agent_id}", None, key), tools_key=key)
    sys.stdout.write(f"{agent_id}\n")


if __name__ == "__main__":
    main()
