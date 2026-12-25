"""配布の待ち方の検査。実行: python3 -m unittest discover -s apps/felsmata/ios/scripts"""

import hashlib
import json
import os
import pathlib
import plistlib
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs

from distribute import BUNDLE, TEAM, VERSION, check_archive, check_target, distribute, find_build, main, next_step


def build(state: str, internal: str | None, *groups: str) -> dict:
    return {"id": "sample-build", "state": state, "internal": internal, "groups": set(groups)}


class NextStepTest(unittest.TestCase):
    def test_waits_until_the_build_can_be_tested(self):
        self.assertEqual(next_step(None, "mine"), "wait")
        self.assertEqual(next_step(build("PROCESSING", None), "mine"), "wait")
        self.assertEqual(next_step(build("VALID", None), "mine"), "wait")
        self.assertEqual(next_step(build("VALID", "PROCESSING"), "mine"), "wait")
        self.assertEqual(next_step(build("VALID", "READY_FOR_BETA_TESTING", "mine"), "mine"), "wait")

    def test_adds_only_a_build_that_is_ready(self):
        self.assertEqual(next_step(build("VALID", "READY_FOR_BETA_TESTING"), "mine"), "add")
        self.assertEqual(next_step(build("VALID", "IN_BETA_TESTING"), "mine"), "add")
        self.assertEqual(next_step(build("VALID", "IN_BETA_TESTING", "mine"), "mine"), "done")
        self.assertEqual(next_step(build("VALID", "IN_BETA_TESTING", "other"), "mine"), "stopped")
        self.assertEqual(next_step(build("VALID", "IN_BETA_TESTING", "mine", "other"), "mine"), "stopped")

    def test_stops_when_apple_rejects_the_build(self):
        self.assertEqual(next_step(build("INVALID", None), "mine"), "stopped")
        self.assertEqual(next_step(build("VALID", "MISSING_EXPORT_COMPLIANCE"), "mine"), "stopped")


class InternalAudienceTest(unittest.TestCase):
    def setUp(self):
        self.config = {
            "bundle_id": BUNDLE, "team_id": TEAM, "distribution": "internal", "app_id": "app",
            "internal_group_name": "本人", "internal_group_id": "mine", "api_key": {},
        }
        self.app = {"data": {"id": "app", "attributes": {"bundleId": BUNDLE}}}
        self.attrs = {"name": "本人", "isInternalGroup": True, "hasAccessToAllBuilds": False}
        self.groups = {"data": [{"id": "mine", "type": "betaGroups", "attributes": self.attrs}]}
        self.testers = {"data": [{"type": "betaTesters", "id": "single"}]}

    def check(self):
        with patch("distribute.call", side_effect=[self.app, self.groups, self.testers]) as call:
            result = check_target(self.config)
            self.assertTrue(all(len(inv.args) == 2 for inv in call.call_args_list))
            return result

    def test_checks_an_internal_group_with_one_member_without_writing(self):
        self.assertEqual(self.check(), ("single",))
        self.testers["data"].append({"type": "betaTesters", "id": "another"})
        with self.assertRaises(SystemExit):
            self.check()
        self.testers["data"] = []
        with self.assertRaises(SystemExit):
            self.check()

    def test_rejects_incomplete_or_unexpected_responses(self):
        self.groups["links"] = {"next": "more"}
        with self.assertRaises(SystemExit):
            self.check()
        self.groups.pop("links")
        self.testers["meta"] = {"paging": {"total": 2}}
        with self.assertRaises(SystemExit):
            self.check()

    def test_no_other_automatic_group(self):
        other = {**self.attrs, "name": "チーム", "hasAccessToAllBuilds": True}
        self.groups["data"].append({"id": "other", "type": "betaGroups", "attributes": other})
        with self.assertRaises(SystemExit):
            self.check()
        other["hasAccessToAllBuilds"] = False
        self.assertEqual(self.check(), ("single",))

    def allow_pair(self):
        self.testers["data"].append({"type": "betaTesters", "id": "another"})
        audience = ["app", "mine", ["another", "single"]]
        self.config["approved_pair"] = hashlib.sha256(json.dumps(audience).encode()).hexdigest()

    def test_exact_pair_is_independent_of_apple_response_order(self):
        self.allow_pair()
        self.assertEqual(self.check(), ("another", "single"))
        self.testers["data"].reverse()
        self.assertEqual(self.check(), ("another", "single"))

    def test_paired_release_blocks_changes_to_the_group_or_members(self):
        self.allow_pair()
        for ids in [[], ["single"], ["single", "single"], ["single", "third"], ["single", "another", "third"]]:
            with self.subTest(count=len(ids)), self.assertRaises(SystemExit):
                self.testers["data"] = [{"id": member, "type": "betaTesters"} for member in ids]
                self.check()
        self.testers["data"] = [{"id": member, "type": "betaTesters"} for member in ["another", "single"]]
        self.config["internal_group_id"] = "other"
        self.groups["data"][0]["id"] = "other"
        with self.assertRaises(SystemExit):
            self.check()

    def test_pair_must_not_receive_other_builds_automatically(self):
        self.allow_pair()
        for value in [True, None]:
            with patch.dict(self.attrs, {"hasAccessToAllBuilds": value}), self.assertRaises(SystemExit):
                self.check()

    def test_empty_pair_approval_cannot_fall_back_to_a_single_recipient(self):
        self.config["approved_pair"] = ""
        with self.assertRaises(SystemExit):
            self.check()

    def test_pair_fingerprint_command_is_read_only_and_matches_preflight(self):
        self.allow_pair()
        expected = self.config.pop("approved_pair")
        results = [self.app, self.groups, self.testers]
        with patch.object(pathlib.Path, "read_text", return_value=json.dumps(self.config)), \
                patch("distribute.call", side_effect=results * 2) as call, patch("builtins.print") as log:
            with patch("sys.argv", ["distribute.py", "config", "--pair-fingerprint"]):
                main()
            log.assert_called_once_with(expected)
            with patch.dict(os.environ, {"FELSMATA_APPROVED_PAIR": expected}), \
                    patch("sys.argv", ["distribute.py", "config", "--preflight"]):
                main()
            log.assert_called_with("FELSMATA 内部グループ2人を確認しました。")
            self.assertTrue(all(len(inv.args) == 2 for inv in call.call_args_list))

    def test_replacement_before_pair_assignment_stops_the_write(self):
        self.allow_pair()
        changed = {"data": [{"type": "betaTesters", "id": item} for item in ("another", "third")]}
        results = [self.app, self.groups, self.testers, self.app, self.groups, changed]
        with patch("distribute.call", side_effect=results) as call, \
                patch("distribute.find_build", return_value=build("VALID", "READY_FOR_BETA_TESTING")), \
                self.assertRaises(SystemExit):
            distribute(self.config, "100")
        self.assertEqual(call.call_count, 6)
        self.assertTrue(all(len(inv.args) == 2 for inv in call.call_args_list))

    def test_different_app_or_group_is_never_used(self):
        for obj, name, value in [
            (self.config, "bundle_id", "example.other"),
            (self.config, "team_id", "another"),
            (self.config, "distribution", "external"),
            (self.app["data"]["attributes"], "bundleId", "example.other"),
            (self.attrs, "isInternalGroup", False), (self.attrs, "name", "チーム"),
            (self.config, "internal_group_id", "other"),
        ]:
            with self.subTest(name=name), patch.dict(obj, {name: value}), self.assertRaises(SystemExit):
                self.check()

    @patch("distribute.call")
    def test_reading_a_build_checks_identity_audience_and_relationships(self, call):
        attrs = {"version": "100", "processingState": "VALID", "expired": False, "buildAudienceType": "INTERNAL_ONLY"}
        rels = {"betaGroups": self.groups, "individualTesters": {"data": []}, "buildBetaDetail": {"data": {"id": "detail"}}}
        call.return_value = {
            "data": [{"id": "sample-build", "type": "builds", "attributes": attrs, "relationships": rels}],
            "included": [{"id": "mine", "type": "betaGroups", "attributes": self.attrs},
                         {"id": "detail", "type": "buildBetaDetails", "attributes": {"internalBuildState": "IN_BETA_TESTING"}}],
        }
        self.assertEqual(find_build({}, "app", "100"), build("VALID", "IN_BETA_TESTING", "mine"))
        params = parse_qs(call.call_args.args[1].partition("?")[2])
        self.assertEqual(params["filter[preReleaseVersion.platform]"], ["IOS"])
        self.assertEqual(params["filter[preReleaseVersion.version]"], [VERSION])
        self.assertEqual(params["filter[app]"], ["app"])
        for name, value in [("expired", True), ("buildAudienceType", "APP_STORE_ELIGIBLE"), ("version", "101")]:
            with self.subTest(name=name), patch.dict(attrs, {name: value}), self.assertRaises(SystemExit):
                find_build({}, "app", "100")
        rels["individualTesters"] = self.testers
        with self.assertRaises(SystemExit):
            find_build({}, "app", "100")

    @patch("distribute.time.sleep")
    @patch("distribute.call")
    @patch("distribute.check_target")
    @patch("distribute.find_build")
    def test_delayed_assignment_is_verified_and_never_repeated(self, find, target, call, sleep):
        target.return_value = ("single",)
        ready = build("VALID", "READY_FOR_BETA_TESTING")
        find.side_effect = [ready, ready, build("VALID", "IN_BETA_TESTING"), build("VALID", "IN_BETA_TESTING", "mine")]
        with patch("builtins.print") as log:
            distribute(self.config, "100")
        self.assertEqual(sleep.call_count, 3)
        self.assertEqual(target.call_count, 3)
        call.assert_called_once_with({}, "builds/sample-build/relationships/betaGroups",
                                     {"data": [{"type": "betaGroups", "id": "mine"}]})
        log.assert_called_once()

    @patch("distribute.call")
    def test_member_swap_prevents_distribution(self, call):
        with patch("distribute.check_target", side_effect=[("single",), ("different",)]), \
                patch("distribute.find_build", return_value=build("VALID", "READY_FOR_BETA_TESTING")), \
                self.assertRaises(SystemExit):
            distribute(self.config, "100")
        call.assert_not_called()

    def test_archive_requires_matching_main_app_watch_and_extensions(self):
        with tempfile.TemporaryDirectory() as directory:
            root = pathlib.Path(directory)
            app = root / "Products/Applications/FELSMATA.app"
            for path, suffix in [(app, ""), (app / "Watch/Watch.app", ".watchkitapp"),
                                 (app / "PlugIns/Share.appex", ".share"), (app / "PlugIns/Live.appex", ".liveactivity")]:
                path.mkdir(parents=True)
                (path / "Info.plist").write_bytes(plistlib.dumps({
                    "CFBundleVersion": "100", "CFBundleShortVersionString": VERSION,
                    "CFBundleIdentifier": BUNDLE + suffix, "CFBundleDisplayName": "FELSMATA",
                }))
            check_archive(root, "100")
            with self.assertRaises(SystemExit):
                check_archive(root, "101")
            display = app / "Watch/Watch.app/Info.plist"
            display.write_bytes(plistlib.dumps({**plistlib.loads(display.read_bytes()), "CFBundleDisplayName": "別名"}))
            with self.assertRaises(SystemExit):
                check_archive(root, "100")


if __name__ == "__main__":
    unittest.main()
