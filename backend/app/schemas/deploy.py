"""Deployment request/response models."""

from __future__ import annotations

from pydantic import BaseModel


class FabricCredentialsRequest(BaseModel):
    """The workspace and token a user supplies to deploy into their own Fabric tenant."""

    workspace_id: str
    token: str


class FabricDeployResult(BaseModel):
    """The Fabric items a deployment created."""

    semantic_model_id: str
    report_id: str


class FabricCredentialsStatus(BaseModel):
    """Whether Fabric credentials are on file — the token itself is never returned.

    ``workspace_id`` is not a secret and is echoed back so the user can confirm which
    workspace their reports would land in.
    """

    configured: bool
    workspace_id: str | None = None
