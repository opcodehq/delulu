import json
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from delulu_sdk import verify_completion_webhook

fixture = json.loads((Path(__file__).resolve().parents[2] / "sdk/test/completion-fixtures.json").read_text())
events = fixture["events"]


def verify(name="post", **options):
    event = events[name]
    args = dict(secret=fixture["secret"], workspace_id="workspace_fixture",
                headers=event["headers"], body=event["body"].encode())
    return verify_completion_webhook(**(args | options))


@patch("time.time", return_value=fixture["stamp"])
class CompletionTests(TestCase):
    def test_signed_raw_bytes_and_rotation(self, clock):
        headers = {key.title(): value for key, value in events["post"]["headers"].items()}
        headers["Svix-Signature"] = events["analytics"]["headers"]["svix-signature"] + " " + headers["Svix-Signature"]
        self.assertEqual(verify(headers=headers), json.loads(events["post"]["body"]))
        with self.assertRaises(ValueError):
            verify("analytics")
        self.assertEqual(verify("analytics", analytics=True), json.loads(events["analytics"]["body"]))

    def test_rejections(self, clock):
        headers = events["post"]["headers"]
        for options in [
            dict(secret="whsec_d3Jvbmc="),
            dict(secret=""),
            dict(workspace_id="other"),
            dict(body=events["post"]["body"].strip().encode()),
            dict(body=bytes(65537)),
            dict(headers={}),
            dict(headers=headers | {"svix-signature": "v1,bad, " + headers["svix-signature"]}),
        ]:
            with self.assertRaisesRegex(ValueError, "^Invalid completion webhook$"):
                verify(**options)
        for key, value in events["post"]["headers"].items():
            with self.assertRaises(ValueError):
                verify(headers=events["post"]["headers"] | {key.title(): value})
        for name in ("version", "badCount", "badWindow", "invalid", "id", "date", "status"):
            with self.assertRaises(ValueError):
                verify(name, analytics=True)
        for offset in (-301, 301):
            clock.return_value = fixture["stamp"] + offset
            with self.assertRaises(ValueError):
                verify()
