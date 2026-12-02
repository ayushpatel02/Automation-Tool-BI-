"""Fabric deployment: parts payload, byPath->byConnection swap, and error reporting.

Deploying is the validation loop that needs no human — the service accepts or rejects the
definition — so the payload shape and the credential handling are worth pinning down.
"""

from __future__ import annotations

import base64
import json

import httpx
import pytest

from app.deploy.fabric import (
    API_BASE,
    FabricClient,
    FabricCredentials,
    FabricError,
    build_parts,
    definition_pbir_by_connection,
    deploy_pbip,
)

_CREDS = FabricCredentials(workspace_id="ws-1", token="tok-1")


def _pbip(tmp_path, name: str = "R"):
    """A minimal assembled .pbip tree."""
    root = tmp_path / name
    report = root / f"{name}.Report"
    (report / "definition").mkdir(parents=True)
    (report / "definition.pbir").write_text(
        json.dumps({"version": "4.0",
                    "datasetReference": {"byPath": {"path": f"../{name}.SemanticModel"}}}),
        encoding="utf-8",
    )
    (report / "definition" / "report.json").write_text("{}", encoding="utf-8")
    model = root / f"{name}.SemanticModel"
    (model / "definition").mkdir(parents=True)
    (model / "definition.pbism").write_text("{}", encoding="utf-8")
    (model / "definition" / "model.tmdl").write_text("model M\n", encoding="utf-8")
    return root


def _decode(parts: list[dict], path: str) -> str:
    part = next(p for p in parts if p["path"] == path)
    return base64.b64decode(part["payload"]).decode()


# --- payload ---------------------------------------------------------------

def test_build_parts_encodes_every_file_with_relative_posix_paths(tmp_path):
    root = _pbip(tmp_path)
    parts = build_parts(root / "R.Report")
    assert {p["path"] for p in parts} == {"definition.pbir", "definition/report.json"}
    assert all(p["payloadType"] == "InlineBase64" for p in parts)
    assert _decode(parts, "definition/report.json") == "{}"


def test_build_parts_override_replaces_content_without_touching_disk(tmp_path):
    root = _pbip(tmp_path)
    report = root / "R.Report"
    parts = build_parts(report, {"definition.pbir": '{"swapped": true}'})
    assert _decode(parts, "definition.pbir") == '{"swapped": true}'
    # the file on disk is unchanged
    assert "byPath" in (report / "definition.pbir").read_text()


def test_by_connection_pbir_references_the_model_by_id():
    pbir = json.loads(definition_pbir_by_connection("abc-123"))
    assert pbir["version"] == "4.0"
    assert pbir["datasetReference"]["byConnection"]["connectionString"] == (
        "semanticmodelid=abc-123"
    )
    assert "byPath" not in pbir["datasetReference"]


# --- deployment -------------------------------------------------------------

def _transport(handler):
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.asyncio
async def test_deploy_creates_model_then_report_bound_by_connection(tmp_path):
    """Order is forced by the reference: the model must exist before the report."""
    seen: list[tuple[str, list[dict]]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        kind = request.url.path.rsplit("/", 1)[-1]
        seen.append((kind, body["definition"]["parts"]))
        return httpx.Response(201, json={"id": f"{kind}-id"})

    async with _transport(handler) as client:
        ids = await deploy_pbip(_CREDS, _pbip(tmp_path), "R", client=client)

    assert ids == {"semantic_model_id": "semanticModels-id", "report_id": "reports-id"}
    assert [k for k, _ in seen] == ["semanticModels", "reports"]
    # The report's pbir was swapped to byConnection, pointing at the new model id.
    report_parts = seen[1][1]
    pbir = json.loads(_decode(report_parts, "definition.pbir"))
    assert pbir["datasetReference"]["byConnection"]["connectionString"] == (
        "semanticmodelid=semanticModels-id"
    )


@pytest.mark.asyncio
async def test_deploy_sends_the_bearer_token(tmp_path):
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers.get("authorization", ""))
        return httpx.Response(201, json={"id": "x"})

    async with _transport(handler) as client:
        await deploy_pbip(_CREDS, _pbip(tmp_path), "R", client=client)
    assert seen and all(h == "Bearer tok-1" for h in seen)


@pytest.mark.asyncio
async def test_deploy_polls_a_long_running_operation(tmp_path):
    """Item creation may answer 202; never assume a synchronous result."""
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        calls.append(path)
        if path.endswith(("/semanticModels", "/reports")):
            return httpx.Response(202, headers={"x-ms-operation-id": "op-9"})
        if path.endswith("/result"):
            return httpx.Response(200, json={"id": "made-by-op"})
        return httpx.Response(200, json={"status": "Succeeded"})

    async with _transport(handler) as client:
        fabric = FabricClient(_CREDS, client=client, poll_interval=0)
        item_id = await fabric.create_semantic_model("R", _pbip(tmp_path) / "R.SemanticModel")

    assert item_id == "made-by-op"
    assert f"{API_BASE}/operations/op-9".endswith("operations/op-9")
    assert any(p.endswith("/result") for p in calls)


@pytest.mark.asyncio
async def test_bad_credentials_report_an_auth_problem(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"message": "nope"})

    async with _transport(handler) as client:
        with pytest.raises(FabricError, match="credentials"):
            await deploy_pbip(_CREDS, _pbip(tmp_path), "R", client=client)


@pytest.mark.asyncio
async def test_content_rejection_surfaces_the_service_message(tmp_path):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            400, json={"message": "Content provider provided invalid package content stream"}
        )

    async with _transport(handler) as client:
        with pytest.raises(FabricError, match="invalid package content stream"):
            await deploy_pbip(_CREDS, _pbip(tmp_path), "R", client=client)


@pytest.mark.asyncio
async def test_deploy_rejects_a_folder_that_is_not_a_pbip(tmp_path):
    with pytest.raises(FabricError, match="does not look like an assembled"):
        await deploy_pbip(_CREDS, tmp_path, "Missing")


@pytest.mark.asyncio
async def test_deploys_a_real_assembled_pbip(tmp_path, sample_model, valid_report):
    """The assembler's own output must be deployable as-is.

    Pins the contract between assemble_pbip's folder layout and what deploy_pbip walks,
    so a change to either cannot silently break deployment.
    """
    from app.assembler import assemble_pbip

    root = assemble_pbip("R", sample_model, valid_report, tmp_path)
    sent: dict[str, list[dict]] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        kind = request.url.path.rsplit("/", 1)[-1]
        sent[kind] = json.loads(request.content)["definition"]["parts"]
        return httpx.Response(201, json={"id": f"{kind}-id"})

    async with _transport(handler) as client:
        ids = await deploy_pbip(_CREDS, root, "R", client=client)

    assert ids["report_id"] == "reports-id"
    model_paths = {p["path"] for p in sent["semanticModels"]}
    report_paths = {p["path"] for p in sent["reports"]}
    # The files Power BI requires must all reach the service.
    assert {"definition.pbism", "definition/model.tmdl"} <= model_paths
    assert {"definition.pbir", "definition/report.json",
            "definition/version.json"} <= report_paths
    assert any(p.startswith("definition/pages/") for p in report_paths)
    # And the posted pbir is the byConnection form, not the on-disk byPath one.
    pbir = json.loads(_decode(sent["reports"], "definition.pbir"))
    assert "byConnection" in pbir["datasetReference"]
