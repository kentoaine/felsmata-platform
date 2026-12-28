import io
import json
import re
import sys
import unittest
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

import create_agent


WITH_PROMPT = ["--update", "sample", "--with-prompt"]
EXPECTED_BACKUP = {"preference": "override", "order": ["gpt-6.1-sol", "gpt-6-luna"]}
CUSTOM = {"FELSMATA_CALL_BRAIN_URL": "https://example.invalid/v1", "FELSMATA_CALL_BRAIN_SECRET_ID": "reference",
          "FELSMATA_CALL_BRAIN_TOOL_ID": "checked"}


class ToolAPI:
    def __init__(self):
        self.tools = {}
        self.ids = []
        self.saved = None
        self.omit = None
        self.model = "gpt-6.1-terra"
        self.voice_id = None
        self.backup = EXPECTED_BACKUP
        self.calls = []
        self.read_back = False
        self.agents = []
        self.secrets = {}

    def send(self, method, path, body, key):
        self.calls.append((method, path, body))
        url = urlsplit(path)
        if method == "GET" and url.path == "agents":
            return {"agents": self.agents, "has_more": False}
        if method == "GET" and url.path == "secrets":
            return {"secrets": [{"type": "stored", "secret_id": secret_id, "name": name}
                                for secret_id, name in self.secrets.items()]}
        if method == "POST" and path == "secrets":
            self.secrets["stored"] = body["name"]
            return {"type": "stored", "secret_id": "stored", "name": body["name"]}
        if method == "PATCH" and path.startswith("secrets/"):
            return {"type": "stored", "secret_id": path.split("/")[1], "name": body["name"]}
        if method == "GET" and url.path == "tools":
            name = parse_qs(url.query)["search"][0]
            return {"tools": [{"id": tool_id, "tool_config": config} for tool_id, config in self.tools.items()
                              if config["name"].startswith(name)]}
        if method == "POST" and path == "tools":
            config = body["tool_config"]
            tool_id = "new-" + config["name"]
            self.tools[tool_id] = config
            return {"id": tool_id}
        if path.startswith("tools/"):
            tool_id = path.split("/")[1]
            if method == "PATCH":
                self.tools[tool_id] = body["tool_config"]
            return {"tool_config": self.tools[tool_id]}
        if method == "GET" and path == "agents/sample":
            if self.read_back and self.saved:
                return self.saved
            ids = [tool_id for tool_id in self.ids if not self.saved or tool_id != self.omit]
            prompt = {"llm": self.model, "tool_ids": ids}
            if self.backup is not None:
                prompt["backup_llm_config"] = self.backup
            saved = self.saved["conversation_config"]["agent"] if self.saved else {}
            fields = {key: value for key, value in saved.get("prompt", {}).items() if key not in {"llm", "tool_ids", "backup_llm_config"}}
            return {
                "platform_settings": create_agent.PLATFORM_SETTINGS,
                "conversation_config": {"agent": {**saved, "prompt": {**fields, **prompt}}, "tts": {"voice_id": self.voice_id}},
            }
        if (method, path) in [("POST", "agents/create"), ("PATCH", "agents/sample")]:
            self.saved = body
            self.ids = create_agent.agent_prompt(body).get("tool_ids", self.ids)
            return {"agent_id": "sample"}
        raise AssertionError("想定外の呼び出し")


class AgentSettingsTests(unittest.TestCase):
    def setUp(self):
        self.api = ToolAPI()

    def invoke(self, args, **env):
        with (
            patch.object(create_agent, "send", side_effect=self.api.send),
            patch.object(create_agent.os, "environ", {"FELSMATA_AGENT_LLM": "other", **env}),
            patch.object(sys, "argv", ["create_agent.py", "--key-from-stdin", *args]),
            patch.object(sys, "stdin", io.StringIO("fixture\n")),
            patch.object(sys, "stdout", io.StringIO()) as output,
        ):
            create_agent.main()
        self.assertEqual(output.getvalue(), "sample\n")
        self.assertIn(("GET", "agents/sample", None), self.api.calls)
        return create_agent.agent_prompt(self.api.saved)

    def test_old_clients_never_need_new_variables_or_a_custom_server(self):
        prompt = self.invoke([], FELSMATA_CALL_BRAIN_URL="https://example.invalid/v1",
                             FELSMATA_CALL_BRAIN_SECRET_ID="reference")
        self.assertNotIn("custom_llm", prompt)
        self.assertIn("{{call_brief}}", prompt["prompt"])
        self.assertEqual(create_agent.PLACEHOLDERS["call_brief"], "")
        self.assertEqual(prompt["built_in_tools"]["end_call"], create_agent.END_CALL)
        self.assertNotIn("verified_plan_summary", prompt["prompt"])
        self.assertNotIn("short_call_kind", prompt["prompt"])
        self.assertNotIn("overrides", self.api.saved["platform_settings"])
        self.assertNotIn("candidateId", self.api.tools["new-note_item"]["parameters"]["properties"])

    def test_summary_agent_keeps_hosted_model_and_reads_the_checked_opening(self):
        self.api.tools.update(create_agent.TOOLS)
        for args in ([], WITH_PROMPT):
            self.api.read_back = True
            prompt = self.invoke([*args, "--summary"])
            self.assertEqual(prompt["llm"], "gpt-6.1-terra")
            self.assertNotIn("custom_llm", prompt)
            for phrase in ("{{short_call_kind}}", "{{verified_plan_summary}}", "before_event", "action",
                           "at_risk", "最長90秒", "夜", "数字を変えず", "聞き直さない", "確認画面"):
                self.assertIn(phrase, prompt["prompt"])
            self.assertNotIn("案を送るね", prompt["prompt"])
            self.check_variables()
            self.assertFalse(any(method == "PATCH" and path.startswith("tools/") for method, path, _ in self.api.calls))

    def check_variables(self):
        agent = self.api.saved["conversation_config"]["agent"]
        values = agent["dynamic_variables"]["dynamic_variable_placeholders"]
        used = re.findall(r"{{(\w+)}}", agent["first_message"] + agent["prompt"]["prompt"])
        self.assertTrue(set(used) <= values.keys())
        self.assertEqual(values["verified_plan_summary"], "")
        self.assertEqual(values["short_call_kind"], "")

    def test_custom_llm_has_a_checked_fallback_and_separate_short_call_limits(self):
        for args, short in (([], False), (WITH_PROMPT, True)):
            self.api = ToolAPI()
            self.api.read_back = True
            self.api.tools = {"hosted": create_agent.NOTE_TOOL, "checked": create_agent.checked_note()}
            if args:
                self.api.agents = [{"agent_id": "sample", "name": create_agent.BRAIN_AGENTS[short]}]
            prompt = self.invoke([*args, "--custom-llm"] + (["--short-call"] if short else []), **CUSTOM)
            self.assertEqual(prompt["llm"], "custom-llm")
            self.assertEqual(prompt["custom_llm"], {
                "url": "https://example.invalid/v1", "api_type": "chat_completions",
                "model_id": "felsmata", "api_key": {"secret_id": "reference"},
            })
            self.assertEqual(prompt["backup_llm_config"], {"preference": "override", "order": [
                "gpt-6.1-terra", "gpt-6.1-sol", "gpt-6-luna",
            ]})
            self.assertEqual(prompt["cascade_timeout_seconds"], 4)
            self.assertIn("end_call", prompt["built_in_tools"])
            self.assertTrue(self.api.saved["platform_settings"]["overrides"]["custom_llm_extra_body"])
            config = self.api.saved["conversation_config"]
            self.assertEqual(config["conversation"]["max_duration_seconds"], 45 if short else 600)
            if short:
                self.assertLess(config["turn"]["silence_end_call_timeout"], 30)
                self.assertLess(config["turn"]["turn_timeout"], 7)
            for phrase in ("{{verified_plan_summary}}", "新しい時刻", "分数", "アプリの『今日』で確かめられるよ", "end_call"):
                self.assertIn(phrase, prompt["prompt"])
            self.assertNotIn("通知で送る", prompt["prompt"])
            self.assertNotIn("{{memory}}", prompt["prompt"])
            self.assertEqual(prompt["tool_ids"], ["checked"])
            self.assertEqual(self.api.tools, {"hosted": create_agent.NOTE_TOOL, "checked": create_agent.checked_note()})
            self.check_variables()

    def test_incomplete_custom_configuration_never_contacts_the_service(self):
        for args in (["--short-call"], ["--custom-llm"], ["--summary", "--custom-llm"],
                     ["--update", "sample", "--custom-llm"]):
            with self.assertRaises(SystemExit), patch.object(sys, "stderr", io.StringIO()):
                self.invoke(args)
        for url in ("http://example.invalid", "https://user@example.invalid", "https://example.invalid/?value=x"):
            with self.assertRaises(SystemExit):
                self.invoke(["--custom-llm"], **{**CUSTOM, "FELSMATA_CALL_BRAIN_URL": url})
        for missing in CUSTOM:
            with self.subTest(missing=missing), self.assertRaises(SystemExit):
                self.invoke(["--custom-llm"], **{name: value for name, value in CUSTOM.items() if name != missing})
        self.assertEqual(self.api.calls, [])

    def test_custom_readback_rejects_a_missing_override_or_wrong_endpoint(self):
        self.api.read_back = True
        self.api.tools["checked"] = create_agent.checked_note()
        self.invoke(["--custom-llm"], **CUSTOM)
        server = create_agent.agent_prompt(self.api.saved)["custom_llm"]
        mode = create_agent.Mode(custom=dict(server))
        self.api.saved["platform_settings"]["overrides"]["custom_llm_extra_body"] = False
        with self.assertRaises(SystemExit):
            create_agent.check_settings(self.api.saved, mode=mode)
        self.api.saved["platform_settings"]["overrides"]["custom_llm_extra_body"] = True
        server["url"] = "https://wrong.invalid"
        with self.assertRaises(SystemExit) as error:
            create_agent.check_settings(self.api.saved, mode=mode)
        self.assertNotIn("reference", str(error.exception))

    def brain(self, args, stdin):
        with (
            patch.object(create_agent, "send", side_effect=self.api.send),
            patch.object(sys, "argv", ["create_agent.py", "--key-from-stdin", *args]),
            patch.object(sys, "stdin", io.StringIO(stdin)),
            patch.object(sys, "stderr", io.StringIO()),
            patch.object(sys, "stdout", io.StringIO()) as output,
        ):
            create_agent.main()
        return output.getvalue()

    def test_brain_plan_reports_what_exists_under_the_exact_names_without_writing(self):
        names = ["FELSMATA 通話（felsmata-api） Custom LLM", "FELSMATA 通話（felsmata-api） 短い通話"]
        self.api.agents = [{"agent_id": "other", "name": names[0] + " 旧"}, {"agent_id": "short", "name": names[1]}]
        self.api.secrets = {"kept": "another", "stored": create_agent.BRAIN_ENTRY}
        self.api.tools = {"hosted": create_agent.NOTE_TOOL, "checked": create_agent.checked_note()}
        api = "https://api.elevenlabs.io/v1/convai/"
        self.assertEqual(json.loads(self.brain(["--brain-plan"], "fixture\n")), {
            "secret": {"name": create_agent.BRAIN_ENTRY, "id": "stored", "request": f"PATCH {api}secrets/stored"},
            "tool": {"name": "note_item", "id": "checked", "request": None},
            "agents": [{"name": names[0], "id": None, "request": f"POST {api}agents/create", "short": False},
                       {"name": names[1], "id": "short", "request": f"PATCH {api}agents/short", "short": True}],
        })
        del self.api.tools["checked"]
        self.assertEqual(json.loads(self.brain(["--brain-plan"], "fixture\n"))["tool"],
                         {"name": "note_item", "id": None, "request": f"POST {api}tools"})
        self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))
        self.api.agents.append({"agent_id": "copy", "name": names[1]})
        with self.assertRaisesRegex(SystemExit, "複数"):
            self.brain(["--brain-plan"], "fixture\n")

    def test_shared_value_reaches_only_the_entry_the_caller_expects_and_is_never_printed(self):
        shared = "s" * 32
        name = create_agent.BRAIN_ENTRY
        self.assertEqual(self.brain(["--brain-secret"], f"fixture\n{shared}\n"), "stored\n")
        self.assertEqual(self.brain(["--brain-secret", "--update", "stored"], f"fixture\n{shared}\n"), "stored\n")
        self.assertEqual([call for call in self.api.calls if call[0] != "GET"], [
            ("POST", "secrets", {"type": "new", "name": name, "value": shared}),
            ("PATCH", "secrets/stored", {"type": "update", "name": name, "value": shared}),
        ])
        self.api.secrets["kept"] = "another"
        self.api.calls.clear()
        for args, stdin in (
            (["--brain-secret"], f"fixture\n{shared}\n"),
            (["--brain-secret", "--update", "kept"], f"fixture\n{shared}\n"),
            (["--brain-secret", "--update", "stored"], "fixture\nshort-value\n"),
            (["--brain-secret", "--update", "stored"], "fixture\n"),
            (["--brain-secret", "--custom-llm"], f"fixture\n{shared}\n"),
            (["--brain-secret", "--update", "stored", "--with-prompt"], f"fixture\n{shared}\n"),
            (["--brain-plan", "--update", "stored"], "fixture\n"),
        ):
            with self.subTest(args=args, stdin=len(stdin)), self.assertRaises(SystemExit) as failure:
                self.brain(args, stdin)
            self.assertNotIn(shared, str(failure.exception))
            self.assertNotIn("short-value", str(failure.exception))
        self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))

    def test_the_plan_names_every_write_the_registration_then_sends(self):
        shared = "s" * 32
        for seeded in (False, True):
            with self.subTest(seeded=seeded):
                self.api = ToolAPI()
                self.api.read_back = True
                if seeded:
                    self.api.secrets = {"stored": create_agent.BRAIN_ENTRY}
                    self.api.tools = {"hosted": create_agent.NOTE_TOOL, "checked": create_agent.checked_note()}
                    self.api.agents = [{"agent_id": "sample", "name": name} for name in create_agent.BRAIN_AGENTS.values()]
                plan = json.loads(self.brain(["--brain-plan"], "fixture\n"))
                targets = [plan["secret"], plan["tool"], *plan["agents"]]
                self.api.calls.clear()
                update = ["--update", "stored"] if seeded else []
                self.assertEqual(self.brain(["--brain-secret", *update], f"fixture\n{shared}\n"), "stored\n")
                tool = "checked" if seeded else self.brain(["--brain-tool"], "fixture\n").strip()
                for short in create_agent.BRAIN_AGENTS:
                    self.invoke([*(WITH_PROMPT if seeded else []), "--custom-llm", *(["--short-call"] if short else [])],
                                **{**CUSTOM, "FELSMATA_CALL_BRAIN_TOOL_ID": tool})
                sent = [f"{method} {create_agent.API}/{path}" for method, path, _ in self.api.calls if method != "GET"]
                self.assertEqual(sent, [target["request"] for target in targets if target["request"]])
                self.assertEqual(len(sent), 3 if seeded else 4)

    def test_the_checked_note_tool_is_created_only_when_the_workspace_has_none(self):
        self.api.tools["hosted"] = create_agent.NOTE_TOOL
        self.assertEqual(self.brain(["--brain-tool"], "fixture\n"), "new-note_item\n")
        self.assertEqual(self.api.tools, {"hosted": create_agent.NOTE_TOOL, "new-note_item": create_agent.checked_note()})
        self.api.calls.clear()
        for args in (["--brain-tool"], ["--brain-tool", "--update", "new-note_item"], ["--brain-tool", "--with-prompt"]):
            with self.subTest(args=args), self.assertRaises(SystemExit):
                self.brain(args, "fixture\n")
        self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))

    def test_custom_agents_connect_only_the_checked_tool_the_caller_names(self):
        for tools in ({}, {"hosted": create_agent.NOTE_TOOL}, {"other": create_agent.checked_note()}):
            with self.subTest(tools=list(tools)):
                self.api = ToolAPI()
                self.api.tools = dict(tools)
                with self.assertRaisesRegex(SystemExit, "登録状況"):
                    self.invoke(["--custom-llm"], **CUSTOM)
                self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))

    def test_custom_settings_reach_only_the_agent_that_carries_the_custom_name(self):
        server = CUSTOM
        for short, name in create_agent.BRAIN_AGENTS.items():
            flags = ["--custom-llm"] + (["--short-call"] if short else [])
            for args, agents in (
                (flags, [{"agent_id": "sample", "name": name}]),
                ([*WITH_PROMPT, *flags], []),
                ([*WITH_PROMPT, *flags], [{"agent_id": "sample", "name": "FELSMATA 通話（felsmata-api）"}]),
                ([*WITH_PROMPT, *flags], [{"agent_id": "other", "name": name}]),
            ):
                with self.subTest(args=args, agents=agents):
                    self.api = ToolAPI()
                    self.api.agents = agents
                    with self.assertRaisesRegex(SystemExit, "登録状況"):
                        self.invoke(args, **server)
                    self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))
        self.api = ToolAPI()
        self.api.agents = [{"agent_id": "other", "name": "FELSMATA 通話（felsmata-api）"}]
        self.invoke([])
        self.assertFalse(any(urlsplit(path).path == "agents" for _, path, _ in self.api.calls))

    def test_create_pins_model_and_connects_the_phone_note_and_three_webhooks(self):
        prompt = self.invoke([])
        self.assertEqual(prompt["llm"], "gpt-6.1-terra")
        self.assertEqual(prompt["backup_llm_config"], EXPECTED_BACKUP)
        self.assertEqual(prompt["tool_ids"], ["new-note_item", "new-find_times", "new-check_change", "new-task_detail"])
        self.assertEqual(prompt["prompt"], (create_agent.HERE / "system-prompt.md").read_text())
        self.assertEqual(self.api.tools["new-note_item"], create_agent.NOTE_TOOL)
        self.assertFalse(self.api.tools["new-note_item"]["expects_response"])
        for name, required, optional in (
            ("find_times", ["task"], {"day", "period", "after", "busy", "smallStep"}),
            ("check_change", ["task", "change"], {"until", "busy"}),
            ("task_detail", ["task"], set()),
        ):
            tool = self.api.tools["new-" + name]
            self.assertEqual(tool["type"], "webhook")
            self.assertEqual(tool["response_timeout_secs"], 5)
            self.assertEqual(tool["tool_error_handling_mode"], "hide")
            api = tool["api_schema"]
            self.assertEqual(api["url"], "https://felsmata-api.felsmata.workers.dev/v1/call-tools/" + name)
            self.assertEqual(api["method"], "POST")
            self.assertEqual(api["request_headers"], {"Authorization": {"variable_name": "secret__call_token"},
                                                      "X-Call-Id": {"variable_name": "secret__call_id"}})
            self.assertEqual(tool["dynamic_variables"]["dynamic_variable_placeholders"],
                             {"secret__call_id": "", "secret__call_token": ""})
            body = api["request_body_schema"]
            self.assertEqual(body["required"], required)
            self.assertEqual(set(body["properties"]), set(required) | optional)
            self.assertNotIn("secret__", json.dumps(body))
            if "busy" in optional:
                self.assertEqual(set(body["properties"]["busy"]["items"]["properties"]), {"start", "end"})
                self.assertRegex(body["properties"]["busy"]["description"], r"予定、食事、移動.*必ず入れる.*題名と場所は入れない")

    def test_update_preserves_the_current_voice_unless_overridden(self):
        for override, expected in [({}, "current"), ({"FELSMATA_VOICE_ID": "selected"}, "selected")]:
            self.api = ToolAPI()
            self.api.voice_id = "current"
            self.invoke(WITH_PROMPT, **override)
            self.assertEqual(self.api.saved["conversation_config"]["tts"]["voice_id"], expected)

    def test_one_offer_one_reply_and_no_fictional_work(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        self.assertLessEqual(len(prompt), 6396 // 2)
        self.assertLessEqual(len(prompt.encode()), 17206 // 2)
        for phrase in ("{{question_text}}", "{{question_options}}", "outcome", "聞き直さない", "unknowns",
                       "{{call_brief}}", "steps", "doneWhen", "background", "offers", "spoken",
                       "事実は一つ", "問いも一つ", "一案への「うん」は合意", "時刻を二つ並べない",
                       "プロジェクト", "何を、いつ、何分", "約2分", "最長90秒", "今夜に作業を足さない",
                       "find_times", "task_detail", "check_change", "確認画面"):
            self.assertIn(phrase, prompt)
        self.assertNotRegex(prompt, "今日は何個|聞いとるよ|どしたん|だけは同意にしない|check_slot|find_slots|secret__")
        examples = create_agent.PLACEHOLDERS
        self.assertEqual(json.loads(examples["question_options"]), [])
        for name in ("call_brief", "opening_line", "open_tasks", "proposed_plan", "next_action",
                     "task_kinds", "categories", "schedule", "now_local", "today_local", "bedtime"):
            self.assertIn(examples[name], ("", "なし"))

    def test_only_ringing_calls_have_the_device_limit_in_the_hosted_prompt(self):
        for args in ([], ["--summary"], WITH_PROMPT, [*WITH_PROMPT, "--summary"]):
            self.api = ToolAPI()
            prompt = self.invoke(args)["prompt"]
            self.assertNotIn("約30秒", prompt)
            self.assertRegex(prompt, r"声かけは最長90秒。一件に絞る。責めない。始めていない理由を聞かない")
            self.assertRegex(prompt, r"本人が始めた相談.*時間で切らない")
            config = self.api.saved["conversation_config"]
            if "--update" in args:
                self.assertNotIn("max_duration_seconds", config.get("conversation", {}))
            else:
                self.assertEqual(config["conversation"]["max_duration_seconds"], 600)

    def test_turn_down_and_stop_are_different(self):
        for args in ([], WITH_PROMPT):
            prompt = self.invoke(args)["prompt"]
            for phrase in ("「無理」「あとで」には理由を聞かず", "短くして今やるか、別の時間に回すか、どっちがええ？",
                           "一度だけ", "小さい一歩", "別の枠", "残りはあとで置き直すけん", "終わりの形", "叩き台の一歩", "15〜25分",
                           "二度目の断り", "押し返さず終える", "合意にはしない", "今は話せん"):
                self.assertIn(phrase, prompt)
            self.assertNotRegex(prompt, "どれが近い|引っかかり")

    def test_finish_by_restating_the_decision_without_a_closing_question(self):
        for args in ([], WITH_PROMPT, [*WITH_PROMPT, "--summary"]):
            self.api = ToolAPI()
            settings = self.invoke(args)
            prompt = settings["prompt"]
            self.assertRegex(prompt, r"doneWhen に達した番は end_call だけ.*締めの一言だけ.*決めたことの復唱.*返事を待たない")
            self.assertIn("締めの問いを足さない", prompt)
            self.assertEqual(settings["built_in_tools"]["end_call"], create_agent.END_CALL)
            self.assertRegex(create_agent.END_CALL["description"], r"締めの一言だけ.*ほかの発話を足さない.*ほかの用件を確かめる問いを挟まない")

    def test_the_call_ends_only_on_the_persons_reply_and_never_asks_for_more(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        self.assertRegex(prompt, r"終えるのは、本人の返事で doneWhen に達したときだけ")
        self.assertRegex(prompt, r"案を出した直後.*質問に答えた直後.*返事を待つ")
        self.assertRegex(prompt, r"予定の変更.*終えずに.*find_times.*一案")
        self.assertRegex(prompt, r"steps に残る問いのない段.*終える前に伝える")
        self.assertRegex(prompt, r"本人が言った予定は終わりまでの時間帯をすべて busy に渡し.*空く時間帯を本人に聞かない")
        self.assertRegex(prompt, r"決めたことの復唱.*新しい用件や締切を残したときだけ.*確認画面.*"
                                 r"何も決まっていなければ「またね」.*途中で切り上げたら「ええよ、またね」")
        self.assertRegex(prompt, r"「今は話せん」「切って」には締めの一言だけですぐ end_call")

    def test_rest_is_not_an_obstacle_and_rescheduling_requires_a_tool_result(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        self.assertRegex(prompt, r"今日は無理.*今日はここまで.*休む.*理由を聞かない")
        self.assertRegex(prompt, r"二度目の断り.*find_times.*枠だけ.*未確認.*明日.*言わない")
        self.assertRegex(prompt, r"終わりの形.*今の返事.*一歩.*ときだけ")
        self.assertRegex(prompt, r"smallStep.*15分未満.*そのまま")

    def test_deployed_voice_override_is_preserved(self):
        for args in ([], WITH_PROMPT, [*WITH_PROMPT, "--summary"]):
            self.api = ToolAPI()
            self.api.read_back = True
            self.invoke(args, FELSMATA_VOICE_ID="fixture-voice")
            self.assertEqual(self.api.saved["conversation_config"]["tts"]["voice_id"], "fixture-voice")

    def test_call_variables_match_prompt_on_create_and_update(self):
        for args in ([], WITH_PROMPT):
            prompt = self.invoke(args)["prompt"]
            agent = self.api.saved["conversation_config"]["agent"]
            placeholders = agent["dynamic_variables"]["dynamic_variable_placeholders"]
            names = set(re.findall(r"{{(\w+)}}", prompt))
            self.assertEqual(set(placeholders), names | {"opening_line", "secret__call_token", "secret__call_id"})
            self.assertNotIn("secret__", prompt)
            self.assertEqual(placeholders["user_name"], "")
            self.assertNotIn("{{user_name}} さん", prompt)
            self.assertIn("呼びかけ・復唱・記憶に使わない", prompt)
            self.assertEqual(placeholders["deadline_risk"], "締切までの見通しは未確認")
            self.assertNotIn("ゴール未設定", placeholders["open_tasks"])

    def test_offers_stay_short_and_candidates_stay_few(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        for phrase in ("何を、いつ、何分だけを言う。場所は言わない", "「今から20分」は時刻に直さない",
                       "添えるのは始めやすくなる事実を一つまで", "プロジェクトや一歩の目的は、聞かれたら",
                       "案への問いに答えたら、同じ番で案を時刻ごと言い直す", "本人の問いにはまず一言で答える",
                       "焦りや不満は一言で受け、今できる一歩を一つ出す", "済んだら steps の案に戻る",
                       "予定の変更や先にやる用件を聞いたら", "選ばない返事なら聞き直さず短い方を一案出す",
                       "先にやる用件は分数を一度聞き、終わりを after に渡す",
                       "本人が決めた新しい用件（「先方に期限を相談する」）は必ず渡す",
                       "本人が言った量や事情は次の一言に使う", "「できたら」「〜しかないかな」は保留。決定にも note_item にもしない"):
            self.assertIn(phrase, prompt)
        self.assertRegex(prompt, r"候補は steps の分だけ（2件まで）.*範囲を絞ったら.*その範囲を挙げ、自分の用件かをまとめて一度聞く")
        self.assertNotIn("場所の種類", prompt)

    def test_listening_does_not_pressure_or_diagnose(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        for phrase in ("讃岐弁", "2 文まで", "迎合", "遮らず", "途中", "引き止めない", "睡眠", "趣味",
                       "診断", "原因", "治療", "測定値", "記憶に残さない", "完了と決めつけない",
                       "時間帯", "その日だけ", "同意", "note_item"):
            self.assertIn(phrase, prompt)
        self.assertNotRegex(prompt, "必ずできる|正しいで|なんででき|ふりかえり|個数の相談|ゴール未設定")

    def test_sanuki_and_limits_apply_when_creating_or_updating(self):
        for args in ([], WITH_PROMPT):
            prompt = self.invoke(args)["prompt"]
            self.assertNotRegex(prompt, "関西弁|ワイ|ほなまたな|足りへん")
            for phrase in ("やけん", "一度に一案", "無理", "不足", "今日はここまで", "今は見送り", "未着", "本名"):
                self.assertIn(phrase, prompt)
            config = self.api.saved["conversation_config"]
            self.assertEqual(config["tts"]["model_id"], "eleven_v4_turbo")
            self.assertEqual(config["tts"]["voice_id"], create_agent.VOICE_ID)
            self.assertEqual(config["tts"]["speed"], 0.96)
            self.assertEqual(config["agent"]["first_message"], "{{opening_line}}")
            self.assertEqual(config["agent"]["language"], "ja")
            self.assertEqual(config["turn"]["turn_eagerness"], "patient")

    def test_stop_mentions_known_risk_once_without_reopening_the_call(self):
        for args in ([], WITH_PROMPT):
            prompt = self.invoke(args)["prompt"]
            self.assertIn("{{deadline_risk}}", prompt)
            self.assertRegex(prompt, r"休むときは.*不足や期限超過.*聞かれるのを待たず.*一件だけ")
            self.assertIn("すでに伝えた事実は繰り返さない", prompt)
            self.assertIn("進捗を報告した直後は古い見積もりを使わず", prompt)
            self.assertIn("作業名が出たらその作業だけ", prompt)
            self.assertIn("不足を引き算で求めない", prompt)
            self.assertIn("不明なら未確認と伝える", prompt)
            self.assertRegex(prompt, r"今は話せん.*締切の話も一切しない")
            self.assertNotIn("明日で間に合う？」と聞かれた場合だけ", prompt)

    def test_rest_uses_only_the_projection_for_that_decision(self):
        for args in ([], WITH_PROMPT):
            prompt = self.invoke(args)["prompt"]
            rule = "全部休むなら、その作業の休む場合の試算を見通しより優先"
            self.assertIn(rule, prompt)
            self.assertIn("見通しは check_change で確かめる", prompt)
            self.assertIn("余裕をみると", prompt)
            self.assertIn("一部だけ休む場合や朝だけに、全体の試算を使わない", prompt)
            self.assertIn("新しい予定", prompt)
            self.assertIn("「今日はここまで」「今は見送り」の作業を促さない", prompt)
            self.assertIn("下準備を新たに依頼しない", prompt)
            self.assertNotIn("必ず「見通し」欄を確認する", prompt)

    def test_spoken_style_change_never_replaces_attached_tools(self):
        config = create_agent.speech_config()
        self.assertNotIn("tool_ids", config["agent"]["prompt"])
        self.assertNotIn("tools", config["agent"]["prompt"])
        self.assertNotIn("conversation", config)
        self.assertEqual(config["agent"]["prompt"]["llm"], "gpt-6.1-terra")

    def test_existing_task_deadline_uses_plan_even_without_a_start(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        self.assertRegex(prompt, r"plan .*既存タスク.*締切.*due")
        self.assertIn("締切", create_agent.NOTE_TOOL["parameters"]["properties"]["group"]["description"])

    def test_update_changes_model_without_replacing_prompt(self):
        self.assertEqual(self.invoke(["--update", "sample"]), {
            "llm": "gpt-6.1-terra", "backup_llm_config": EXPECTED_BACKUP,
        })
        self.assertNotIn("dynamic_variables", self.api.saved["conversation_config"]["agent"])
        self.assertEqual(self.api.saved["platform_settings"], create_agent.PLATFORM_SETTINGS)
        self.assertEqual([path for _, path, _ in self.api.calls], ["agents/sample", "agents/sample"])

    def test_update_detaches_old_slot_clients_and_preserves_unrelated_tools(self):
        other = {"type": "client", "name": "other"}
        self.api.ids = ["other", "note", "old-check", "old-find"]
        self.api.tools = {"note": {"type": "client", "name": "note_item"}, "other": other,
                          "old-check": {"type": "client", "name": "check_slot"},
                          "old-find": {"type": "client", "name": "find_slots"}}
        prompt = self.invoke(WITH_PROMPT)
        self.assertEqual(prompt["llm"], "gpt-6.1-terra")
        self.assertEqual(prompt["backup_llm_config"], EXPECTED_BACKUP)
        self.assertEqual(prompt["prompt"], (create_agent.HERE / "system-prompt.md").read_text())
        self.assertEqual(prompt["tool_ids"], ["other", "note", "new-find_times", "new-check_change", "new-task_detail"])
        self.assertEqual(self.api.tools["note"], create_agent.NOTE_TOOL)
        self.assertEqual(self.api.tools["other"], other)
        self.assertFalse(any(method == "DELETE" or (method == "PATCH" and path.startswith("tools/old-"))
                             for method, path, _ in self.api.calls))
        self.api.calls.clear()
        webhook = self.api.tools["new-find_times"]
        self.api.tools["new-find_times"] = {**webhook, "api_schema": {**webhook["api_schema"], "request_headers": {}}}
        self.assertEqual(self.invoke(WITH_PROMPT)["tool_ids"], prompt["tool_ids"])
        self.assertEqual(self.api.tools["new-find_times"], create_agent.TOOLS["find_times"])
        self.assertFalse(any(method == "POST" or (method == "PATCH" and path == "tools/other")
                             for method, path, _ in self.api.calls))

    def test_only_prompt_update_rewrites_shared_tools(self):
        self.api.tools = {name: {**config, "description": "old"} for name, config in create_agent.TOOLS.items()}
        original = self.api.tools.copy()
        prompt = self.invoke([])
        self.assertEqual(prompt["tool_ids"], list(original))
        self.assertEqual([(method, path) for method, path, _ in self.api.calls if method != "GET"],
                         [("POST", "agents/create")])
        self.assertEqual(self.api.tools, original)
        self.invoke(["--update", "sample"])
        self.assertEqual(self.api.tools, original)
        self.invoke(WITH_PROMPT)
        self.assertEqual(self.api.tools, create_agent.TOOLS)
        self.assertEqual([path for method, path, _ in self.api.calls if method == "PATCH" and path.startswith("tools/")],
                         [f"tools/{name}" for name in original])

    def test_create_and_update_reuse_exact_name_and_kind_in_workspace(self):
        for args in [[], WITH_PROMPT]:
            with self.subTest(args=args):
                self.api = ToolAPI()
                self.api.tools = {"prefix": {"type": "webhook", "name": "find_times_extra"},
                                  "client": {"type": "client", "name": "find_times"},
                                  "existing": create_agent.TOOLS["find_times"]}
                prompt = self.invoke(args)
                self.assertEqual(prompt["tool_ids"], ["new-note_item", "existing", "new-check_change", "new-task_detail"])
                self.assertEqual(self.api.tools["client"]["type"], "client")

    def test_duplicate_name_stops_before_writing_any_tools(self):
        self.api.ids = ["note"]
        self.api.tools = {"note": create_agent.NOTE_TOOL, "a": create_agent.TOOLS["find_times"],
                          "b": create_agent.TOOLS["find_times"]}
        with self.assertRaisesRegex(SystemExit, "find_times"):
            self.invoke(WITH_PROMPT)
        self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))

    def test_rejects_a_different_webhook_target_before_writing(self):
        hook = create_agent.TOOLS["find_times"]
        for override in ({"url": "https://example.invalid/find_times"}, {"method": "GET"}, {"auth_connection": {"id": "other"}}):
            self.api = ToolAPI()
            self.api.tools = {"existing": {**hook, "api_schema": {**hook["api_schema"], **override}}}
            with self.assertRaisesRegex(SystemExit, "find_times"):
                self.invoke(WITH_PROMPT)
            self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))

    def test_summary_rejects_shared_webhook_without_call_headers(self):
        hook = create_agent.TOOLS["check_change"]
        self.api.tools = {"existing": {**hook, "api_schema": {**hook["api_schema"], "request_headers": {}}}}
        with self.assertRaisesRegex(SystemExit, "check_change"):
            self.invoke(["--summary"])
        self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))

    def test_rejects_overwriting_a_checked_note_tool(self):
        self.api.ids = ["checked"]
        self.api.tools = {"checked": create_agent.checked_note()}
        with self.assertRaisesRegex(SystemExit, "note_item"):
            self.invoke(WITH_PROMPT)
        self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))

    def test_readback_checks_the_brief_and_rejects_a_shared_header_value(self):
        self.invoke(WITH_PROMPT)
        agent = self.api.saved["conversation_config"]["agent"]
        placeholders = agent["dynamic_variables"]["dynamic_variable_placeholders"].copy()
        with patch.object(create_agent, "send", side_effect=self.api.send):
            for key in ("call_brief", "secret__call_token", "secret__call_id"):
                agent["dynamic_variables"] = {"dynamic_variable_placeholders": {**placeholders, key: "unexpected"}}
                with self.assertRaisesRegex(SystemExit, "初期値"):
                    create_agent.check_settings(self.api.saved, tools_key="fixture")
            agent["dynamic_variables"] = {"dynamic_variable_placeholders": placeholders}
            agent["prompt"]["prompt"] = "前の台本"
            with self.assertRaisesRegex(SystemExit, "台本"):
                create_agent.check_settings(self.api.saved, tools_key="fixture")

    def test_workspace_search_uses_next_page_and_ignores_prefix_match(self):
        replies = [
            {"tools": [{"id": "prefix", "tool_config": {"type": "webhook", "name": "task_detail_other"}}],
             "has_more": True, "next_cursor": "next+"},
            {"tools": [{"id": "match", "tool_config": create_agent.TOOLS["task_detail"]}]},
        ]
        with patch.object(create_agent, "send", side_effect=replies) as send:
            self.assertEqual(create_agent.workspace_tool_id("task_detail", "fixture"), "match")
            params = parse_qs(urlsplit(send.call_args.args[1]).query)
            self.assertEqual(params["cursor"], ["next+"])
            self.assertEqual(params["types"], ["webhook"])

    def test_readback_checks_the_tool_names_even_when_all_ids_are_present(self):
        self.api.ids = ["note", "check", "find", "detail"]
        self.api.tools = {"note": create_agent.NOTE_TOOL, "check": create_agent.TOOLS["check_change"],
                          "find": {"type": "client", "name": "other"}, "detail": create_agent.TOOLS["task_detail"]}
        with patch.object(create_agent, "send", side_effect=self.api.send):
            agent = self.api.send("GET", "agents/sample", None, "fixture")
            with self.assertRaisesRegex(SystemExit, "find_times"):
                create_agent.check_settings(agent, tools_key="fixture")

    def test_missing_tool_on_readback_fails(self):
        for args in [[], WITH_PROMPT]:
            for name in create_agent.TOOLS:
                with self.subTest(args=args, name=name):
                    self.api = ToolAPI()
                    self.api.omit = "new-" + name
                    with self.assertRaisesRegex(SystemExit, name) as failure:
                        self.invoke(args)
                    self.assertNotEqual(failure.exception.code, 0)

    def test_readback_with_wrong_or_missing_model_fails(self):
        for args in [[], ["--update", "sample"], WITH_PROMPT]:
            for model in ["deepseek-v41-flash", "other", None]:
                with self.subTest(args=args, model=model):
                    self.api = ToolAPI()
                    self.api.model = model
                    with self.assertRaisesRegex(SystemExit, r"prompt\.llm") as failure:
                        self.invoke(args)
                    self.assertNotEqual(failure.exception.code, 0)

    def test_readback_requires_exact_openai_backup_order(self):
        order = EXPECTED_BACKUP["order"]
        for args in [[], ["--update", "sample"], WITH_PROMPT]:
            for backup in [
                None, {"preference": "default"}, {"preference": "disabled"},
                {"preference": "default", "order": order}, {"preference": "override"},
                {"preference": "override", "order": order[::-1]},
                {"preference": "override", "order": order[:1]},
                {"preference": "override", "order": [*order, "deepseek-v41-flash"]},
                {"preference": "override", "order": [order[0], "gemini-3.5-flash"]},
                {"preference": "override", "order": [order[0], "gpt-4o"]},
            ]:
                with self.subTest(args=args, backup=backup):
                    self.api = ToolAPI()
                    self.api.backup = backup
                    with self.assertRaisesRegex(SystemExit, r"prompt\.backup_llm_config"):
                        self.invoke(args)


if __name__ == "__main__":
    unittest.main()
