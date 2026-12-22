import io
import re
import sys
import unittest
from urllib.parse import parse_qs, urlsplit
from unittest.mock import patch

import create_agent


WITH_PROMPT = ["--update", "sample", "--with-prompt"]
EXPECTED_BACKUP = {"preference": "override", "order": ["gpt-6.1-sol", "gpt-6-luna"]}


class ToolAPI:
    def __init__(self):
        self.tools = {}
        self.ids = []
        self.saved = None
        self.omit = None
        self.model = "gpt-6.1-terra"
        self.backup = EXPECTED_BACKUP
        self.calls = []

    def send(self, method, path, body, key):
        self.calls.append((method, path, body))
        url = urlsplit(path)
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
            ids = [tool_id for tool_id in self.ids if not self.saved or tool_id != self.omit]
            prompt = {"llm": self.model, "tool_ids": ids}
            if self.backup is not None:
                prompt["backup_llm_config"] = self.backup
            return {
                "platform_settings": create_agent.PLATFORM_SETTINGS,
                "conversation_config": {"agent": {"prompt": prompt}},
            }
        if (method, path) in [("POST", "agents/create"), ("PATCH", "agents/sample")]:
            self.saved = body
            self.ids = create_agent.agent_prompt(body).get("tool_ids", self.ids)
            return {"agent_id": "sample"}
        raise AssertionError("想定外の呼び出し")


class AgentSettingsTests(unittest.TestCase):
    def setUp(self):
        self.api = ToolAPI()

    def invoke(self, args):
        with (
            patch.object(create_agent, "send", side_effect=self.api.send),
            patch.object(create_agent.os, "environ", {"FELSMATA_AGENT_LLM": "other"}),
            patch.object(sys, "argv", ["create_agent.py", "--key-from-stdin", *args]),
            patch.object(sys, "stdin", io.StringIO("fixture\n")),
            patch.object(sys, "stdout", io.StringIO()) as output,
        ):
            create_agent.main()
        self.assertEqual(output.getvalue(), "sample\n")
        self.assertIn(("GET", "agents/sample", None), self.api.calls)
        return create_agent.agent_prompt(self.api.saved)

    def test_create_pins_model_and_connects_three_client_tools(self):
        prompt = self.invoke([])
        self.assertEqual(prompt["llm"], "gpt-6.1-terra")
        self.assertEqual(prompt["backup_llm_config"], EXPECTED_BACKUP)
        self.assertEqual(prompt["tool_ids"], ["new-note_item", "new-check_slot", "new-find_slots"])
        self.assertEqual(prompt["prompt"], (create_agent.HERE / "system-prompt.md").read_text())
        self.assertEqual(self.api.tools["new-note_item"], create_agent.NOTE_TOOL)
        self.assertFalse(self.api.tools["new-note_item"]["expects_response"])
        for name, argument, required in [("check_slot", "start", ["start"]), ("find_slots", "after", [])]:
            tool = self.api.tools["new-" + name]
            self.assertEqual(tool["type"], "client")
            self.assertTrue(tool["expects_response"])
            self.assertIn(tool["response_timeout_secs"], range(5, 9))
            self.assertEqual(tool["parameters"]["required"], required)
            properties = tool["parameters"]["properties"]
            self.assertEqual(properties[argument]["type"], "string")
            self.assertEqual(properties["minutes"]["type"], "integer")
            self.assertEqual(set(properties), {argument, "minutes"})
            self.assertIn("行動の分数", properties["minutes"]["description"])
            self.assertIn("省略時は25", properties["minutes"]["description"])
            self.assertIn("指定した分数", tool["description"])

    def test_count_agreement_and_health_boundaries(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        for phrase in ("今日は何個、どの行動を、何時から", "仮置き", "minutes は案にある行動の分数",
                       "時間から個数を逆算しない", "時間が来ても完了と決めつけない",
                       "省略を取り消す", "最初の開始時刻を上書きしない", "5 分たっても",
                       "体調を決めつけず", "診断・原因の断定・治療や効果の約束をしない",
                       "要約、記憶に残さない"):
            self.assertIn(phrase, prompt)
        self.assertNotRegex(prompt, "minutes は必ず 25|25分で終わる|基準の式|短くする・長くする|25分やる")
        examples = create_agent.PLACEHOLDERS
        self.assertIn("今日は1個", examples["proposed_plan"])
        self.assertIn("残り3個、次は", examples["open_tasks"])
        for key in ("proposed_plan", "task_kinds", "task_weights", "open_tasks", "deadline_risk"):
            self.assertNotRegex(examples[key], r"\d+分|倍率|計算式|所要時間")

    def test_call_variables_match_prompt_on_create_and_update(self):
        for args in ([], WITH_PROMPT):
            prompt = self.invoke(args)["prompt"]
            agent = self.api.saved["conversation_config"]["agent"]
            placeholders = agent["dynamic_variables"]["dynamic_variable_placeholders"]
            names = set(re.findall(r"{{(\w+)}}", prompt))
            self.assertEqual(set(placeholders), names | {"opening_line"})
            self.assertEqual(placeholders["deadline_risk"], "締切が迫っているものはない")
            self.assertNotIn("ゴール未設定", placeholders["open_tasks"])

    def test_deferral_respects_choice_sleep_and_health(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        self.assertNotRegex(prompt, "ゴール未設定|何ができたら終わり|増やす案は出さない")
        for phrase in ("何をどれだけやるか（中身と量）", "寝る時刻を越えて作業を勧めない",
                       "締切が迫っているタスクの次の 1 個", "段階やその理由は話さない"):
            self.assertIn(phrase, prompt)
        response = prompt.split("# 弱音・見送りへの応え方")[1].split("# 拾う")[0]
        for phrase in ("気持ちを 1 文", "さらに小さく", "今日の別の時刻", "相談できる相手", "2 手まで",
                       "翌日の開始時刻と個数", "合意した時刻だけを plan の start", "そこで引く",
                       "体調不良を明言したら、作業は勧めない", "連絡や相談", "通話中に 1 回だけ", "個数を推測しない"):
            self.assertIn(phrase, response)
        self.assertNotRegex(response, "治す|治る|処方する|予防できる|診断する|必ず|！")

    def test_existing_task_deadline_uses_plan_even_without_a_start(self):
        prompt = self.invoke(WITH_PROMPT)["prompt"]
        self.assertRegex(prompt, r"plan: .*既存タスク.*締切.*due")
        self.assertIn("締切", create_agent.NOTE_TOOL["parameters"]["properties"]["group"]["description"])

    def test_update_changes_model_without_replacing_prompt(self):
        self.assertEqual(self.invoke(["--update", "sample"]), {
            "llm": "gpt-6.1-terra", "backup_llm_config": EXPECTED_BACKUP,
        })
        self.assertNotIn("dynamic_variables", self.api.saved["conversation_config"]["agent"])
        self.assertEqual(self.api.saved["platform_settings"], create_agent.PLATFORM_SETTINGS)
        self.assertEqual([path for _, path, _ in self.api.calls], ["agents/sample", "agents/sample"])

    def test_update_with_prompt_preserves_attached_ids_and_creates_only_missing_tools(self):
        other = {"type": "client", "name": "other"}
        self.api.ids = ["other", "note"]
        self.api.tools = {"note": {"type": "client", "name": "note_item"}, "other": other}
        prompt = self.invoke(WITH_PROMPT)
        self.assertEqual(prompt["llm"], "gpt-6.1-terra")
        self.assertEqual(prompt["backup_llm_config"], EXPECTED_BACKUP)
        self.assertEqual(prompt["prompt"], (create_agent.HERE / "system-prompt.md").read_text())
        self.assertEqual(prompt["tool_ids"], ["other", "note", "new-check_slot", "new-find_slots"])
        self.assertEqual(self.api.tools["note"], create_agent.NOTE_TOOL)
        self.assertEqual(self.api.tools["other"], other)
        self.api.calls.clear()
        self.api.tools["new-check_slot"] = {"name": "check_slot", "type": "client", "expects_response": False}
        self.assertEqual(self.invoke(WITH_PROMPT)["tool_ids"], prompt["tool_ids"])
        self.assertTrue(self.api.tools["new-check_slot"]["expects_response"])
        self.assertFalse(any(method == "POST" or (method == "PATCH" and path == "tools/other")
                             for method, path, _ in self.api.calls))

    def test_create_and_update_reuse_exact_name_in_workspace(self):
        for args in [[], WITH_PROMPT]:
            with self.subTest(args=args):
                self.api = ToolAPI()
                self.api.tools = {"prefix": {"type": "client", "name": "find_slots_extra"},
                                  "existing": {"type": "client", "name": "find_slots"}}
                prompt = self.invoke(args)
                self.assertEqual(prompt["tool_ids"], ["new-note_item", "new-check_slot", "existing"])
                self.assertTrue(self.api.tools["existing"]["expects_response"])

    def test_duplicate_name_stops_before_writing_any_tools(self):
        self.api.ids = ["note"]
        self.api.tools = {"note": create_agent.NOTE_TOOL, "a": {"type": "client", "name": "find_slots"},
                          "b": {"type": "client", "name": "find_slots"}}
        with self.assertRaisesRegex(SystemExit, "find_slots"):
            self.invoke(WITH_PROMPT)
        self.assertTrue(all(method == "GET" for method, _, _ in self.api.calls))

    def test_workspace_search_uses_next_page_and_ignores_prefix_match(self):
        replies = [
            {"tools": [{"id": "prefix", "tool_config": {"type": "client", "name": "check_slot_other"}}],
             "has_more": True, "next_cursor": "next+"},
            {"tools": [{"id": "match", "tool_config": {"type": "client", "name": "check_slot"}}]},
        ]
        with patch.object(create_agent, "send", side_effect=replies) as send:
            self.assertEqual(create_agent.workspace_tool_id("check_slot", "fixture"), "match")
            self.assertEqual(parse_qs(urlsplit(send.call_args.args[1]).query)["cursor"], ["next+"])

    def test_readback_checks_the_tool_names_even_when_all_ids_are_present(self):
        self.api.ids = ["note", "check", "find"]
        self.api.tools = {"note": create_agent.NOTE_TOOL, "check": create_agent.TOOLS["check_slot"],
                          "find": {"type": "client", "name": "other"}}
        with patch.object(create_agent, "send", side_effect=self.api.send):
            agent = self.api.send("GET", "agents/sample", None, "fixture")
            with self.assertRaisesRegex(SystemExit, "find_slots"):
                create_agent.check_settings(agent, tools_key="fixture")

    def test_missing_tool_on_readback_fails(self):
        for args in [[], WITH_PROMPT]:
            for name in ["note_item", "check_slot", "find_slots"]:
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
