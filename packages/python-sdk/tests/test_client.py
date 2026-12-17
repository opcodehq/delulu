import inspect
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from delulu_sdk import ApiError, Client, ProtocolError


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def respond(self):
        size = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(size)
        if self.command == "PUT":
            self.server.upload_headers = self.headers
        self.server.calls.append((self.command, self.path, self.headers.get("Authorization"), body))
        status, data, headers = self.server.reply
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = respond


class LocalServer(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.url = f"http://127.0.0.1:{cls.server.server_port}"
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join()

    def setUp(self):
        self.server.calls = []
        self.server.reply = (200, b'{"data":[]}', {})
        self.client = Client(self.url, token="fixture")


class ClientTests(LocalServer):
    def test_wix_selection(self):
        options = {
            "provider": "wix", "status": "draft",
            "categoryIds": ["713b0221-bbd2-4b1d-b881-8ef70d2afed0"],
            "tagIds": ["ee1b1df3-14e3-4ae1-9e55-3f7cb93b5f1b"],
        }
        self.server.reply = (200, json.dumps({"options": options}).encode(), {})
        receipt = self.client.articles_publish(workspace_id="ws", id="article", body={
            "expectedVersion": 2, "operation": "create", "connectionId": "site",
            "idempotencyKey": "wix-send", "options": options,
        })
        self.assertEqual(receipt["options"], options)
        self.assertEqual(json.loads(self.server.calls[0][3])["options"], options)

    def test_article_cursor(self):
        self.server.reply = (200, b'{"data":[],"nextCursor":null}', {})
        page = self.client.articles_list(workspace_id="ws", cursor="articles:ws:123:abc")
        self.assertIsNone(page["nextCursor"])
        self.assertEqual(self.server.calls[0][1], "/v1/workspaces/ws/articles?cursor=articles%3Aws%3A123%3Aabc")

    def test_channel_publish_and_resolution(self):
        selection = {"destinationIds": ["one", "two"], "expectedVersion": 2,
                     "options": {"silent": True}, "idempotencyKey": "launch",
                     "scheduledAt": "2030-01-01T12:00:00Z"}
        resolution = {"outcome": "sent", "remoteMessageId": "1234567890123456789"}
        self.client.channel_messages_send(workspace_id="ws", id="draft", body=selection)
        self.client.channel_messages_resolve(workspace_id="ws", id="draft", delivery_id="receipt", body=resolution)
        self.client.channel_messages_list(workspace_id="ws", cursor="ws:123:abc")
        deliveries = "/v1/workspaces/ws/channel-messages/draft/deliveries"
        self.assertEqual([(method, path, auth, json.loads(body) if body else None)
                          for method, path, auth, body in self.server.calls], [
            ("POST", deliveries, "Bearer fixture", selection),
            ("POST", deliveries + "/receipt/resolve", "Bearer fixture", resolution),
            ("GET", "/v1/workspaces/ws/channel-messages?cursor=ws%3A123%3Aabc", "Bearer fixture", None),
        ])

    def test_connect_discord(self):
        credentials = {"webhookUrl": "https://fixture.invalid/hook/test-secret"}
        self.client.channel_destinations_connect_discord(workspace_id="ws", body=credentials)
        method, path, auth, body = self.server.calls[0]
        self.assertEqual((method, path, auth), ("POST", "/v1/workspaces/ws/channel-connections/discord", "Bearer fixture"))
        self.assertEqual(json.loads(body), credentials)

    def test_connect_slack(self):
        credentials = {"botToken": "fixture-bot-token"}
        self.client.channel_destinations_connect_slack(workspace_id="ws", body=credentials)
        method, path, auth, body = self.server.calls[0]
        self.assertEqual((method, path, auth), ("POST", "/v1/workspaces/ws/channel-connections/slack", "Bearer fixture"))
        self.assertEqual(json.loads(body), credentials)

    def test_public_contract(self):
        self.assertGreaterEqual(len(Client.operations), 78)
        for name, method in Client.operations.items():
            self.assertTrue(callable(getattr(self.client, method)))
            self.assertNotIn("admin", name.lower())
        self.assertEqual(len(set(Client.operations.values())), len(Client.operations))
        with self.assertRaises(TypeError):
            Client.operations["posts.list"] = "admin"

    def test_rotating_token_and_encoding(self):
        tokens = iter(["first", "second"])
        client = Client(self.url, token=lambda: next(tokens))
        self.assertEqual(client.posts_list(workspace_id="a/b", limit="5"), {"data": []})
        client.analytics_insights(workspace_id="ws", connection_id="a?", window_days="7")
        self.assertEqual(self.server.calls, [
            ("GET", "/v1/workspaces/a%2Fb/posts?limit=5", "Bearer first", b""),
            ("GET", "/v1/workspaces/ws/analytics/connections/a%3F/insights?windowDays=7", "Bearer second", b""),
        ])

    def test_json_and_public_route(self):
        body = {"groups": [{"text": "雪"}]}
        self.client.posts_create(workspace_id="ws", body=body)
        self.assertEqual(json.loads(self.server.calls[0][3]), body)
        public = Client(self.url, token=lambda: self.fail("public token lookup"))
        kwargs = {key: "example" for key in inspect.signature(public.public_brands_get).parameters}
        public.public_brands_get(**kwargs)
        self.assertIsNone(self.server.calls[1][2])

    def test_invalid_request_never_sends(self):
        for origin in ["http://example.org", "https://user@host", "https://host/a", "https://host?q=x"]:
            with self.assertRaises(ValueError):
                Client(origin)
        with self.assertRaises(ValueError):
            self.client.posts_list(workspace_id="..")
        with self.assertRaises(TypeError):
            self.client.posts_list(workspace_id="ws", unexpected="secret")
        with self.assertRaises(ValueError):
            Client(self.url).posts_list(workspace_id="ws")
        self.assertEqual(self.server.calls, [])

    def test_http_error_and_redirect_are_not_retried(self):
        self.server.reply = (429, b'{"code":"quota"}', {"Retry-After": "5", "X-Request-Id": "test"})
        with self.assertRaises(ApiError) as failure:
            self.client.posts_list(workspace_id="ws")
        self.assertEqual((failure.exception.status, failure.exception.request_id,
                          failure.exception.code, failure.exception.retry_after), (429, "test", "quota", "5"))
        self.server.reply = (307, b"", {"Location": self.url + "/redirected"})
        with self.assertRaises(ApiError):
            self.client.posts_create(workspace_id="ws", body={})
        self.assertEqual(len(self.server.calls), 2)

    def test_unconfirmed_writes_and_stream_limits(self):
        for reply in [(200, b"bad", {}), (200, b"\xff", {}), (200, b"{}", {"Content-Length": "5"}),
                      (200, b"null", {}), (201, b"{}", {})]:
            self.server.reply = reply
            with self.assertRaises(ProtocolError) as failure:
                Client(self.url, token="fixture", max_response_bytes=3).posts_create(workspace_id="ws", body={})
            self.assertTrue(failure.exception.may_have_succeeded)
        self.assertEqual(len(self.server.calls), 5)
