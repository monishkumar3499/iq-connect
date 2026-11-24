"""
Connections as people see them (`IqConnection`): what "Add a new connection" creates.

A connection has two parts, each set up, signed in to and tracked on its own:

  warehouse  one SQL warehouse on Fabric, Databricks or Snowflake (required)
  model      one Fabric semantic model (optional, whatever the warehouse platform)

Each part is a *slot* ("<connection id>:warehouse" / ":model"): its sign-in, platform
account, setup pick and resulting DataConnection all carry it, so reconnecting or losing one
part never touches the other part or another connection. Every function here takes the
signed-in person's id: another person's connection id behaves exactly like a missing one.
"""

from __future__ import annotations

import re
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from backend.core.connection_manager import connections
from backend.core.connection_manager.credentials import forget_slot
from backend.core.connection_manager.platform_accounts import forget_accounts
from backend.core.dynamic_registry.instructions import (
    DEFAULT_GUARDRAILS,
    DEFAULT_INSTRUCTIONS,
    DEFAULT_SYSTEM_PROMPT,
    DEFAULT_TOOL_INSTRUCTIONS,
    MAX_TEXT,
    compose,
)
from backend.shared.database import utcnow
from backend.shared.models import (
    DataConnection,
    IqConnection,
    OAuthRefreshToken,
    SetupItem,
    User,
)

WAREHOUSE_PART = "warehouse"
MODEL_PART = "model"
# How each part appears in the app's addresses: /connection/<id>/warehouse/...,
# /connection/<id>/semantic-model/fabric/...
PART_PATHS = {WAREHOUSE_PART: "warehouse", MODEL_PART: "semantic-model"}
MODEL_PLATFORM = "fabric"
MAX_NAME = 100


class ConnectionNotFound(Exception):
    """No such connection for this person."""


@dataclass(frozen=True)
class Part:
    connection_id: uuid.UUID
    kind: str  # WAREHOUSE_PART | MODEL_PART

    @property
    def slot(self) -> str:
        return f"{self.connection_id}:{self.kind}"

    @property
    def path(self) -> str:
        """The app's address of this part's setup: /connection/<id>/<warehouse|semantic-model>."""
        return f"/connection/{self.connection_id}/{PART_PATHS[self.kind]}"

    @property
    def is_model(self) -> bool:
        return self.kind == MODEL_PART

    @classmethod
    def parse(cls, slot: str) -> Part | None:
        connection_id, _, kind = (slot or "").partition(":")
        try:
            parsed = uuid.UUID(connection_id)
        except ValueError:
            return None
        return cls(parsed, kind) if kind in PART_PATHS else None


def part_of(row: DataConnection) -> Part | None:
    """Which part of its connection a resource is."""
    if row.iq_connection_id is None:
        return None
    return Part(row.iq_connection_id, MODEL_PART if connections.is_model(row) else WAREHOUSE_PART)


# --- finding and creating ---------------------------------------------------------------------


def owned(session: Session, user_id: uuid.UUID, connection_id: Any) -> IqConnection:
    try:
        parsed = connection_id if isinstance(connection_id, uuid.UUID) else uuid.UUID(
            str(connection_id))
    except ValueError:
        raise ConnectionNotFound() from None
    row = session.get(IqConnection, parsed)
    if row is None or row.user_id != user_id:
        raise ConnectionNotFound()
    return row


def list_for_user(session: Session, user_id: uuid.UUID) -> list[IqConnection]:
    return list(session.scalars(select(IqConnection).where(IqConnection.user_id == user_id)
                                .order_by(IqConnection.created_at.desc())))


def create(session: Session, user: User) -> IqConnection:
    taken = {name.lower() for name in session.scalars(
        select(IqConnection.name).where(IqConnection.user_id == user.id))}
    number = len(taken) + 1
    while f"connection {number}" in taken:
        number += 1
    row = IqConnection(org_id=user.org_id, user_id=user.id, name=f"Connection {number}",
                       use_default_instructions=True, system_prompt=DEFAULT_SYSTEM_PROMPT,
                       tool_instructions=DEFAULT_TOOL_INSTRUCTIONS, guardrails=DEFAULT_GUARDRAILS)
    session.add(row)
    session.flush()
    return row


def rename(session: Session, row: IqConnection, name: str) -> None:
    name = " ".join(name.split())[:MAX_NAME]
    if not name:
        raise ValueError("Give the connection a name.")
    clash = session.scalars(select(IqConnection.id).where(
        IqConnection.user_id == row.user_id, IqConnection.id != row.id,
        IqConnection.name.ilike(name))).first()
    if clash is not None:
        raise ValueError("You already have a connection with that name.")
    row.name = name


def resources(session: Session, row: IqConnection) -> dict[str, DataConnection | None]:
    """The connection's warehouse and semantic model (None where not set up)."""
    found: dict[str, DataConnection | None] = {WAREHOUSE_PART: None, MODEL_PART: None}
    for resource in session.scalars(select(DataConnection).where(
            DataConnection.iq_connection_id == row.id)
            .order_by(DataConnection.created_at.desc())):
        kind = MODEL_PART if connections.is_model(resource) else WAREHOUSE_PART
        found[kind] = found[kind] or resource
    return found


def latest_items(session: Session, row: IqConnection) -> dict[str, SetupItem | None]:
    """Each part's most recent setup pick (to report one that failed or is connecting)."""
    found: dict[str, SetupItem | None] = {WAREHOUSE_PART: None, MODEL_PART: None}
    for kind in found:
        found[kind] = session.scalars(select(SetupItem).where(
            SetupItem.user_id == row.user_id, SetupItem.slot == Part(row.id, kind).slot)
            .order_by(SetupItem.updated_at.desc())).first()
    return found


# --- statuses -----------------------------------------------------------------------------


def part_status(resource: DataConnection | None, item: SetupItem | None) -> str:
    """
    active | expired | needs_sign_in | failed | connecting | pending | not_configured --
    from the part's resource when there is one, else from its latest setup pick.
    """
    if resource is not None:
        return {"active": "active", "expired": "expired"}.get(resource.status, "needs_sign_in")
    if item is not None:
        return {"failed": "failed", "connecting": "connecting"}.get(item.status, "pending")
    return "not_configured"


def ready_to_complete(statuses: dict[str, str]) -> str:
    """'' when the connection can be completed, else why not (a sentence)."""
    if statuses[WAREHOUSE_PART] != "active":
        return "Connect a data warehouse first: it must be connected (green) to finish."
    if statuses[MODEL_PART] not in ("active", "not_configured"):
        return ("The semantic model isn't connected. Reconnect it, or remove it -- it is "
                "optional.")
    return ""


# --- MCP URL and instructions --------------------------------------------------------------


def mcp_url(settings: Any, row: IqConnection) -> str:
    """The connection's own MCP URL (served by its warehouse platform's container)."""
    if not row.warehouse_platform:
        return ""
    return connection_mcp_url(settings, row.warehouse_platform, row.id)


def connection_mcp_url(settings: Any, platform: str, connection_id: uuid.UUID) -> str:
    base = (f"{settings.public_base_url}/{platform}/mcp" if settings.mcp_platform
            else f"{settings.public_base_url}/mcp")
    return f"{base}/{connection_id}"


_UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"


def parse_resource(settings: Any, platform_keys: list[str],
                   resource: str) -> tuple[str, uuid.UUID] | None:
    """(platform or '', connection id) when `resource` is one of our connection MCP URLs."""
    base = re.escape(settings.public_base_url)
    if settings.mcp_platform:
        found = re.fullmatch(rf"{base}/([a-z][a-z0-9_]*)/mcp/({_UUID})", resource or "")
        if found is None or found.group(1) not in platform_keys:
            return None
        return found.group(1), uuid.UUID(found.group(2))
    found = re.fullmatch(rf"{base}/mcp/({_UUID})", resource or "")
    return ("", uuid.UUID(found.group(1))) if found else None


def instructions_for(row: IqConnection) -> str:
    """What Claude is told when it connects to this connection (defaults, or the person's)."""
    if row.use_default_instructions:
        return DEFAULT_INSTRUCTIONS
    return compose(row.system_prompt, row.tool_instructions, row.guardrails)


def save_instructions(row: IqConnection, *, use_defaults: bool, system_prompt: str,
                      tool_instructions: str, guardrails: str) -> None:
    for label, value in (("The system prompt", system_prompt),
                         ("The tool instructions", tool_instructions),
                         ("The guardrails", guardrails)):
        if len(value) > MAX_TEXT:
            raise ValueError(f"{label} is too long: keep it to {MAX_TEXT:,} characters.")
    row.use_default_instructions = use_defaults
    if use_defaults:
        system_prompt, tool_instructions, guardrails = (
            DEFAULT_SYSTEM_PROMPT, DEFAULT_TOOL_INSTRUCTIONS, DEFAULT_GUARDRAILS)
    row.system_prompt = system_prompt.strip()
    row.tool_instructions = tool_instructions.strip()
    row.guardrails = guardrails.strip()


# --- removing ------------------------------------------------------------------------------


def remove_part(session: Session, row: IqConnection, kind: str) -> None:
    """Forget one part: its resource, setup picks, platform accounts and sign-ins."""
    part = Part(row.id, kind)
    for resource in session.scalars(select(DataConnection).where(
            DataConnection.iq_connection_id == row.id)):
        if (MODEL_PART if connections.is_model(resource) else WAREHOUSE_PART) == kind:
            session.delete(resource)
    session.execute(SetupItem.__table__.delete().where(
        SetupItem.user_id == row.user_id, SetupItem.slot == part.slot))
    forget_accounts(session, row.user_id, part.slot)
    forget_slot(session, row.user_id, part.slot)
    if kind == WAREHOUSE_PART:
        # A connection without its warehouse has nothing to serve: set it up again.
        row.warehouse_platform = None
        row.completed_at = None


def delete(session: Session, settings: Any, row: IqConnection) -> None:
    """The connection and everything it owns; Claude's tokens for its MCP URL stop at once."""
    url = mcp_url(settings, row)
    for kind in PART_PATHS:
        remove_part(session, row, kind)
    if url:
        session.execute(update(OAuthRefreshToken).where(
            OAuthRefreshToken.user_id == row.user_id, OAuthRefreshToken.resource == url,
            OAuthRefreshToken.revoked_at.is_(None)).values(revoked_at=utcnow()))
    session.delete(row)
