import inspect
import json
from pathlib import Path
from typing import get_type_hints
import unittest
from unittest.mock import patch

from delulu_sdk import Client


class OperationTests(unittest.TestCase):
    def test_every_method_dispatches_its_declared_route(self):
        client = Client("https://example.test")
        spec = Path(__file__).resolve().parents[2] / "sdk" / "openapi.json"
        routes = {
            data["operationId"]: (verb.upper(), path, data)
            for path, entry in json.loads(spec.read_text())["paths"].items()
            for verb, data in entry.items()
        }
        self.assertEqual(set(routes), set(client.operations))
        with patch.object(client, "_request") as send:
            for operation, method in client.operations.items():
                with self.subTest(operation=operation):
                    invoke = getattr(client, method)
                    self.assertIn("return", get_type_hints(invoke))
                    args = {key: {} if key == "body" else key for key in inspect.signature(invoke).parameters}
                    send.reset_mock()
                    invoke(**args)
                    send.assert_called_once()
                    verb, path = send.call_args.args
                    kwargs = send.call_args.kwargs
                    expected_verb, expected_path, data = routes[operation]
                    self.assertEqual((verb, path), (expected_verb, expected_path))
                    self.assertEqual("body" in kwargs, "requestBody" in data)
                    for location, key in (("path", "params"), ("query", "query")):
                        fields = {p["name"] for p in data.get("parameters", []) if p["in"] == location}
                        self.assertEqual(set(kwargs[key]), fields)
                    self.assertNotIn("{", path.format(**kwargs["params"]))
                    self.assertIn(verb, {"GET", "POST", "DELETE", "PATCH", "PUT"})
                    self.assertEqual(kwargs["authenticated"], operation not in {
                        "publicShares.brand", "publicShares.comment", "publicShares.view", "publicBrands.get"
                    })
                    self.assertEqual(set(args), set(kwargs["params"].values()) |
                                     set(kwargs["query"].values()) | ({"body"} if "body" in kwargs else set()))
