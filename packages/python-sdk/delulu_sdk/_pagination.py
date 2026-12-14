from collections.abc import Set


def validate_page(page: object, seen: Set[str], total: int | None, limit: int, error: str) -> int:
    """Validate the whole page before returning any item to the caller."""
    if not isinstance(page, dict):
        raise ValueError(error)
    items = page.get("data")
    count = page.get("total")
    offset = len(seen)
    if (type(count) is not int or not 0 <= count <= 2**53 - 1
            or (total is not None and total != count)
            or type(page.get("offset")) is not int or page["offset"] != offset
            or not isinstance(items, list) or len(items) > limit
            or offset + len(items) > count or (not items and offset < count)):
        raise ValueError(error)
    batch: set[str] = set()
    for item in items:
        key = item.get("id") if isinstance(item, dict) else None
        if not isinstance(key, str) or not key or key in seen or key in batch:
            raise ValueError(error)
        batch.add(key)
    return count
