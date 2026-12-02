"""Settings page: your own LLM provider API keys and Fabric deployment credentials.

Both are stored encrypted per-user on the server and are never shown back to you.
"""

from __future__ import annotations

import streamlit as st
from api_client import ApiClient, ApiError
from components.auth import ensure_authenticated
from components.layout import render_sidebar

client: ApiClient = ensure_authenticated()
render_sidebar(client, active="settings")
st.title("⚙ Settings")

tab_keys, tab_fabric = st.tabs(["🔑 AI provider keys", "🚀 Fabric deployment"])

# ── AI provider keys ─────────────────────────────────────────────────────────
with tab_keys:
    st.caption(
        "Add your own API key for each AI provider you want to use. Keys are encrypted "
        "per-user on the server and are **never** shown back to you. Without one, the "
        "tool falls back to a server-wide key if the administrator configured one."
    )

    try:
        statuses = client.list_api_keys()
    except ApiError as exc:
        st.error(str(exc))
        st.stop()

    _LABELS = {
        "google": "Google (Gemini)",
        "anthropic": "Anthropic (Claude)",
        "openai": "OpenAI (GPT)",
    }

    for status in statuses:
        provider = status["provider"]
        label = _LABELS.get(provider, provider.title())
        configured = status["configured"]

        st.divider()
        badge = "✅ configured" if configured else "— not set"
        st.subheader(f"{label}  ·  {badge}")

        col_in, col_save, col_clear = st.columns([4, 1, 1])
        new_key = col_in.text_input(
            f"{label} API key",
            type="password",
            key=f"key_{provider}",
            placeholder="Paste key to set or replace",
            label_visibility="collapsed",
        )
        if col_save.button("Save", key=f"save_{provider}", disabled=not new_key.strip()):
            try:
                client.set_api_key(provider, new_key.strip())
                st.success(f"{label} key saved.")
                st.rerun()
            except ApiError as exc:
                st.error(str(exc))
        if col_clear.button("Clear", key=f"clear_{provider}", disabled=not configured):
            try:
                client.delete_api_key(provider)
                st.info(f"{label} key removed.")
                st.rerun()
            except ApiError as exc:
                st.error(str(exc))

# ── Fabric deployment ────────────────────────────────────────────────────────
with tab_fabric:
    st.caption(
        "Publish generated reports straight to your own Microsoft Fabric workspace "
        "instead of downloading them. Your token is encrypted per-user on the server and "
        "is **never** shown back to you."
    )

    try:
        fabric = client.get_fabric_credentials()
    except ApiError as exc:
        st.error(str(exc))
        fabric = {"configured": False, "workspace_id": None}

    if fabric.get("configured"):
        st.success(f"Connected to workspace `{fabric.get('workspace_id')}`", icon="✅")
    else:
        st.info("No Fabric credentials saved — reports are download-only.", icon="ℹ️")

    st.divider()
    workspace_id = st.text_input(
        "Workspace ID",
        value=fabric.get("workspace_id") or "",
        placeholder="00000000-0000-0000-0000-000000000000",
        help="The GUID in your Fabric workspace URL: app.fabric.microsoft.com/groups/<id>",
    )
    token = st.text_input(
        "Access token",
        type="password",
        placeholder="Paste a token with write access to that workspace",
        help="A bearer token for the Fabric REST API. Stored encrypted; never displayed.",
    )

    col_save, col_clear = st.columns(2)
    if col_save.button(
        "Save credentials", type="primary", use_container_width=True,
        disabled=not (workspace_id.strip() and token.strip()),
    ):
        try:
            client.set_fabric_credentials(workspace_id.strip(), token.strip())
            st.success("Fabric credentials saved.")
            st.rerun()
        except ApiError as exc:
            st.error(str(exc))

    if col_clear.button(
        "Clear credentials", use_container_width=True,
        disabled=not fabric.get("configured"),
    ):
        try:
            client.delete_fabric_credentials()
            st.info("Fabric credentials removed.")
            st.rerun()
        except ApiError as exc:
            st.error(str(exc))

    st.caption(
        "Tokens are short-lived — if a deployment later fails with an authentication "
        "error, paste a fresh one here."
    )
