"""
Connections (IqConnection): what "Add a new connection" creates and My connections lists.

  POST   /api/iq-connections                      a new, empty connection -> {id}
  GET    /api/iq-connections                      the person's connections, with statuses
  GET    /api/iq-connections/{id}                 one connection: parts, instructions, URL
  PATCH  /api/iq-connections/{id}                 rename
  PUT    /api/iq-connections/{id}/instructions    system prompt, tool instructions, guardrails
  POST   /api/iq-connections/{id}/complete        finish setup -> its MCP URL
  DELETE /api/iq-connections/{id}/parts/{part}    forget the warehouse or the semantic model
  DELETE /api/iq-connections/{id}                 delete it (Claude loses access at once)

Every call is the signed-in person's own: another person's connection id behaves exactly like
a missing one. Changes are CSRF-protected JSON posts (common.change) and audited.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Request
from starlette.concurrency import run_in_threadpool

from backend.core.connection_manager import iq_connections
from backend.core.connection_manager.credentials import linked_usernames
from backend.core.connection_manager.iq_connections import (
    MODEL_PART,
    PART_PATHS,
    WAREHOUSE_PART,
    ConnectionNotFound,
)
from backend.core.dynamic_registry.instructions import defaults
from backend.core.security.audit import record
from backend.core.web.account import connection_json
from backend.core.web.common import ApiError, change, person, text
from backend.core.web.setup import item_json
from backend.shared.database import utcnow
from backend.shared.models import IqConnection, User

router = APIRouter(prefix="/api/iq-connections", tags=["connections"])


def _owned(session, user_id, connection_id: str) -> IqConnection:
    try:
        return iq_connections.owned(session, user_id, connection_id)
    except ConnectionNotFound:
        raise ApiError(404, "not_found", "That connection no longer exists.") from None


def _summary(request: Request, session, row: IqConnection, accounts: dict) -> dict[str, Any]:
    state = request.app.state
    found = iq_connections.resources(session, row)
    items = iq_connections.latest_items(session, row)
    labels = {p.key: p.label for p in state.platforms.plugins()}
    parts: dict[str, Any] = {}
    statuses: dict[str, str] = {}
    for kind in PART_PATHS:
        resource, item = found[kind], items[kind]
        statuses[kind] = iq_connections.part_status(resource, item)
        platform = resource.platform if resource else (item.platform if item else (
            row.warehouse_platform if kind == WAREHOUSE_PART else ""))
        parts[kind] = {
            "status": statuses[kind], "platform": platform or "",
            "platformLabel": labels.get(platform or "", platform or ""),
            "workspace": item.workspace_name if item else "",
            "resource": connection_json(resource, accounts, item) if resource else None,
            "item": item_json(item),
            "path": iq_connections.Part(row.id, kind).path,
        }
    complete = row.completed_at is not None
    return {
        "id": str(row.id), "name": row.name,
        "warehousePlatform": row.warehouse_platform or "",
        "complete": complete,
        "completedAt": row.completed_at.isoformat() if row.completed_at else None,
        "createdAt": row.created_at.isoformat() if row.created_at else None,
        # Shown once the setup is finished: until then Claude couldn't use it anyway.
        "mcpUrl": iq_connections.mcp_url(state.settings, row) if complete else "",
        "parts": parts,
        "notReady": iq_connections.ready_to_complete(statuses),
        "instructions": {"useDefaults": row.use_default_instructions},
    }


@router.post("")
async def create(request: Request) -> dict[str, Any]:
    browser, _ = await change(request)
    state = request.app.state

    def work() -> dict[str, Any]:
        with state.db.session() as session:
            user = session.get(User, browser.user_id)
            if user is None:
                raise ApiError(401, "signed_out", "Sign in to continue.")
            row = iq_connections.create(session, user)
            found = {"id": str(row.id)}
            org_id = user.org_id
        record(state.db, org_id=org_id, user_id=browser.user_id, tool="connection_created",
               outcome="ok", duration_ms=0, statement=found["id"])
        return found

    return await run_in_threadpool(work)


@router.get("")
def list_connections(request: Request) -> dict[str, Any]:
    browser = person(request)
    state = request.app.state
    with state.db.session() as session:
        accounts = linked_usernames(session, state.secrets, browser.user_id)
        return {"connections": [_summary(request, session, row, accounts) for row in
                                iq_connections.list_for_user(session, browser.user_id)],
                "connectorsUrl": state.settings.claude_connectors_url}


@router.get("/{connection_id}")
def detail(request: Request, connection_id: str) -> dict[str, Any]:
    browser = person(request)
    state = request.app.state
    with state.db.session() as session:
        row = _owned(session, browser.user_id, connection_id)
        accounts = linked_usernames(session, state.secrets, browser.user_id)
        found = _summary(request, session, row, accounts)
        found["instructions"] = {
            "useDefaults": row.use_default_instructions,
            "systemPrompt": row.system_prompt, "toolInstructions": row.tool_instructions,
            "guardrails": row.guardrails, "defaults": defaults(),
            "max": iq_connections.MAX_TEXT}
        found["connectorsUrl"] = state.settings.claude_connectors_url
        found["chatUrl"] = state.settings.claude_chat_url
        return found


@router.patch("/{connection_id}")
async def rename(request: Request, connection_id: str) -> dict[str, Any]:
    browser, data = await change(request)
    with request.app.state.db.session() as session:
        row = _owned(session, browser.user_id, connection_id)
        try:
            iq_connections.rename(session, row, text(data, "name", limit=200))
        except ValueError as error:
            raise ApiError(400, "name", str(error)) from None
        return {"ok": True, "name": row.name}


@router.put("/{connection_id}/instructions")
async def save_instructions(request: Request, connection_id: str) -> dict[str, Any]:
    browser, data = await change(request)
    state = request.app.state

    def value(key: str) -> str:
        found = data.get(key, "")
        return found if isinstance(found, str) else ""

    with state.db.session() as session:
        row = _owned(session, browser.user_id, connection_id)
        try:
            iq_connections.save_instructions(
                row, use_defaults=bool(data.get("useDefaults", True)),
                system_prompt=value("systemPrompt"), tool_instructions=value("toolInstructions"),
                guardrails=value("guardrails"))
        except ValueError as error:
            raise ApiError(400, "too_long", str(error)) from None
        org_id, defaults_on = row.org_id, row.use_default_instructions
    record(state.db, org_id=org_id, user_id=browser.user_id, tool="connection_instructions",
           outcome="ok", duration_ms=0,
           statement=f"{connection_id}: {'defaults' if defaults_on else 'custom'}")
    return {"ok": True}


@router.post("/{connection_id}/complete")
async def complete(request: Request, connection_id: str) -> dict[str, Any]:
    browser, _ = await change(request)
    state = request.app.state
    with state.db.session() as session:
        row = _owned(session, browser.user_id, connection_id)
        accounts = linked_usernames(session, state.secrets, browser.user_id)
        summary = _summary(request, session, row, accounts)
        if summary["notReady"]:
            raise ApiError(409, "not_ready", summary["notReady"])
        row.completed_at = row.completed_at or utcnow()
        url, org_id = iq_connections.mcp_url(state.settings, row), row.org_id
    record(state.db, org_id=org_id, user_id=browser.user_id, tool="connection_completed",
           outcome="ok", duration_ms=0, statement=url)
    return {"mcpUrl": url}


@router.delete("/{connection_id}/parts/{part}")
async def remove_part(request: Request, connection_id: str, part: str) -> dict[str, Any]:
    browser, _ = await change(request)
    if part not in (WAREHOUSE_PART, MODEL_PART):
        raise ApiError(404, "not_found", "Unknown part.")
    state = request.app.state
    with state.db.session() as session:
        row = _owned(session, browser.user_id, connection_id)
        iq_connections.remove_part(session, row, part)
        org_id = row.org_id
    record(state.db, org_id=org_id, user_id=browser.user_id, tool="connection_part_removed",
           outcome="ok", duration_ms=0, statement=f"{connection_id}:{part}")
    return {"ok": True}


@router.delete("/{connection_id}")
async def delete(request: Request, connection_id: str) -> dict[str, Any]:
    browser, _ = await change(request)
    state = request.app.state
    with state.db.session() as session:
        row = _owned(session, browser.user_id, connection_id)
        org_id, name = row.org_id, row.name
        iq_connections.delete(session, state.settings, row)
    # Audit rows are kept; this one says why the connection's resources stop appearing.
    record(state.db, org_id=org_id, user_id=browser.user_id, tool="connection_deleted",
           outcome="ok", duration_ms=0, statement=f"{connection_id} {name}")
    return {"ok": True}
