"""One outbound request per operation. No redirects or implicit retries."""

from collections.abc import Callable
import http.client
import json
import math
from typing import Any
from urllib.parse import quote, urlencode, urlsplit


class ApiError(Exception):
    """The server returned a non-success status."""

    def __init__(self, status: int, body: Any, request_id: str | None, retry_after: str | None):
        super().__init__(f"Delulu API returned HTTP {status}")
        self.status = status
        self.body = body
        self.request_id = request_id
        self.retry_after = retry_after
        detail = body.get("error", body) if isinstance(body, dict) else None
        self.code = (detail.get("code") or detail.get("_tag")) if isinstance(detail, dict) else None


class ProtocolError(Exception):
    """A valid response could not be confirmed. Reconcile writes before retrying."""

    def __init__(self, reason: str, method: str, status: int | None, request_id: str | None):
        super().__init__(reason)
        self.status = status
        self.request_id = request_id
        self.may_have_succeeded = method != "GET" and (status is None or 200 <= status < 300)


_UNSET = object()


def _segment(value: str) -> str:
    if not isinstance(value, str) or not value or value in (".", ".."):
        raise ValueError("Expected a non-empty path segment")
    return quote(value, safe="")


def _reject_constant(_: str) -> None:
    raise ValueError("Invalid JSON number")


def _endpoint(base_url: str) -> tuple[type[http.client.HTTPConnection], str, int | None]:
    origin = urlsplit(base_url)
    if (not origin.hostname or origin.port == 0 or origin.username is not None or origin.path not in ("", "/")
            or "?" in base_url or "#" in base_url or "\\" in base_url
            or any(ord(char) <= 32 for char in base_url)):
        raise ValueError("Expected an origin without credentials, path, query or fragment")
    if origin.scheme == "https":
        connection = http.client.HTTPSConnection
    elif origin.scheme == "http" and origin.hostname in ("127.0.0.1", "::1", "localhost"):
        connection = http.client.HTTPConnection
    else:
        raise ValueError("HTTPS is required outside loopback development")
    return connection, origin.hostname, origin.port


class Transport:
    def __init__(
        self,
        base_url: str,
        *,
        token: str | Callable[[], str] | None = None,
        timeout: float = 30,
        max_response_bytes: int = 8 * 1024 * 1024,
    ):
        self._connection, self._host, self._port = _endpoint(base_url)
        if not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be positive and finite")
        if type(max_response_bytes) is not int or not 1 <= max_response_bytes < 2**31:
            raise ValueError("max_response_bytes must be a positive integer below 2 GiB")
        self._timeout = timeout
        self._limit = max_response_bytes
        self._token = token

    def _request(
        self, method: str, path: str, *, authenticated: bool,
        params: dict[str, str], query: dict[str, str | None], body: Any = _UNSET,
    ) -> Any:
        target = path.format_map({key: _segment(value) for key, value in params.items()})
        values = {key: value for key, value in query.items() if value is not None}
        if values:
            target += "?" + urlencode(values)
        headers = {"Accept": "application/json"}
        payload = None
        if body is not _UNSET:
            payload = json.dumps(body, ensure_ascii=False, allow_nan=False).encode("utf-8")
            headers["Content-Type"] = "application/json"
        if authenticated:
            credential = self._token() if callable(self._token) else self._token
            if not isinstance(credential, str) or not credential or any(
                not 33 <= ord(char) <= 126 for char in credential
            ):
                raise ValueError("A bearer credential is required")
            headers["Authorization"] = "Bearer " + credential

        connection = self._connection(self._host, port=self._port, timeout=self._timeout)
        status = request_id = None
        try:
            connection.request(method, target, body=payload, headers=headers)
            response = connection.getresponse()
            status = response.status
            request_id = response.getheader("X-Request-Id")
            expected = response.length
            if expected is not None and expected > self._limit:
                raise ProtocolError("Response too large", method, status, request_id)
            raw = response.read(self._limit + 1)
            if len(raw) > self._limit:
                raise ProtocolError("Response too large", method, status, request_id)
            if expected is not None and len(raw) != expected:
                raise ProtocolError("Incomplete response", method, status, request_id)
            try:
                result = json.loads(raw.decode("utf-8"), parse_constant=_reject_constant)
            except (ValueError, RecursionError):
                if 200 <= status < 300:
                    raise ProtocolError("Invalid JSON response", method, status, request_id) from None
                result = None
            if not 200 <= status < 300:
                raise ApiError(status, result, request_id, response.getheader("Retry-After"))
            if status != 200:
                raise ProtocolError("Unexpected success status", method, status, request_id)
            return result
        except (http.client.HTTPException, OSError):
            raise ProtocolError("Request interrupted", method, status, request_id) from None
        finally:
            connection.close()
