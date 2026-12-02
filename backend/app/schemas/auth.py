"""Auth request/response schemas."""

from __future__ import annotations

from pydantic import BaseModel, EmailStr, Field


class RegisterRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class RefreshRequest(BaseModel):
    refresh_token: str


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class ResetPasswordRequest(BaseModel):
    token: str = Field(min_length=1)
    new_password: str = Field(min_length=8, max_length=128)


class MessageResponse(BaseModel):
    message: str


class ForgotPasswordResponse(BaseModel):
    """Reset-request outcome.

    ``message`` is deliberately identical whether or not the email is registered.
    ``email_configured`` reports whether the SERVER can send mail at all — that is
    deployment configuration, not account state, so it reveals nothing about the user
    while letting the UI stop telling them to check an inbox no mail will reach.
    """

    message: str
    email_configured: bool


class UserResponse(BaseModel):
    id: str
    email: EmailStr


class ApiKeyRequest(BaseModel):
    provider: str
    # Empty string clears the stored key for the provider.
    api_key: str = ""


class ApiKeyStatus(BaseModel):
    """Whether a provider has a key on file — the key itself is never returned."""

    provider: str
    configured: bool
