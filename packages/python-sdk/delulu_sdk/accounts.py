"""Read the complete list before selecting a publishing destination."""

from ._operations import Client, ConnectionsListResponseDataItem


def list_workspace_accounts(
    client: Client, *, workspace_id: str, authorization_id: str | None = None
) -> list[ConnectionsListResponseDataItem]:
    """Reject inconsistent pages without handing the caller partial results."""
    accounts: dict[str, ConnectionsListResponseDataItem] = {}
    total = None
    changed = "Account list changed during pagination. Retry the request."
    while len(accounts) != total:
        offset = len(accounts)
        page = client.connections_list(
            workspace_id=workspace_id, limit="100", offset=str(offset),
            authorization_id=authorization_id,
        )
        if not isinstance(page, dict):
            raise ValueError(changed)
        items = page.get("data")
        count = page.get("total")
        if (type(count) is not int or not 0 <= count <= 2**53 - 1
                or (total is not None and total != count)
                or type(page.get("offset")) is not int or page["offset"] != offset
                or not isinstance(items, list) or len(items) > 100
                or offset + len(items) > count or (not items and offset < count)):
            raise ValueError(changed)
        total = count
        for item in items:
            key = item.get("id") if isinstance(item, dict) else None
            if not isinstance(key, str) or not key or key in accounts:
                raise ValueError(changed)
            if authorization_id is not None and item.get("authorizationId") != authorization_id:
                raise ValueError("Account authorization changed during pagination.")
            accounts[key] = item
    return list(accounts.values())
