from collections.abc import Iterator

from ._operations import Client, PostsListResponseDataItem
from ._pagination import validate_page


def iter_workspace_posts(
    client: Client, *, workspace_id: str, status: str | None = None, page_size: int = 20
) -> Iterator[PostsListResponseDataItem]:
    """Read posts lazily, retaining IDs to reject duplicates across batches."""
    if type(page_size) is not int or not 1 <= page_size <= 100:
        raise ValueError("page_size must be an integer from 1 through 100.")
    statuses = {s.strip() for s in (status or "").split(",") if s.strip()}
    seen: set[str] = set()
    total = None
    changed = "Post list changed during pagination. Restart the listing."
    while len(seen) != total:
        page = client.posts_list(workspace_id=workspace_id, status=status,
                                 limit=str(page_size), offset=str(len(seen)))
        total = validate_page(page, seen, total, page_size, changed)
        if any(post.get("workspaceId") != workspace_id or
               (statuses and post.get("status") not in statuses) for post in page["data"]):
            raise ValueError(changed)
        for post in page["data"]:
            seen.add(post["id"])
            yield post
