"""Deploy a generated PBIP to Microsoft Fabric through the REST API.

This is the validation loop that needs no human: POST the definition and let the service
accept or reject it, rather than asking someone to open Power BI Desktop.

Two things the API requires that a local project does not:

* every file is sent inline, base64-encoded, as a ``parts`` array;
* ``definition.pbir`` must reference the model ``byConnection`` — a ``byPath`` reference
  to a sibling folder cannot be posted unchanged — so the same tree is emitted twice,
  with only that one file swapped.

The semantic model has to exist first, because the report references it by id.
"""

from __future__ import annotations

import asyncio
import base64
import json
from dataclasses import dataclass
from pathlib import Path

import httpx

API_BASE = "https://api.fabric.microsoft.com/v1"
_PBIR_PATH = "definition.pbir"


class FabricError(RuntimeError):
    """A deployment failed. The message carries the service's own reason."""


def definition_pbir_by_connection(semantic_model_id: str) -> str:
    """The deployment form of definition.pbir — only `semanticmodelid` is needed.

    `datasetReference` says only WHICH model the report binds to; byConnection does not
    imply DirectQuery.
    """
    return json.dumps(
        {
            "$schema": "https://developer.microsoft.com/json-schemas/fabric/item/report/definitionProperties/2.0.0/schema.json",
            "version": "4.0",
            "datasetReference": {
                "byConnection": {"connectionString": f"semanticmodelid={semantic_model_id}"}
            },
        },
        indent=2,
    )


def build_parts(folder: Path, overrides: dict[str, str] | None = None) -> list[dict]:
    """Every file under *folder* as an InlineBase64 part, keyed by relative path.

    *overrides* replaces a part's content by relative path without touching disk, which
    is how definition.pbir is swapped to its byConnection form for deployment.
    """
    overrides = overrides or {}
    parts: list[dict] = []
    for path in sorted(p for p in folder.rglob("*") if p.is_file()):
        rel = path.relative_to(folder).as_posix()
        raw = overrides[rel].encode("utf-8") if rel in overrides else path.read_bytes()
        parts.append({
            "path": rel,
            "payload": base64.b64encode(raw).decode(),
            "payloadType": "InlineBase64",
        })
    for rel, text in overrides.items():
        if not any(p["path"] == rel for p in parts):
            parts.append({
                "path": rel,
                "payload": base64.b64encode(text.encode("utf-8")).decode(),
                "payloadType": "InlineBase64",
            })
    return parts


@dataclass(frozen=True)
class FabricCredentials:
    """What the user supplies to deploy into their own workspace."""

    workspace_id: str
    token: str


class FabricClient:
    """Minimal Fabric item-creation client.

    Item creation is long-running: the service may answer 202 and hand back an operation
    to poll, so never assume a synchronous result.
    """

    def __init__(self, creds: FabricCredentials, *, client: httpx.AsyncClient | None = None,
                 poll_interval: float = 2.0, max_polls: int = 30) -> None:
        self._creds = creds
        self._client = client
        self._poll_interval = poll_interval
        self._max_polls = max_polls

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._creds.token}",
                "Content-Type": "application/json"}

    async def _request(self, method: str, url: str, **kw) -> httpx.Response:
        if self._client is not None:
            return await self._client.request(method, url, headers=self._headers(), **kw)
        async with httpx.AsyncClient(timeout=120) as client:
            return await client.request(method, url, headers=self._headers(), **kw)

    async def create_semantic_model(self, name: str, folder: Path) -> str:
        """Create the semantic model item and return its id."""
        return await self._create_item("semanticModels", name, build_parts(folder))

    async def create_report(self, name: str, folder: Path, semantic_model_id: str) -> str:
        """Create the report item bound to *semantic_model_id* and return its id."""
        parts = build_parts(
            folder, {_PBIR_PATH: definition_pbir_by_connection(semantic_model_id)}
        )
        return await self._create_item("reports", name, parts)

    async def _create_item(self, kind: str, name: str, parts: list[dict]) -> str:
        body = {"displayName": name, "definition": {"parts": parts}}
        resp = await self._request("POST", f"{API_BASE}/workspaces/"
                                   f"{self._creds.workspace_id}/{kind}", json=body)
        if resp.status_code in (200, 201):
            return self._item_id(resp.json())
        if resp.status_code == 202:
            return await self._await_operation(resp)
        raise FabricError(self._reason(resp, kind))

    async def _await_operation(self, accepted: httpx.Response) -> str:
        """Poll the long-running operation the service handed back."""
        op_id = accepted.headers.get("x-ms-operation-id")
        if not op_id:
            raise FabricError("Fabric accepted the request but returned no operation id")
        for _ in range(self._max_polls):
            await asyncio.sleep(self._poll_interval)
            status_resp = await self._request("GET", f"{API_BASE}/operations/{op_id}")
            state = (status_resp.json() or {}).get("status", "").lower()
            if state == "succeeded":
                result = await self._request("GET", f"{API_BASE}/operations/{op_id}/result")
                return self._item_id(result.json())
            if state == "failed":
                raise FabricError(self._reason(status_resp, "operation"))
        raise FabricError("Timed out waiting for Fabric to finish creating the item")

    @staticmethod
    def _item_id(payload: dict) -> str:
        item_id = (payload or {}).get("id")
        if not item_id:
            raise FabricError("Fabric did not return an item id")
        return str(item_id)

    @staticmethod
    def _reason(resp: httpx.Response, what: str) -> str:
        """Turn a rejection into something actionable.

        Content errors are terse — "Content provider provided invalid package content
        stream" is the generic rejection — so name the status too.
        """
        if resp.status_code in (401, 403):
            return ("Fabric rejected the credentials (HTTP "
                    f"{resp.status_code}). Check the token and that it can write to this "
                    "workspace.")
        try:
            detail = resp.json()
            message = detail.get("message") or detail.get("error", {}).get("message") or ""
        except Exception:  # noqa: BLE001 - fall back to the raw body
            message = resp.text[:300]
        return f"Fabric rejected the {what} (HTTP {resp.status_code}): {message}"


async def deploy_pbip(
    creds: FabricCredentials, project_root: Path, project_name: str,
    *, client: httpx.AsyncClient | None = None,
) -> dict[str, str]:
    """Deploy an assembled .pbip tree: semantic model first, then the report.

    Returns the created item ids. *project_root* is the folder holding
    ``<name>.SemanticModel`` and ``<name>.Report``.
    """
    model_dir = project_root / f"{project_name}.SemanticModel"
    report_dir = project_root / f"{project_name}.Report"
    if not model_dir.is_dir() or not report_dir.is_dir():
        raise FabricError(
            f"{project_root} does not look like an assembled .pbip "
            "(expected .SemanticModel and .Report folders)"
        )
    fabric = FabricClient(creds, client=client)
    model_id = await fabric.create_semantic_model(project_name, model_dir)
    report_id = await fabric.create_report(project_name, report_dir, model_id)
    return {"semantic_model_id": model_id, "report_id": report_id}
