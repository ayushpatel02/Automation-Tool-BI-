"""Per-user Fabric credentials, stored encrypted alongside the user's LLM API keys.

Each user deploys into their own workspace with their own token, so the credentials live
on the user record — reusing the existing per-user Fernet-encrypted blob rather than a
second mechanism. They are kept under a reserved key that the provider lookup in
``services.keys`` never asks for, so the two cannot collide.
"""

from __future__ import annotations

import json

from app.deploy.fabric import FabricCredentials
from app.models import User
from app.security import decrypt_for_user, encrypt_for_user

#: Reserved key inside the encrypted blob; not an LLM provider name.
_KEY = "_fabric"


def _load(user: User) -> dict:
    if not user.encrypted_api_keys:
        return {}
    try:
        return json.loads(decrypt_for_user(user.id, user.encrypted_api_keys.encode()))
    except Exception:  # noqa: BLE001 - a blob we cannot read is treated as empty
        return {}


def _save(user: User, blob: dict) -> None:
    user.encrypted_api_keys = encrypt_for_user(user.id, json.dumps(blob)).decode()


def get_credentials(user: User) -> FabricCredentials | None:
    """The user's Fabric credentials, or None when they have not supplied any."""
    entry = _load(user).get(_KEY) or {}
    workspace_id, token = entry.get("workspace_id"), entry.get("token")
    if workspace_id and token:
        return FabricCredentials(workspace_id=workspace_id, token=token)
    return None


def set_credentials(user: User, workspace_id: str, token: str) -> None:
    blob = _load(user)
    blob[_KEY] = {"workspace_id": workspace_id.strip(), "token": token.strip()}
    _save(user, blob)


def clear_credentials(user: User) -> None:
    blob = _load(user)
    if blob.pop(_KEY, None) is not None:
        _save(user, blob)


def is_configured(user: User) -> bool:
    """Whether the user can deploy. Never returns the token itself."""
    return get_credentials(user) is not None
