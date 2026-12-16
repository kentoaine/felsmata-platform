import io
import sys
import unittest
from unittest.mock import patch

import create_agent


def agent(llm="gpt-6.1-terra"):
    return {
        "platform_settings": create_agent.PLATFORM_SETTINGS,
        "conversation_config": {"agent": {"prompt": {"llm": llm, "tool_ids": ["note"]}}},
    }


class AgentSettingsTests(unittest.TestCase):
    def invoke(self, args, replies):
        with (
            patch.object(create_agent, "send", side_effect=replies) as send,
            patch.object(create_agent.os, "environ", {"FELSMATA_AGENT_LLM": "other"}),
            patch.object(sys, "argv", ["create_agent.py", "--key-from-stdin", *args]),
            patch.object(sys, "stdin", io.StringIO("fixture\n")),
            patch.object(sys, "stdout", io.StringIO()) as output,
        ):
            create_agent.main()
        self.assertEqual(output.getvalue(), "sample\n")
        self.assertEqual(send.call_args.args[:2], ("GET", "agents/sample"))
        return {(call.args[0], call.args[1]): call.args[2] for call in send.call_args_list}

    def test_create_pins_model_and_connects_note_tool(self):
        calls = self.invoke([], [{"id": "note"}, {"agent_id": "sample"}, agent()])
        prompt = calls["POST", "agents/create"]["conversation_config"]["agent"]["prompt"]
        self.assertEqual(prompt["llm"], "gpt-6.1-terra")
        self.assertEqual(prompt["tool_ids"], ["note"])
        self.assertEqual(prompt["prompt"], (create_agent.HERE / "system-prompt.md").read_text())

    def test_update_changes_model_without_replacing_prompt(self):
        calls = self.invoke(["--update", "sample"], [{}, agent()])
        body = calls["PATCH", "agents/sample"]
        self.assertEqual(body["conversation_config"]["agent"]["prompt"], {"llm": "gpt-6.1-terra"})
        self.assertEqual(body["platform_settings"], create_agent.PLATFORM_SETTINGS)
        self.assertNotIn(("PATCH", "tools/note"), calls)

    def test_update_with_prompt_applies_model_prompt_and_note_tool(self):
        calls = self.invoke(
            ["--update", "sample", "--with-prompt"],
            [agent("other"), {"tool_config": {"name": "note_item"}}, {}, {}, agent()],
        )
        prompt = calls["PATCH", "agents/sample"]["conversation_config"]["agent"]["prompt"]
        self.assertEqual(prompt["llm"], "gpt-6.1-terra")
        self.assertEqual(prompt["prompt"], (create_agent.HERE / "system-prompt.md").read_text())
        self.assertEqual(calls["PATCH", "tools/note"], {"tool_config": create_agent.NOTE_TOOL})

    def test_readback_with_wrong_or_missing_model_fails(self):
        for args, replies in [
            ([], [{"id": "note"}, {"agent_id": "sample"}, agent("other")]),
            (["--update", "sample"], [{}, agent("other")]),
            (["--update", "sample"], [{}, {"platform_settings": create_agent.PLATFORM_SETTINGS}]),
            (["--update", "sample", "--with-prompt"], [agent(), {"tool_config": create_agent.NOTE_TOOL}, {}, {}, agent("other")]),
        ]:
            with self.subTest(args=args):
                with self.assertRaisesRegex(SystemExit, r"prompt\.llm") as failure:
                    self.invoke(args, replies)
                self.assertNotEqual(failure.exception.code, 0)


if __name__ == "__main__":
    unittest.main()
