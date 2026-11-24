"""
The two discovery documents Claude reads before signing in.

Written out by hand rather than generated from a URL type: several URL types
normalise "https://host" to "https://host/", and Claude compares `issuer` and
`authorization_servers` with the URL it fetched character for character. A
mismatch makes it abandon the sign-in without saying why.
"""

from __future__ import annotations

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from backend.core.auth.oauth.common import SCOPE
from backend.core.connection_manager import iq_connections

router = APIRouter(tags=["oauth"])


WELL_KNOWN_RESOURCE = "/.well-known/oauth-protected-resource"


def resource_metadata_url(settings) -> str:
    """Where this service's /mcp tells Claude to read its protected-resource document."""
    return f"{settings.public_base_url}{WELL_KNOWN_RESOURCE}{settings.mcp_path}"


def _document(settings, resource: str) -> JSONResponse:
    return JSONResponse({
        # Must equal the connector URL exactly.
        "resource": resource,
        "authorization_servers": [settings.issuer],
        "scopes_supported": [SCOPE],
        "bearer_methods_supported": ["header"],
    })


# RFC 9728 places the document at the well-known path *plus* the resource's path
# (/databricks/mcp/<connection id>). Any copy answers for any connection URL of the
# deployment, so the gateway may send these to whichever service is up.
@router.get(WELL_KNOWN_RESOURCE + "/{resource_path:path}")
def protected_resource_for(request: Request, resource_path: str) -> JSONResponse:
    state = request.app.state
    settings = state.settings
    resource = f"{settings.public_base_url}/{resource_path}"
    if not is_our_resource(state, resource):
        return JSONResponse({"error": "not_found"}, status_code=404)
    return _document(settings, resource)


def is_our_resource(state, resource: str) -> bool:
    """A connection's own MCP URL on this deployment (the only resources we issue tokens for)."""
    keys = [p.key for p in state.platforms.plugins()]
    return iq_connections.parse_resource(state.settings, keys, resource) is not None


@router.get("/.well-known/oauth-authorization-server")
def authorization_server(request: Request) -> JSONResponse:
    settings = request.app.state.settings
    base = settings.issuer
    document = {
        "issuer": base,
        "authorization_endpoint": f"{base}/oauth/authorize",
        "token_endpoint": f"{base}/oauth/token",
        "registration_endpoint": f"{base}/oauth/register",
        "revocation_endpoint": f"{base}/oauth/revoke",
        "response_types_supported": ["code"],
        "grant_types_supported": ["authorization_code", "refresh_token"],
        "code_challenge_methods_supported": ["S256"],
        # Claude is a public client: no secret, PKCE instead. Claude refuses
        # a server that does not list "none" here.
        "token_endpoint_auth_methods_supported": ["none"],
        "revocation_endpoint_auth_methods_supported": ["none"],
        "scopes_supported": [SCOPE],
        # We add `iss` to every authorization response (RFC 9207), which
        # protects clients that talk to several servers from mix-ups.
        "authorization_response_iss_parameter_supported": True,
    }
    if settings.oauth_cimd_enabled:
        document["client_id_metadata_document_supported"] = True
    return JSONResponse(document)
