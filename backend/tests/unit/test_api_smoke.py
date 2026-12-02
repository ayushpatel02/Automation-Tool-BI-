"""End-to-end API smoke test: register -> login -> list models.

Uses a fresh temp SQLite engine wired in via FastAPI dependency overrides (no module
reloading), and creates the schema directly against the shared declarative Base.
"""

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine


@pytest_asyncio.fixture
async def client(tmp_path):
    import app.models  # noqa: F401 — register models on Base.metadata before create_all
    from app.db import Base, get_db
    from app.main import app as fastapi_app

    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path}/test.db")
    TestSession = async_sessionmaker(engine, expire_on_commit=False)

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)

    async def _override_get_db():
        async with TestSession() as session:
            yield session

    fastapi_app.dependency_overrides[get_db] = _override_get_db
    transport = ASGITransport(app=fastapi_app)
    async with AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    fastapi_app.dependency_overrides.clear()
    await engine.dispose()


@pytest.mark.asyncio
async def test_health(client):
    resp = await client.get("/health")
    assert resp.status_code == 200
    assert resp.json()["status"] == "ok"


@pytest.mark.asyncio
async def test_register_login_models_flow(client):
    r = await client.post(
        "/auth/register", json={"email": "a@b.com", "password": "password123"}
    )
    assert r.status_code == 201

    r = await client.post(
        "/auth/login", json={"email": "a@b.com", "password": "password123"}
    )
    assert r.status_code == 200
    token = r.json()["access_token"]

    r = await client.get("/models", headers={"Authorization": f"Bearer {token}"})
    assert r.status_code == 200
    assert any(m.get("recommended") for m in r.json())


@pytest.mark.asyncio
async def test_models_requires_auth(client):
    assert (await client.get("/models")).status_code in (401, 403)


@pytest.mark.asyncio
async def test_api_key_set_list_delete(client):
    await client.post(
        "/auth/register", json={"email": "k@b.com", "password": "password123"}
    )
    token = (
        await client.post(
            "/auth/login", json={"email": "k@b.com", "password": "password123"}
        )
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    # Nothing configured initially.
    r = await client.get("/auth/api-keys", headers=headers)
    assert r.status_code == 200
    assert all(not s["configured"] for s in r.json())

    # Set a key; provider reports configured and the secret is never echoed back.
    r = await client.put(
        "/auth/api-keys",
        headers=headers,
        json={"provider": "google", "api_key": "secret-value-123"},
    )
    assert r.status_code == 200
    assert any(s["provider"] == "google" and s["configured"] for s in r.json())
    assert "secret-value-123" not in r.text

    # Delete clears it.
    r = await client.delete("/auth/api-keys/google", headers=headers)
    assert all(not s["configured"] for s in r.json() if s["provider"] == "google")


@pytest.mark.asyncio
async def test_upload_file_writes_to_disk_and_rejects_bad_extension(client, tmp_path, monkeypatch):
    from pathlib import Path

    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "generated_dir", tmp_path)

    await client.post(
        "/auth/register", json={"email": "u@b.com", "password": "password123"}
    )
    token = (
        await client.post(
            "/auth/login", json={"email": "u@b.com", "password": "password123"}
        )
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    csv_bytes = b"id,name\n1,Ada\n2,Linus\n"
    r = await client.post(
        "/connectors/upload",
        headers=headers,
        files={"file": ("people.csv", csv_bytes, "text/csv")},
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["connector_type"] == "csv"
    assert body["size_bytes"] == len(csv_bytes)
    stored = Path(body["file_path"])
    assert stored.exists()
    assert stored.read_bytes() == csv_bytes

    bad = await client.post(
        "/connectors/upload",
        headers=headers,
        files={"file": ("malware.exe", b"00", "application/octet-stream")},
    )
    assert bad.status_code == 400
    assert "Unsupported" in bad.json()["detail"]


@pytest.mark.asyncio
async def test_diagnose_error(client, monkeypatch):
    from app.llm.router import LLMRouter

    async def fake_complete(self, messages, **kwargs):
        return "**Likely cause**: bad column name.\n\n**How to fix it**: rename it."

    monkeypatch.setattr(LLMRouter, "complete", fake_complete)

    await client.post(
        "/auth/register", json={"email": "diag@b.com", "password": "password123"}
    )
    token = (
        await client.post(
            "/auth/login", json={"email": "diag@b.com", "password": "password123"}
        )
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    r = await client.post(
        "/diagnostics",
        headers=headers,
        json={
            "model_id": "gemini/gemini-3.5-flash",
            "error_text": "Column 'Foo' not found in table 'Sales'",
            "context": "Generating a sales report",
        },
    )
    assert r.status_code == 200
    body = r.json()
    assert body["model_id"] == "gemini/gemini-3.5-flash"
    assert "Likely cause" in body["answer"]


@pytest.mark.asyncio
async def test_diagnose_error_requires_auth(client):
    r = await client.post(
        "/diagnostics",
        json={"model_id": "gemini/gemini-3.5-flash", "error_text": "boom"},
    )
    assert r.status_code in (401, 403)


@pytest.mark.asyncio
async def test_diagnose_error_with_image(client, monkeypatch):
    from app.llm.router import LLMRouter

    captured: dict = {}

    async def fake_complete(self, messages, **kwargs):
        captured["messages"] = messages
        return "**Likely cause**: schema mismatch.\n\n**How to fix it**: fix the $schema."

    monkeypatch.setattr(LLMRouter, "complete", fake_complete)

    await client.post(
        "/auth/register", json={"email": "diagimg@b.com", "password": "password123"}
    )
    token = (
        await client.post(
            "/auth/login", json={"email": "diagimg@b.com", "password": "password123"}
        )
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    # Tiny 1x1 PNG, base64-encoded.
    tiny_png = (
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    )

    r = await client.post(
        "/diagnostics",
        headers=headers,
        json={
            "model_id": "gemini/gemini-3.5-flash",
            "error_text": "",
            "image_base64": tiny_png,
            "image_media_type": "image/png",
        },
    )
    assert r.status_code == 200
    assert "Likely cause" in r.json()["answer"]

    # The image must be passed through to the LLM as multimodal content.
    user_content = captured["messages"][1]["content"]
    assert isinstance(user_content, list)
    kinds = [c["type"] for c in user_content]
    assert "text" in kinds and "image_url" in kinds
    image_part = next(c for c in user_content if c["type"] == "image_url")
    assert image_part["image_url"]["url"].startswith("data:image/png;base64,")


@pytest.mark.asyncio
async def test_diagnose_error_requires_text_or_image(client):
    await client.post(
        "/auth/register", json={"email": "diagempty@b.com", "password": "password123"}
    )
    token = (
        await client.post(
            "/auth/login", json={"email": "diagempty@b.com", "password": "password123"}
        )
    ).json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}

    r = await client.post(
        "/diagnostics",
        headers=headers,
        json={"model_id": "gemini/gemini-3.5-flash", "error_text": ""},
    )
    assert r.status_code == 400


async def _auth_headers(client, email: str) -> dict[str, str]:
    await client.post("/auth/register", json={"email": email, "password": "password123"})
    token = (
        await client.post("/auth/login", json={"email": email, "password": "password123"})
    ).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


@pytest.mark.asyncio
async def test_fabric_credentials_round_trip(client):
    """Credentials save, report as configured, and the token is never returned."""
    headers = await _auth_headers(client, "fab@b.com")

    r = await client.get("/deploy/fabric", headers=headers)
    assert r.status_code == 200
    assert r.json() == {"configured": False, "workspace_id": None}

    r = await client.put(
        "/deploy/fabric", headers=headers,
        json={"workspace_id": "ws-abc", "token": "secret-token-123"},
    )
    assert r.status_code == 200
    assert r.json() == {"configured": True, "workspace_id": "ws-abc"}
    assert "secret-token-123" not in r.text  # the token is never echoed back

    r = await client.get("/deploy/fabric", headers=headers)
    assert r.json()["configured"] is True

    r = await client.delete("/deploy/fabric", headers=headers)
    assert r.json() == {"configured": False, "workspace_id": None}


@pytest.mark.asyncio
async def test_fabric_credentials_require_both_fields(client):
    headers = await _auth_headers(client, "fab2@b.com")
    r = await client.put(
        "/deploy/fabric", headers=headers,
        json={"workspace_id": "ws", "token": "   "},
    )
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_fabric_credentials_require_auth(client):
    r = await client.get("/deploy/fabric")
    assert r.status_code in (401, 403)


@pytest.mark.asyncio
async def test_fabric_credentials_do_not_disturb_llm_api_keys(client):
    """Both live in one encrypted blob, so saving one must not clear the other."""
    headers = await _auth_headers(client, "fab3@b.com")
    await client.put("/auth/api-keys", headers=headers,
                     json={"provider": "google", "api_key": "llm-key"})
    await client.put("/deploy/fabric", headers=headers,
                     json={"workspace_id": "ws-1", "token": "tok-1"})

    keys = (await client.get("/auth/api-keys", headers=headers)).json()
    assert any(s["provider"] == "google" and s["configured"] for s in keys)

    await client.delete("/deploy/fabric", headers=headers)
    keys = (await client.get("/auth/api-keys", headers=headers)).json()
    assert any(s["provider"] == "google" and s["configured"] for s in keys)


@pytest.mark.asyncio
async def test_deploy_requires_fabric_credentials(client):
    """Without credentials the endpoint must say so, not attempt a call."""
    headers = await _auth_headers(client, "dep1@b.com")
    r = await client.post("/sessions/does-not-matter/deploy", headers=headers)
    # 404 for the unknown session, or 400 for the missing credentials — never a 500.
    assert r.status_code in (400, 404)


@pytest.mark.asyncio
async def test_deploy_requires_auth(client):
    r = await client.post("/sessions/abc/deploy")
    assert r.status_code in (401, 403)
