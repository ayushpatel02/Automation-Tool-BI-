"""Download and cache Microsoft's published PBIR JSON schemas for offline validation.

Run whenever the emitted schema versions change:

    python -m app.validation.fetch_schemas

The list of schemas to fetch is derived from the $schema URLs the assembler actually
emits, so the cache cannot drift from the output it is meant to validate — version drift
between the two is precisely what makes a generated report fail to open.
"""

from __future__ import annotations

import re
from pathlib import Path

import httpx

from app.assembler import templates as tpl

_SCHEMA_DIR = Path(__file__).parent / "schemas"

#: Every report-definition $schema URL the assembler writes.
_EMITTED_URLS: tuple[str, ...] = (
    tpl.VERSION_METADATA_SCHEMA,
    tpl.REPORT_SCHEMA,
    tpl.PAGES_METADATA_SCHEMA,
    tpl.PAGE_SCHEMA,
    tpl.VISUAL_CONTAINER_SCHEMA,
)

# .../definition/{fileType}/{version}/schema.json  — the cache key used by the validator.
_URL_RE = re.compile(r"/definition/([^/]+)/([^/]+)/schema\.json$")


def cache_name(url: str) -> str | None:
    """Local filename for a $schema URL, matching what the validator looks up."""
    m = _URL_RE.search(url)
    return f"{m.group(1)}-{m.group(2)}.json" if m else None


def fetch_all(urls: tuple[str, ...] = _EMITTED_URLS) -> int:
    """Cache each schema locally. Returns the number cached."""
    _SCHEMA_DIR.mkdir(parents=True, exist_ok=True)
    cached = 0
    with httpx.Client(timeout=30, follow_redirects=True) as client:
        for url in urls:
            name = cache_name(url)
            if name is None:
                print(f"WARN: unrecognised schema URL, skipping: {url}")
                continue
            try:
                resp = client.get(url)
                resp.raise_for_status()
                (_SCHEMA_DIR / name).write_text(resp.text, encoding="utf-8")
                print(f"cached {name}")
                cached += 1
            except Exception as exc:  # noqa: BLE001 - report and continue
                print(f"WARN: could not fetch {url}: {exc}")
    return cached


if __name__ == "__main__":
    fetch_all()
