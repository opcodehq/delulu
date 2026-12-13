import json
from unittest.mock import Mock, patch

from delulu_sdk import ProtocolError, upload_media
from test_client import LocalServer


class UploadTests(LocalServer):
    def setUp(self):
        super().setUp()
        self.ticket = dict(mediaId="m1", bucketKey="ws/m1.png", uploadUrl=self.url + "/stage?sig=a%2Bb",
                           uploadHeaders={"content-type": "image/png", "content-length": "3", "if-none-match": "*"})
        self.receipt = dict(id="m1", bucketKey="ws/m1.png", status="ready", sizeBytes="3")

    def upload(self, callback=None):
        return upload_media(self.client, storage_origin=self.url, workspace_id="ws",
                            filename="cover.png", content_type="image/png", data="☀".encode(),
                            alt_text="Sun", on_reserved=callback)

    def test_signed_put(self):
        self.server.reply = (200, json.dumps([self.ticket]).encode(), {})

        def reserved(media_id):
            self.assertEqual(media_id, "m1")
            self.assertEqual(len(self.server.calls), 1)
            self.server.reply = (200, json.dumps([self.receipt]).encode(), {})

        self.assertEqual(self.upload(reserved), self.receipt)
        reservation, put, completion = self.server.calls
        self.assertEqual(reservation[2], "Bearer fixture")
        self.assertEqual(json.loads(reservation[3]), [dict(filename="cover.png", contentType="image/png",
                                                          sizeBytes=3, altText="Sun")])
        self.assertEqual(put, ("PUT", "/stage?sig=a%2Bb", None, "☀".encode()))
        self.assertEqual(self.server.upload_headers.get("If-None-Match"), "*")
        self.assertEqual(self.server.upload_headers.get("Content-Type"), "image/png")
        self.assertEqual(completion[2], "Bearer fixture")
        self.assertEqual(json.loads(completion[3]), [{"mediaId": "m1"}])

    def test_rejects_unsafe_tickets_and_failed_checkpoint(self):
        for change in [dict(uploadUrl="https://other.test/secret"), dict(uploadUrl=self.url+"@other.test/secret"),
                       dict(uploadHeaders={"Authorization": "secret"}),
                       dict(uploadHeaders={**self.ticket["uploadHeaders"], "content-length": "4"})]:
            with patch.object(self.client, "media_uploads", return_value=[self.ticket | change]):
                with self.assertRaisesRegex(ValueError, "ticket"):
                    self.upload()
        with patch.object(self.client, "media_uploads", return_value=[self.ticket]):
            with self.assertRaisesRegex(OSError, "disk full"):
                self.upload(Mock(side_effect=OSError("disk full")))
        self.assertFalse(self.server.calls)

    def test_never_follows_redirects_retries_or_completes_failed_put(self):
        with patch.object(self.client, "media_uploads", return_value=[self.ticket]):
            for status in (307, 412, 500):
                self.server.calls.clear()
                self.server.reply = (status, b"", {"Location": self.url+"/leak"})
                with self.assertRaises(ProtocolError) as result:
                    self.upload()
                self.assertEqual(result.exception.status, status)
                self.assertNotIn("sig=", str(result.exception))
                self.assertEqual(len(self.server.calls), 1)

    def test_rejects_wrong_receipt(self):
        with patch.object(self.client, "media_uploads", return_value=[self.ticket]):
            for change in [dict(id="other"), dict(status="pending"), dict(bucketKey="other"), dict(sizeBytes="4")]:
                with patch.object(self.client, "media_complete", return_value=[self.receipt | change]):
                    with self.assertRaisesRegex(ValueError, "receipt"):
                        self.upload()
