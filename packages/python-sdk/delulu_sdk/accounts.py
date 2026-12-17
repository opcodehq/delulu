"""Read the complete list before selecting a publishing destination."""

from ._pagination import validate_page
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
        total = validate_page(page, accounts.keys(), total, 100, changed)
        for item in page["data"]:
            if authorization_id is not None and item.get("authorizationId") != authorization_id:
                raise ValueError("Account authorization changed during pagination.")
            accounts[item["id"]] = item
    return list(accounts.values())
