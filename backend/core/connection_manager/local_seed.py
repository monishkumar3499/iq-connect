"""
Local testing only (APP_ENV=dev): set up one connection from a file instead of clicking
through Add a new connection -- `docker compose run --rm iq-seed` (README section 15.1),
which runs `python -m backend.main seed-connections` with ./local-test.env mounted.

The owner allowed this one exception to "no personal sign-in secrets in env files"
(2026-12-03) for local testing: the file is read once, every value goes through the same
setup driver the web app uses (checked with the platform, secrets envelope-encrypted in the
database), and the command refuses to run outside APP_ENV=dev. The file itself is never in
git or the image (.gitignore / .dockerignore). Only the file is read, never the process
environment: the containers carry the server's .env, whose DATABRICKS_HOST / SNOWFLAKE_*
are server defaults, not this person's values.

The file (see local-test.env.example): every platform's values may be filled in at once;
WAREHOUSE_PLATFORM chooses which warehouse the connection uses.

  IQ_USER_EMAIL=you@company.com          whose connection this is
  WAREHOUSE_PLATFORM=databricks          fabric | databricks | snowflake
  FABRIC_* / DATABRICKS_* / SNOWFLAKE_*  per platform: _AUTH (a sign-in method), that
                                         method's fields (_HOST, _TOKEN, _CLIENT_ID, ...),
                                         _WORKSPACE, _WAREHOUSE, _CATALOG (_DATABASE on
                                         Snowflake), _SCHEMAS
  FABRIC_SEMANTIC_MODEL=...              optional, whatever the warehouse platform: semantic
                                         models always come from Fabric (FABRIC_AUTH and its
                                         values; FABRIC_SEMANTIC_MODEL_WORKSPACE, default
                                         FABRIC_WORKSPACE)

Each platform keeps its own connection ("Local Databricks", ...), so switching
WAREHOUSE_PLATFORM back and forth reuses the same connection and MCP URL. Methods that need a
browser (Microsoft SSO, Databricks OAuth, Snowflake OAuth) are saved and then reported: sign
in once on the connection's page, run the command again, and it carries on from there.
Running it again is always safe: a working sign-in is kept, and picks are updated in place.
"""

from __future__ import annotations

import json
import os
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from sqlalchemy import func, select

from backend.core.auth.identity import DevProvider
from backend.core.auth.users import sign_in
from backend.core.connection_manager import iq_connections, resources
from backend.core.connection_manager.credentials import NotLinked
from backend.core.connection_manager.drivers import (
    MODEL,
    WAREHOUSE,
    AccountPlatformSetup,
    PlatformSetup,
    Resource,
    SetupProblem,
    platform_for,
    platform_statuses,
)
from backend.core.connection_manager.iq_connections import MODEL_PART, WAREHOUSE_PART, Part
from backend.core.connection_manager.resources import Choice
from backend.core.dynamic_registry.base import AdapterError, CredentialRejected
from backend.shared.database import utcnow
from backend.shared.models import IqConnection, SetupItem, User

PLATFORMS = {"fabric": "Fabric", "databricks": "Databricks", "snowflake": "Snowflake"}
# Values a person may have put in .env by mistake: never a server setting (CLAUDE.md).
PERSONAL_SECRETS = ("DATABRICKS_TOKEN", "DATABRICKS_CLIENT_SECRET", "FABRIC_CLIENT_SECRET",
                    "SNOWFLAKE_CLIENT_SECRET")
# The one Claude Desktop entry for the local connection (README section 15.1).
DESKTOP_SERVER = "iq-connect-local"
# The local bridge Claude Desktop runs for each connection (README section 15.1). Pinned:
# the package changed maintainers in 2026-08 (geelen -> punkpeye/glama); update deliberately.
MCP_REMOTE = "mcp-remote@0.16.6"

OK, TODO, FAIL = "  ok  ", " todo ", " FAIL "
PROBLEMS = (NotLinked, CredentialRejected, AdapterError, SetupProblem)


class SeedError(Exception):
    """A mistake in the seed file or a refusal: printed, never a stack trace."""


@dataclass
class PartSpec:
    platform: str
    auth: str
    values: dict[str, str]          # the sign-in method's fields, by field name
    workspace: str = ""
    resource: str = ""              # warehouse, or semantic model (name or id)
    catalog: str = ""
    schemas: list[str] = field(default_factory=list)


@dataclass
class ConnectionSpec:
    name: str
    warehouse: PartSpec
    model: PartSpec | None


# --- reading the file -------------------------------------------------------------------


def read_values(path: str) -> dict[str, str]:
    """The file's values (only the file: see the module docstring)."""
    from dotenv import dotenv_values

    file = Path(path)
    if not file.is_file():
        raise SeedError(f"{path} not found. Copy local-test.env.example to local-test.env in "
                        "the project folder and fill it in.")
    leaked = [k for k in PERSONAL_SECRETS if os.environ.get(k)]
    if leaked:
        _say(TODO, f"{', '.join(leaked)} is set in the server's environment (.env?): personal "
                   "sign-in values belong only in local-test.env. Remove it from .env.")
    return {k.upper(): (v or "").strip() for k, v in dotenv_values(file).items()}


def _part_spec(values: dict[str, str], platform: str, resource_key: str) -> PartSpec:
    """One platform's block: FABRIC_AUTH, FABRIC_CLIENT_ID, ... -> its sign-in and picks."""
    p = platform.upper() + "_"
    own = {k[len(p):].lower(): v for k, v in values.items() if k.startswith(p) and v}
    auth = own.get("auth", "").lower()
    if not auth:
        raise SeedError(f"Set {p}AUTH: how {PLATFORMS[platform]} signs in.")
    return PartSpec(
        platform=platform, auth=auth, values=own, workspace=own.get("workspace", ""),
        resource=own.get(resource_key, ""),
        catalog=own.get("database" if platform == "snowflake" else "catalog", ""),
        schemas=[s.strip() for s in own.get("schemas", "").split(",") if s.strip()])


def parse(values: dict[str, str]) -> tuple[str, ConnectionSpec]:
    email = values.get("IQ_USER_EMAIL", "").lower()
    if "@" not in email:
        raise SeedError("Set IQ_USER_EMAIL: the email you sign in to the web app with.")
    platform = values.get("WAREHOUSE_PLATFORM", "").lower()
    if platform not in PLATFORMS:
        raise SeedError(f"Set WAREHOUSE_PLATFORM to one of: {', '.join(PLATFORMS)}.")
    warehouse = _part_spec(values, platform, "warehouse")
    if not warehouse.resource:
        raise SeedError(f"Set {platform.upper()}_WAREHOUSE: the warehouse's name (or id).")
    model = None
    if values.get("FABRIC_SEMANTIC_MODEL"):
        # Semantic models always come from Fabric, whatever the warehouse platform.
        model = _part_spec(values, iq_connections.MODEL_PLATFORM, "semantic_model")
        model.workspace = values.get("FABRIC_SEMANTIC_MODEL_WORKSPACE") or model.workspace
        model.catalog, model.schemas = "", []
    name = values.get("CONNECTION_NAME") or f"Local {PLATFORMS[platform]}"
    return email, ConnectionSpec(name, warehouse, model)


# --- the person ---------------------------------------------------------------------------


def _user(state: Any, email: str) -> uuid.UUID:
    """Their user: the existing one, or (dev sign-in only) registered as a sign-in would."""
    with state.db.session() as session:
        found = list(session.scalars(select(User).where(func.lower(User.email) == email)))
        if len(found) == 1:
            return found[0].id
        if len(found) > 1:
            raise SeedError(f"More than one user signs in as {email}; use the web app.")
        provider = state.identity
        if not isinstance(provider, DevProvider):
            raise SeedError(f"No user {email} yet: sign in to the web app once, then run "
                            "this again.")
        identity = provider.finish({}, {"code": provider.make_code(email, "")})
        return sign_in(session, identity).id


# --- one connection ------------------------------------------------------------------------


def _say(mark: str, text: str) -> None:
    print(f"[{mark}] {text}")


def _connection(state: Any, user_id: uuid.UUID, name: str) -> uuid.UUID:
    with state.db.session() as session:
        row = session.scalars(select(IqConnection).where(
            IqConnection.user_id == user_id, IqConnection.name.ilike(name))).first()
        if row is None:
            row = iq_connections.create(session, session.get(User, user_id))
            iq_connections.rename(session, row, name)
        return row.id


def _pick(found: list[Resource], wanted: str, what: str) -> Resource:
    """`wanted` by id, else by name (case ignored); with nothing wanted, the only one."""
    if not wanted:
        if len(found) == 1:
            return found[0]
        raise SeedError(f"Name the {what}: one of {', '.join(r.name or r.id for r in found)}"
                        if found else f"No {what} is visible to this sign-in.")
    match = next((r for r in found if r.id == wanted), None) or next(
        (r for r in found if r.name.lower() == wanted.lower()), None)
    if match is None:
        names = ", ".join(r.name or r.id for r in found) or "none"
        raise SeedError(f"No {what} '{wanted}' visible to this sign-in (visible: {names}).")
    return match


def _workspace(driver: PlatformSetup, spec: PartSpec) -> Resource:
    every = driver.workspaces()
    if not spec.workspace and isinstance(driver, AccountPlatformSetup):
        # A Databricks workspace / Snowflake account is the address the person typed.
        typed = (spec.values.get("host") or spec.values.get("account") or "").lower()
        mine = [w for w in every if w.id.lower() in typed or typed in w.id.lower()]
        if typed and mine:
            return mine[0]
    return _pick(every, spec.workspace,
                 "workspace" if driver.key == "fabric" else f"{driver.label} workspace/account")


def _works(driver: PlatformSetup, spec: PartSpec) -> str:
    """'' when this part can already browse its platform, else why not."""
    try:
        if not driver.linked():
            return "not signed in yet"
        workspace = _workspace(driver, spec)
        (driver.models if driver.part.is_model else driver.warehouses)(workspace.id)
        return ""
    except (*PROBLEMS, SeedError) as error:
        return str(error) or type(error).__name__


def _sign_in(driver: PlatformSetup, spec: PartSpec, again: bool, page: str) -> bool:
    """True when the part is signed in; False when the person must finish it in a browser."""
    methods = {m.key: m for m in driver.methods()}
    if spec.auth not in methods:
        raise SeedError(f"{driver.label} has no sign-in method '{spec.auth}' (choose one of: "
                        f"{', '.join(methods)}).")
    method = methods[spec.auth]
    if not method.available:
        raise SeedError(f"{driver.label} '{spec.auth}' isn't available: {method.why_not}")
    problem = "" if again else _works(driver, spec)
    if not again and not problem:
        _say(OK, f"{driver.label}: already signed in (kept; --sign-in-again replaces it)")
        return True
    if problem and problem != "not signed in yet":
        _say(TODO, f"{driver.label}: the saved sign-in doesn't work ({problem}); signing in "
                   "with the file's values")
    # The file may hold every method's values: only this method's fields are sent.
    values = {f.name: spec.values.get(f.name) or f.value for f in method.fields}
    try:
        redirect = driver.save_sign_in(method.key, values, driver.workspaces_page())
    except SetupProblem as error:
        raise SeedError(f"{driver.label} refused the sign-in: {error}") from None
    if redirect.startswith("/auth/"):
        _say(TODO, f"{driver.label} '{method.label}' needs a browser once: open {page} "
                   "(signed in as IQ_USER_EMAIL), press Sign in on this part, then run "
                   "`docker compose run --rm iq-seed` again.")
        return False
    _say(OK, f"{driver.label}: signed in with {method.label}")
    return True


def _connect(state: Any, user_id: uuid.UUID, driver: PlatformSetup, spec: PartSpec) -> bool:
    workspace = _workspace(driver, spec)
    if driver.part.is_model:
        model = _pick(driver.models(workspace.id), spec.resource, "semantic model")
        choice = Choice(MODEL, model)
    else:
        warehouse = _pick(driver.warehouses(workspace.id), spec.resource, "warehouse")
        catalog = ""
        if driver.has_catalogs:
            catalogs = driver.catalogs(workspace.id)
            catalog = spec.catalog if spec.catalog in catalogs else ""
            if not catalog:
                word = "database" if driver.key == "snowflake" else "catalog"
                raise SeedError(f"Set the {word} (_CATALOG): one of {', '.join(catalogs)}.")
        real = driver.schemas(workspace.id, warehouse, catalog)
        missing = sorted(set(spec.schemas) - set(real))
        if missing:
            raise SeedError(f"Not readable here: {', '.join(missing)} (readable: "
                            f"{', '.join(real) or 'none'}).")
        chosen = [s for s in real if s in spec.schemas] if spec.schemas else real
        choice = Choice(WAREHOUSE, warehouse, catalog, tuple(chosen))
    item_id = resources.record_choices(state.db, user_id, driver.key, workspace, [choice],
                                       driver.slot)[0]
    outcome = resources.connect_item(state, user_id, item_id)
    with state.db.session() as session:
        item = session.get(SetupItem, item_id)
        label = f"{driver.label} {item.resource_name}" + (f" ({item.catalog}: "
                                                         f"{', '.join(item.schemas or [])})"
                                                         if item.catalog else "")
        error = item.error
    if outcome == "connected":
        _say(OK, f"connected {label}")
        return True
    _say(FAIL, f"{label}: {error or outcome}")
    return False


def _part(state: Any, user_id: uuid.UUID, connection_id: uuid.UUID, kind: str,
          spec: PartSpec, again: bool) -> bool:
    part = Part(connection_id, kind)
    driver = platform_for(state, spec.platform, user_id, part)
    if driver is None:
        status = next((s for s in platform_statuses(state) if s.key == spec.platform), None)
        raise SeedError(f"{spec.platform} isn't available on this server"
                        + (f": {status.why_not}" if status and status.why_not else "."))
    page = f"{state.settings.public_base_url}/connection/{connection_id}/setup"
    try:
        if not _sign_in(driver, spec, again, page):
            return False
        return _connect(state, user_id, driver, spec)
    except PROBLEMS as error:
        raise SeedError(f"{driver.label}: {error}") from None


def _complete(state: Any, user_id: uuid.UUID, connection_id: uuid.UUID) -> str:
    """The connection's MCP URL once both parts are fine (as the web app's Finish), else ''."""
    with state.db.session() as session:
        row = iq_connections.owned(session, user_id, connection_id)
        found, items = iq_connections.resources(session, row), iq_connections.latest_items(
            session, row)
        statuses = {k: iq_connections.part_status(found[k], items[k]) for k in found}
        why = iq_connections.ready_to_complete(statuses)
        if why:
            _say(TODO, f"not finished yet: {why}")
            return ""
        row.completed_at = row.completed_at or utcnow()
        return iq_connections.mcp_url(state.settings, row)


def seed_one(state: Any, user_id: uuid.UUID, spec: ConnectionSpec, again: bool) -> str:
    model = " + Fabric semantic model" if spec.model else ""
    print(f"\nConnection: {spec.name} ({spec.warehouse.platform} warehouse{model})")
    connection_id = _connection(state, user_id, spec.name)
    if not _part(state, user_id, connection_id, WAREHOUSE_PART, spec.warehouse, again):
        return ""
    if spec.model is not None and not _part(state, user_id, connection_id, MODEL_PART,
                                            spec.model, again):
        return ""
    url = _complete(state, user_id, connection_id)
    if url:
        _say(OK, f"ready. MCP URL: {url}")
    return url


# --- Claude Desktop --------------------------------------------------------------------


def desktop_config(url: str) -> dict[str, Any]:
    """The claude_desktop_config.json entry: the local mcp-remote bridge to the connection."""
    args = ["-y", MCP_REMOTE, url]
    if url.startswith("http://"):
        args.append("--allow-http")
    return {"mcpServers": {DESKTOP_SERVER: {"command": "npx", "args": args}}}


def run(state: Any, path: str, again: bool = False) -> int:
    if not state.settings.is_dev:
        print("seed-connections is for local testing only: it runs with APP_ENV=dev.")
        return 2
    try:
        email, spec = parse(read_values(path))
        user_id = _user(state, email)
        print(f"Setting up the local connection for {email}")
        url = seed_one(state, user_id, spec, again)
    except SeedError as error:
        _say(FAIL, str(error))
        return 2
    if not url:
        print("\nNot ready yet: see the lines above, then run this again.")
        return 1
    print(f"\nClaude Desktop: put this in claude_desktop_config.json (replace an older "
          f"\"{DESKTOP_SERVER}\" entry), then quit and reopen Claude Desktop:\n")
    print(json.dumps(desktop_config(url), indent=2))
    return 0
