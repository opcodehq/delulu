"""Reserve, upload and confirm one immutable media object."""

from collections.abc import Callable
import http.client

from ._operations import Client, MediaListResponseDataItem, MediaUploadsBodyItem
from ._transport import ProtocolError, _endpoint


def upload_media(
    client: Client, *, storage_origin: str, workspace_id: str, filename: str,
    content_type: str, data: bytes, alt_text: str | None = None,
    on_reserved: Callable[[str], None] | None = None,
) -> MediaListResponseDataItem:
    """Store the reservation ID with on_reserved before sending the file."""
    connection_type, host, port = _endpoint(storage_origin)
    if storage_origin.endswith("/"):
        raise ValueError("Expected a storage origin without a trailing slash")
    if (not isinstance(data, bytes) or not data or not filename.strip() or not content_type
            or any(not 33 <= ord(ch) <= 126 for ch in content_type)):
        raise ValueError("Expected a filename, nonempty bytes and a media type")
    item: MediaUploadsBodyItem = {"filename": filename, "contentType": content_type, "sizeBytes": len(data)}
    if alt_text is not None:
        item["altText"] = alt_text
    tickets = client.media_uploads(workspace_id=workspace_id, body=[item])
    headers = {"content-type": content_type, "content-length": str(len(data)), "if-none-match": "*"}
    if not isinstance(tickets, list) or len(tickets) != 1 or not isinstance(tickets[0], dict):
        raise ValueError("Invalid media upload ticket")
    ticket = tickets[0]
    media_id, key, url = ticket.get("mediaId"), ticket.get("bucketKey"), ticket.get("uploadUrl")
    if (not isinstance(media_id, str) or not media_id or not isinstance(key, str) or not key
            or not isinstance(url, str) or not url.startswith(storage_origin + "/")
            or "#" in url or "\\" in url or any(not 33 <= ord(ch) <= 126 for ch in url)
            or ticket.get("uploadHeaders") != headers):
        raise ValueError("Invalid media upload ticket")
    if on_reserved is not None:
        on_reserved(media_id)

    # Always connect to the configured storage host, using only the signed request target.
    connection = connection_type(host, port=port, timeout=client._timeout)
    try:
        connection.request("PUT", url[len(storage_origin):], body=data, headers=headers)
        with connection.getresponse() as response:
            if not 200 <= response.status < 300:
                raise ProtocolError("Media upload rejected", "PUT", response.status, None)
    except (OSError, http.client.HTTPException):
        raise ProtocolError("Could not confirm media upload", "PUT", None, None) from None
    finally:
        connection.close()

    results = client.media_complete(workspace_id=workspace_id, body=[{"mediaId": media_id}])
    if not isinstance(results, list) or len(results) != 1 or not isinstance(results[0], dict):
        raise ValueError("Invalid media completion receipt")
    media = results[0]
    if (media.get("id") != media_id or media.get("bucketKey") != key
            or media.get("sizeBytes") != str(len(data)) or media.get("status") != "ready"):
        raise ValueError("Invalid media completion receipt")
    return media
