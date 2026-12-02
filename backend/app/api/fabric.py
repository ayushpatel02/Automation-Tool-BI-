"""User-managed Fabric deployment credentials.

Each user deploys into their own workspace with their own token, so the credentials are
stored encrypted on the user row (see ``app.services.fabric_credentials``) beside their
LLM API keys. The token is never returned to the client — these endpoints only report
whether credentials are configured, and for which workspace.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db import get_db
from app.models import User
from app.schemas.deploy import FabricCredentialsRequest, FabricCredentialsStatus
from app.services import fabric_credentials

router = APIRouter(prefix="/deploy/fabric", tags=["deploy"])


def _status(user: User) -> FabricCredentialsStatus:
    creds = fabric_credentials.get_credentials(user)
    return FabricCredentialsStatus(
        configured=creds is not None,
        workspace_id=creds.workspace_id if creds else None,
    )


@router.get("", response_model=FabricCredentialsStatus)
async def get_fabric_credentials(
    user: User = Depends(get_current_user),
) -> FabricCredentialsStatus:
    return _status(user)


@router.put("", response_model=FabricCredentialsStatus)
async def set_fabric_credentials(
    body: FabricCredentialsRequest,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> FabricCredentialsStatus:
    if not body.workspace_id.strip() or not body.token.strip():
        raise HTTPException(
            status_code=400, detail="Both workspace_id and token are required"
        )
    fabric_credentials.set_credentials(user, body.workspace_id, body.token)
    await db.commit()
    return _status(user)


@router.delete("", response_model=FabricCredentialsStatus)
async def delete_fabric_credentials(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> FabricCredentialsStatus:
    fabric_credentials.clear_credentials(user)
    await db.commit()
    return _status(user)
