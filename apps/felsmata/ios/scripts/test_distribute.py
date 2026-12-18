"""配布の待ち方の検査。実行: python3 -m unittest discover -s apps/felsmata/ios/scripts"""

import unittest

from distribute import next_step


def build(state: str, internal: str | None) -> dict:
    return {"id": "sample-build", "state": state, "internal": internal}


class NextStepTest(unittest.TestCase):
    def test_waits_until_the_build_can_be_tested(self):
        self.assertEqual(next_step(None), "wait")
        self.assertEqual(next_step(build("PROCESSING", None)), "wait")
        self.assertEqual(next_step(build("VALID", None)), "wait")
        self.assertEqual(next_step(build("VALID", "PROCESSING")), "wait")

    def test_adds_only_a_build_that_is_ready(self):
        self.assertEqual(next_step(build("VALID", "READY_FOR_BETA_TESTING")), "add")
        self.assertEqual(next_step(build("VALID", "IN_BETA_TESTING")), "done")

    def test_stops_when_apple_rejects_the_build(self):
        self.assertEqual(next_step(build("INVALID", None)), "stopped")
        self.assertEqual(next_step(build("VALID", "MISSING_EXPORT_COMPLIANCE")), "stopped")


if __name__ == "__main__":
    unittest.main()
