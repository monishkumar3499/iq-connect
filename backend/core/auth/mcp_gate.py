"""
The front door of /mcp: no valid access token, no entry.

A missing or bad token gets `401` with `WWW-Authenticate: Bearer
resource_metadata="..."`. That header is how Claude discovers where to sign in
(it starts the whole OAuth flow from it), so its exact shape matters.

A valid token puts the caller (person, client, scope) into a context variable
for the duration of the request. Tools read it from there; nothing a tool
receives as an argument can change who the caller is.

The only URLs served are connections' own (`<mcp path>/<connection id>`): a token issued
for exactly that URL (its audience), a connection that is the token's person's own, finished
and served here. The caller then carries the connection and its instructions, and every tool
reaches only that connection's warehouse and semantic model.
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import Callable
from contextvars import ContextVar
from dataclasses import dataclass, replace

from starlette.datastructures import Headers
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

from backend.core.auth.oauth.common import SCOPE
from backend.core.security.tokens import AccessTokens, InvalidToken

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Caller:
    user_id: uuid.UUID
    client_id: str
    scope: frozenset[str]
    # Set on a connection's own MCP URL: only this connection's resources are reachable.
    connection_id: uuid.UUID | None = None
    # What Claude is told at `initialize` for this connection ("" = the defaults).
    instructions: str = ""


class ConnectionRefused(Exception):
    """The connection in the URL can't be used here (message safe to show, HTTP status)."""

    def __init__(self, message: str, status: int = 404) -> None:
        super().__init__(message)
        self.status = status


CALLER: ContextVar[Caller | None] = ContextVar("iq_caller", default=None)


def current_caller() -> Caller:
    caller = CALLER.get()
    if caller is None:  # only reachable if a tool were served without the gate
        raise RuntimeError("tool called without an authenticated caller")
    return caller


class McpGate:
    def __init__(self, inner: ASGIApp, tokens: AccessTokens, *, audience: str,
                 metadata_url: str,
                 load_connection: Callable[[uuid.UUID, uuid.UUID], str] | None = None) -> None:
        self._inner = inner
        self._tokens = tokens
        self._audience = audience
        self._metadata_url = metadata_url
        # (person, connection) -> the connection's instructions, or ConnectionRefused.
        self._load_connection = load_connection

    def _refuse(self, status: int, error: str | None, description: str,
                metadata_url: str = "") -> JSONResponse:
        challenge = f'Bearer resource_metadata="{metadata_url or self._metadata_url}"'
        if error:
            challenge += f', error="{error}"'
        if error == "insufficient_scope":
            challenge += f', scope="{SCOPE}"'
        return JSONResponse(
            {"error": error or "invalid_request", "error_description": description},
            status_code=status,
            headers={"WWW-Authenticate": challenge},
        )

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # Only a connection's own URL is served: <base>/<connection id>.
        try:
            connection_id = uuid.UUID(str((scope.get("path_params") or {})["connection_id"]))
        except (KeyError, ValueError):
            await JSONResponse({"error": "not_found"}, status_code=404)(scope, receive, send)
            return
        # A connection's URL is its own resource: its token, its discovery document.
        suffix = f"/{connection_id}"
        audience, metadata_url = self._audience + suffix, self._metadata_url + suffix
        authorization = Headers(scope=scope).get("authorization", "")
        kind, _, token = authorization.partition(" ")
        if kind.lower() != "bearer" or not token.strip():
            # No error code when no token was sent at all (RFC 6750 3.1).
            await self._refuse(401, None, "Sign in to use this connector", metadata_url)(
                scope, receive, send)
            return
        try:
            claims = self._tokens.verify(token.strip(), audience=audience)
            caller = Caller(
                user_id=uuid.UUID(claims["sub"]),
                client_id=str(claims.get("client_id", "")),
                scope=frozenset(str(claims.get("scope", "")).split()),
            )
        except (InvalidToken, ValueError, KeyError) as error:
            log.info("Rejected access token: %s", error)
            await self._refuse(401, "invalid_token", "The access token is invalid or expired",
                               metadata_url)(scope, receive, send)
            return
        if SCOPE not in caller.scope:
            await self._refuse(403, "insufficient_scope", f"The token lacks scope {SCOPE}",
                               metadata_url)(scope, receive, send)
            return
        if self._load_connection is None:
            await JSONResponse({"error": "not_found"}, status_code=404)(scope, receive, send)
            return
        try:
            instructions = await asyncio.to_thread(self._load_connection, caller.user_id,
                                                   connection_id)
        except ConnectionRefused as refused:
            await JSONResponse({"error": "connection_unavailable",
                                "error_description": str(refused)},
                               status_code=refused.status)(scope, receive, send)
            return
        caller = replace(caller, connection_id=connection_id, instructions=instructions)

        reset = CALLER.set(caller)
        try:
            await self._inner(scope, receive, send)
        finally:
            CALLER.reset(reset)
