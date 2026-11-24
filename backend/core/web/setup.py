"""
The guided setup's JSON API, for one part of one connection (frontend/src/pages/Setup.tsx).

Every setup call names the connection part it works for: `?conn=<connection id>&part=
warehouse|model`. The connection must be the signed-in person's own; a model part is always
Fabric. Each part has its own sign-in, platform account and pick (its slot), so nothing done
here touches another part or another connection.

  GET  /api/session                          who is signed in, the CSRF token, Claude's request
  GET  /api/setup/platforms                  what this server can set up
  GET  /api/setup/{p}/sign-in                how to sign in (POST: the person's choice)
  GET  /api/setup/{p}/workspaces             workspaces (sign in first, if needed)
  GET  /api/setup/{p}/ws/{w}/warehouses      the warehouses (POST {id, catalog}: connect one)
  GET  /api/setup/{p}/ws/{w}/warehouses/{h}/schemas   narrow it (POST: save)
  GET  /api/setup/fabric/ws/{w}/models       the semantic models (POST {id}: connect one)
  POST /api/setup/items/{id}/retry|remove    retry or forget a pick that failed
  GET  /api/connections/{id}/schemas         a saved warehouse's schemas (PUT: save)
  GET  /api/connect                          Claude's Connect page (POST approve / deny)

Connections themselves (create, status, instructions, complete, delete) are in
iq_connections.py. The authorization code for Claude is issued only by Allow on the Connect
page -- an explicit, CSRF-protected post -- through `complete_flow`, so the redirect address
and `state` are the ones Claude sent and were validated at /oauth/authorize.
"""

from __future__ import annotations

import logging
import uuid
from typing import Any

from fastapi import APIRouter, Request
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

from backend.core.auth.oauth.authorize import FlowNotFound, complete_flow, deny_flow
from backend.core.connection_manager import connections, iq_connections, resources
from backend.core.connection_manager.credentials import NotLinked, linked_usernames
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
from backend.core.connection_manager.iq_connections import MODEL_PLATFORM, Part
from backend.core.connection_manager.resources import Choice
from backend.core.dynamic_registry.base import AdapterError, CredentialRejected
from backend.core.security.audit import record
from backend.core.web.common import (
    ApiError,
    bind_flow,
    change,
    flow_id,
    flow_info,
    parse_uuid,
    person,
    text,
    texts,
)
from backend.shared.models import DataConnection, IqConnection, OAuthFlow, SetupItem, User

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["setup"])

MAX_SCHEMAS = 200
EXPIRED = "This sign-in from Claude has expired. Go back to Claude and press Connect again."


# --- who is asking ------------------------------------------------------------------------------


@router.get("/session")
def session_info(request: Request, flow: str = "") -> dict[str, Any]:
    state = request.app.state
    flow = flow_id(flow)
    browser = state.sessions.read(request)
    info = flow_info(request, flow)
    public = {"signedIn": False, "claude": {"app": info["app"]} if info else None,
              "connectorsUrl": state.settings.claude_connectors_url}
    if browser is None:
        return public
    bind_flow(request, flow, browser.user_id)
    with state.db.session() as session:
        user = session.get(User, browser.user_id)
        if user is None:
            return public
        return {**public, "signedIn": True, "email": user.email, "name": user.display_name,
                "csrf": browser.csrf, "isAdmin": user.is_admin}


# --- which connection part, which platform ------------------------------------------------------


def _part(request: Request, key: str, user_id: uuid.UUID) -> Part:
    """The connection part this call works for: the person's own connection, else 404."""
    params = request.query_params
    kind = params.get("part", "")
    if kind not in iq_connections.PART_PATHS:
        raise ApiError(400, "no_part", "Open this step from one of your connections.")
    with request.app.state.db.session() as session:
        try:
            row = iq_connections.owned(session, user_id, params.get("conn", ""))
        except iq_connections.ConnectionNotFound:
            raise ApiError(404, "not_found", "That connection no longer exists.") from None
        part = Part(row.id, kind)
    if part.is_model and key != MODEL_PLATFORM:
        raise ApiError(404, "no_models", "Semantic models come from Microsoft Fabric only.")
    return part


def _driver(request: Request, key: str, user_id, part: Part | None = None) -> PlatformSetup:
    part = part or _part(request, key, user_id)
    driver = platform_for(request.app.state, key, user_id, part)
    if driver is not None:
        return driver
    status = next((s for s in platform_statuses(request.app.state) if s.key == key), None)
    if status is not None and status.setup_url:
        raise ApiError(409, "needs_setup", status.why_not, setupUrl=status.setup_url)
    raise ApiError(404, "unavailable", "This platform is not available on this server.")


def _platform(driver: PlatformSetup) -> dict[str, Any]:
    return {"key": driver.key, "label": driver.label, "account": driver.account(),
            "hasModels": driver.has_models, "hasCatalogs": driver.has_catalogs,
            "warehouseNote": driver.warehouse_note, "modelNote": driver.model_note}


def _sign_in(driver: PlatformSetup, back_to: str, reason: str = "") -> ApiError:
    """The person must sign in to the platform; the app sends them to `signInUrl`."""
    return ApiError(428, "sign_in", reason, signInUrl=driver.sign_in_url(back_to),
                    platform={"key": driver.key, "label": driver.label,
                              "signInLabel": driver.sign_in_label.split(" (")[0]})


def _platform_error(driver: PlatformSetup, error: Exception, back_to: str) -> ApiError:
    if isinstance(error, NotLinked):
        return _sign_in(driver, back_to)
    if isinstance(error, CredentialRejected):
        # Also what a Microsoft sign-in made for another platform gets when it hasn't
        # been granted this one yet: signing in again asks for exactly that.
        return _sign_in(driver, back_to,
                        f"{driver.label} didn't accept this connection's sign-in: it has "
                        f"expired, or {driver.label} still needs your permission. Sign in again.")
    if isinstance(error, SetupProblem):
        return ApiError(404, "not_found", str(error))
    return ApiError(502, "platform", f"{driver.label} couldn't be reached: {error}")


def _guard(driver: PlatformSetup, back_to: str, work):
    """Run a platform lookup; platform failures become the errors the app understands."""
    if not driver.linked():
        raise _sign_in(driver, back_to)
    try:
        return work()
    except (NotLinked, AdapterError, SetupProblem) as error:
        raise _platform_error(driver, error, back_to) from error


def _made(request: Request, user_id) -> dict:
    """connection id -> its name and the account it signs in as."""
    state = request.app.state
    with state.db.session() as session:
        accounts = linked_usernames(session, state.secrets, user_id)
        return {c.id: {"name": c.name, "account": accounts.get(c.credential_id, "")}
                for c in connections.list_for_user(session, user_id)}


def item_json(item: SetupItem | None, made: dict | None = None) -> dict[str, Any] | None:
    if item is None:
        return None
    connection = (made or {}).get(item.connection_id) if item.connection_id else None
    return {"id": str(item.id), "kind": "model" if item.kind == MODEL else "warehouse",
            "platform": item.platform,
            "workspaceId": item.workspace_id, "workspaceName": item.workspace_name,
            "resourceId": item.resource_id, "name": item.resource_name or item.resource_id,
            "catalog": item.catalog, "schemas": list(item.schemas or []),
            "status": item.status, "error": item.error if item.status == "failed" else "",
            "connectionName": connection["name"] if connection else None,
            "account": connection["account"] if connection else ""}


def _earlier(request: Request, user_id, driver: PlatformSetup,
             workspace_id: str) -> dict[str, SetupItem]:
    return {i.resource_key: i for i in resources.items_for(request.app.state.db, user_id,
                                                           driver.slot)
            if i.platform == driver.key and i.workspace_id == workspace_id}


def _connect(request: Request, user_id, driver: PlatformSetup, workspace: Resource,
             choice: Choice, failure: str = "") -> None:
    """Save the pick and connect it (or record why it couldn't even be tried)."""
    state = request.app.state
    item_id = resources.record_choices(state.db, user_id, driver.key, workspace, [choice],
                                       driver.slot)[0]
    if failure:
        resources.mark_failed(state.db, user_id, item_id, failure)
    else:
        resources.connect_item(state, user_id, item_id)


def _org(request: Request, user_id) -> uuid.UUID:
    with request.app.state.db.session() as session:
        user = session.get(User, user_id)
        return user.org_id if user else uuid.UUID(int=0)


# --- platforms, sign in, workspaces --------------------------------------------------------------


@router.get("/setup/platforms")
def platforms(request: Request) -> dict[str, Any]:
    person(request)
    return {"platforms": [
        {"key": s.key, "label": s.label, "available": s.available, "how": s.how,
         "whyNot": s.why_not, "setupUrl": s.setup_url}
        for s in platform_statuses(request.app.state)]}


@router.get("/setup/{key}/workspaces")
async def workspaces(request: Request, key: str) -> dict[str, Any]:
    browser = person(request)
    driver = _driver(request, key, browser.user_id)
    found = await run_in_threadpool(_guard, driver, driver.workspaces_page(), driver.workspaces)
    # Databricks workspaces and Snowflake accounts are the person's own: they can add more.
    adds = isinstance(driver, AccountPlatformSetup)
    return {"platform": _platform(driver),
            "workspaces": [{"id": w.id, "name": w.name, "detail": w.detail} for w in found],
            "addUrl": driver.sign_in_page("") if adds else ""}


@router.get("/setup/{key}/sign-in")
def sign_in_options(request: Request, key: str) -> dict[str, Any]:
    browser = person(request)
    driver = _driver(request, key, browser.user_id)
    return {
        "platform": {"key": driver.key, "label": driver.label},
        "methods": [{"key": m.key, "label": m.label, "description": m.description,
                     "recommended": m.recommended, "available": m.available,
                     "whyNot": m.why_not, "redirectUri": m.redirect_uri,
                     "fields": [{"name": f.name, "label": f.label, "placeholder": f.placeholder,
                                 "value": f.value, "secret": f.secret, "required": f.required,
                                 "hint": f.hint} for f in m.fields]}
                    for m in driver.methods()],
        "accounts": driver.accounts(),
    }


@router.post("/setup/{key}/sign-in")
async def save_sign_in(request: Request, key: str) -> dict[str, Any]:
    """The person's sign-in choice for this part: checked (with the platform when it can be)."""
    browser, data = await change(request)
    driver = _driver(request, key, browser.user_id)
    values = data.get("values") if isinstance(data.get("values"), dict) else {}

    def save() -> str:
        try:
            # Back to the step that asked for the sign-in -- only ever one of this part's
            # own setup pages.
            wanted = text(data, "next", limit=500)
            next_page = wanted if driver.owns_page(wanted) else driver.workspaces_page()
            return driver.save_sign_in(text(data, "method"), values, next_page)
        except SetupProblem as error:
            raise ApiError(400, "sign_in_refused", str(error)) from error

    redirect = await run_in_threadpool(save)
    record(request.app.state.db, org_id=_org(request, browser.user_id),
           user_id=browser.user_id, tool="platform_sign_in", outcome="ok", duration_ms=0,
           platform=key, statement=f"{text(data, 'method')} ({driver.part.kind})")
    return {"redirect": redirect}


# --- the warehouse -------------------------------------------------------------------------------


def _warehouses(request: Request, user_id, driver: PlatformSetup, workspace_id: str,
                catalog: str) -> dict[str, Any]:
    def work():
        workspace, seen = driver.locate(workspace_id)
        return (workspace, seen, driver.warehouses(workspace.id),
                driver.catalogs(workspace.id) if driver.has_catalogs else [])

    workspace, seen, warehouses, catalogs = _guard(driver, driver.workspaces_page(), work)
    earlier = _earlier(request, user_id, driver, workspace.id)
    made = _made(request, user_id)
    if driver.has_catalogs:
        catalog = catalog if catalog in catalogs else next(
            (i.catalog for i in earlier.values() if i.catalog in catalogs),
            catalogs[0] if catalogs else "")
    else:
        catalog = ""
    return {"platform": _platform(driver), "workspace": _workspace(workspace, seen, driver),
            "catalogs": catalogs, "catalog": catalog,
            "warehouses": [{"id": w.id, "name": w.name, "detail": w.detail,
                            "item": item_json(earlier.get(Choice(WAREHOUSE, w, catalog).key),
                                              made)}
                           for w in warehouses]}


def _workspace(workspace: Resource, seen: int, driver: PlatformSetup) -> dict[str, Any]:
    # `only`: the person sees just this one, so the app skipped the workspace picker
    # and Back must skip it too. (Never for their own workspaces: they may add another.)
    only = seen == 1 and not isinstance(driver, AccountPlatformSetup)
    return {"id": workspace.id, "name": workspace.name, "only": only}


def _warehouse_driver(request: Request, key: str, user_id) -> PlatformSetup:
    part = _part(request, key, user_id)
    if part.is_model:
        raise ApiError(400, "wrong_part", "Warehouses belong to the connection's warehouse part.")
    return _driver(request, key, user_id, part)


@router.get("/setup/{key}/ws/{workspace_id}/warehouses")
async def list_warehouses(request: Request, key: str, workspace_id: str,
                          catalog: str = "") -> dict[str, Any]:
    browser = person(request)
    driver = _warehouse_driver(request, key, browser.user_id)
    return await run_in_threadpool(_warehouses, request, browser.user_id, driver, workspace_id,
                                   catalog[:200])


@router.post("/setup/{key}/ws/{workspace_id}/warehouses")
async def connect_warehouse(request: Request, key: str, workspace_id: str) -> dict[str, Any]:
    browser, data = await change(request)
    driver = _warehouse_driver(request, key, browser.user_id)
    picked, catalog = text(data, "id"), text(data, "catalog")
    if not picked:
        raise ApiError(400, "nothing", "Choose a warehouse, then press Connect.")
    return await run_in_threadpool(_connect_warehouse, request, browser.user_id, driver,
                                   workspace_id, picked, catalog)


def _connect_warehouse(request: Request, user_id, driver: PlatformSetup, workspace_id: str,
                       picked: str, catalog: str) -> dict[str, Any]:
    def work():
        # Only ids come from the browser: look everything up again as the person.
        workspace = driver.workspace(workspace_id)
        visible = {w.id: w for w in driver.warehouses(workspace.id)}
        if picked not in visible:
            raise SetupProblem("Pick a warehouse from the list -- that one isn't visible to you.")
        if driver.has_catalogs and catalog not in driver.catalogs(workspace.id):
            raise SetupProblem("Pick a catalog from the list.")
        return workspace, visible[picked]

    workspace, warehouse = _guard(driver, driver.workspaces_page(), work)
    scope_catalog = catalog if driver.has_catalogs else ""
    key = Choice(WAREHOUSE, warehouse, scope_catalog).key
    failure = ""
    try:
        real = driver.schemas(workspace.id, warehouse, catalog)
    except CredentialRejected as error:
        raise _platform_error(driver, error, driver.workspaces_page()) from error
    except (NotLinked, AdapterError) as error:
        real, failure = [], f"Couldn't list its schemas: {error}"
    prior = _earlier(request, user_id, driver, workspace.id).get(key)
    # Connecting again keeps a schema limit chosen before; otherwise every schema now.
    chosen = [s for s in (prior.schemas if prior else []) if s in real] or real
    if not chosen and not failure:
        failure = "There are no schemas you can read in this warehouse."
    _connect(request, user_id, driver, workspace,
             Choice(WAREHOUSE, warehouse, scope_catalog, tuple(chosen)), failure)
    return _warehouses(request, user_id, driver, workspace.id, catalog)


def _one_warehouse(driver: PlatformSetup, workspace_id: str, warehouse_id: str):
    workspace = driver.workspace(workspace_id)
    warehouse = next((w for w in driver.warehouses(workspace.id) if w.id == warehouse_id), None)
    if warehouse is None:
        raise SetupProblem("That warehouse isn't visible to you.")
    return workspace, warehouse


@router.get("/setup/{key}/ws/{workspace_id}/warehouses/{warehouse_id}/schemas")
async def list_schemas(request: Request, key: str, workspace_id: str, warehouse_id: str,
                       catalog: str = "") -> dict[str, Any]:
    browser = person(request)
    driver = _warehouse_driver(request, key, browser.user_id)
    catalog = catalog[:200]

    def work():
        workspace, warehouse = _one_warehouse(driver, workspace_id, warehouse_id)
        return workspace, warehouse, driver.schemas(workspace.id, warehouse, catalog)

    workspace, warehouse, schemas = await run_in_threadpool(
        _guard, driver, driver.workspaces_page(), work)
    prior = _earlier(request, browser.user_id, driver, workspace.id).get(
        Choice(WAREHOUSE, warehouse, catalog if driver.has_catalogs else "").key)
    ticked = list(prior.schemas) if prior and prior.schemas else schemas
    return {"warehouse": {"id": warehouse.id, "name": warehouse.name},
            "schemas": schemas, "ticked": [s for s in ticked if s in schemas]}


@router.post("/setup/{key}/ws/{workspace_id}/warehouses/{warehouse_id}/schemas")
async def save_schemas(request: Request, key: str, workspace_id: str,
                       warehouse_id: str) -> dict[str, Any]:
    browser, data = await change(request)
    driver = _warehouse_driver(request, key, browser.user_id)
    chosen = texts(data, "schemas", limit=MAX_SCHEMAS)
    catalog = text(data, "catalog")
    if not chosen:
        raise ApiError(400, "schemas", "Pick at least one schema.")

    def save():
        workspace, warehouse = _guard(driver, driver.workspaces_page(),
                                      lambda: _one_warehouse(driver, workspace_id, warehouse_id))
        # The schemas are checked against the real ones when the item connects.
        _connect(request, browser.user_id, driver, workspace,
                 Choice(WAREHOUSE, warehouse, catalog if driver.has_catalogs else "",
                        tuple(chosen)))
        return _warehouses(request, browser.user_id, driver, workspace.id, catalog)

    return await run_in_threadpool(save)


# --- a saved warehouse's schemas (the connection's page), on every platform ----------------------


def _schema_target(request: Request, user_id, connection_id: str):
    """(id, platform, scope, settings) of the person's own warehouse resource, and its driver."""
    cid = parse_uuid(connection_id)
    with request.app.state.db.session() as session:
        row = session.get(DataConnection, cid) if cid else None
        if row is None or row.user_id != user_id:
            raise ApiError(404, "not_found", "That connection no longer exists.")
        if connections.is_model(row):
            raise ApiError(400, "no_schemas", "A semantic model has no schemas to limit.")
        part = iq_connections.part_of(row)
        found = row.id, row.platform, dict(row.scope or {}), dict(row.settings or {})
    if part is None:
        raise ApiError(409, "no_part", "Set this warehouse up again from Add a new connection.")
    return found, _driver(request, found[1], user_id, part)


def _readable(driver: PlatformSetup, scope: dict, settings: dict) -> list[str]:
    # A platform sign-in asked for here comes back to the connection's page.
    back = f"/connection/{driver.part.connection_id}/setup"
    return _guard(driver, back, lambda: driver.connection_schemas(scope, settings))


@router.get("/connections/{connection_id}/schemas")
async def connection_schemas(request: Request, connection_id: str) -> dict[str, Any]:
    browser = person(request)

    def work():
        (_, _, scope, settings), driver = _schema_target(request, browser.user_id, connection_id)
        real = _readable(driver, scope, settings)
        return {"schemas": real, "ticked": [s for s in scope.get("schemas", []) if s in real]}

    return await run_in_threadpool(work)


@router.put("/connections/{connection_id}/schemas")
async def save_connection_schemas(request: Request, connection_id: str) -> dict[str, Any]:
    browser, data = await change(request)
    picked = set(texts(data, "schemas", limit=MAX_SCHEMAS))
    if not picked:
        raise ApiError(400, "schemas", "Pick at least one schema.")
    return await run_in_threadpool(_save_connection_schemas, request, browser.user_id,
                                   connection_id, picked)


def _save_connection_schemas(request: Request, user_id, connection_id: str,
                             picked: set[str]) -> dict[str, Any]:
    state = request.app.state
    (cid, platform, scope, settings), driver = _schema_target(request, user_id, connection_id)
    # Only schemas the person can read now, listed again as them: never the browser's word.
    real = _readable(driver, scope, settings)
    missing = sorted(picked - set(real))
    if missing:
        raise ApiError(400, "schemas", "You can't read these schemas: " + ", ".join(missing))
    chosen = [s for s in real if s in picked]
    with state.db.session() as session:
        row = session.get(DataConnection, cid)
        if row is None or row.user_id != user_id:
            raise ApiError(404, "not_found", "That connection no longer exists.")
        updated = {**(row.scope or {}), "schemas": chosen}
        if updated.get("default_schema") not in chosen:
            updated.pop("default_schema", None)
        row.scope = updated
        # The setup keeps the same limit, so connecting this warehouse again keeps it.
        for item in session.scalars(select(SetupItem).where(SetupItem.connection_id == cid)):
            item.schemas = list(chosen)
        org_id = row.org_id
    record(state.db, org_id=org_id, user_id=user_id, tool="edit_schemas", outcome="ok",
           duration_ms=0, connection_id=cid, platform=platform, statement=", ".join(chosen))
    return {"ok": True, "schemas": chosen}


# --- the semantic model (Fabric) -----------------------------------------------------------------


def _model_driver(request: Request, key: str, user_id) -> PlatformSetup:
    part = _part(request, key, user_id)
    if not part.is_model:
        raise ApiError(400, "wrong_part", "Semantic models belong to the connection's "
                                          "semantic-model part.")
    driver = _driver(request, key, user_id, part)
    if not driver.has_models:
        raise ApiError(404, "no_models", f"{driver.label} has no semantic models.")
    return driver


def _models(request: Request, user_id, driver: PlatformSetup, workspace_id: str) -> dict[str, Any]:
    def work():
        workspace, seen = driver.locate(workspace_id)
        return workspace, seen, driver.models(workspace.id)

    workspace, seen, models = _guard(driver, driver.workspaces_page(), work)
    earlier = _earlier(request, user_id, driver, workspace.id)
    made = _made(request, user_id)
    return {"platform": _platform(driver), "workspace": _workspace(workspace, seen, driver),
            "models": [{"id": m.id, "name": m.name, "detail": m.detail,
                        "item": item_json(earlier.get(Choice(MODEL, m).key), made)}
                       for m in models]}


@router.get("/setup/{key}/ws/{workspace_id}/models")
async def list_models(request: Request, key: str, workspace_id: str) -> dict[str, Any]:
    browser = person(request)
    driver = _model_driver(request, key, browser.user_id)
    return await run_in_threadpool(_models, request, browser.user_id, driver, workspace_id)


@router.post("/setup/{key}/ws/{workspace_id}/models")
async def connect_model(request: Request, key: str, workspace_id: str) -> dict[str, Any]:
    browser, data = await change(request)
    driver = _model_driver(request, key, browser.user_id)
    picked = text(data, "id")
    if not picked:
        raise ApiError(400, "nothing", "Choose a semantic model, then press Connect.")

    def save():
        def work():
            workspace = driver.workspace(workspace_id)
            model = next((m for m in driver.models(workspace.id) if m.id == picked), None)
            if model is None:
                raise SetupProblem("Pick a semantic model from the list -- that one isn't "
                                   "visible to you.")
            return workspace, model

        workspace, model = _guard(driver, driver.workspaces_page(), work)
        _connect(request, browser.user_id, driver, workspace, Choice(MODEL, model))
        return _models(request, browser.user_id, driver, workspace.id)

    return await run_in_threadpool(save)


# --- a pick that failed ---------------------------------------------------------------------


@router.post("/setup/items/{item_id}/{action}")
async def item_action(request: Request, item_id: str, action: str) -> dict[str, Any]:
    browser, _ = await change(request)
    if action not in ("retry", "remove"):
        raise ApiError(404, "not_found", "Unknown action.")
    state = request.app.state
    parsed = parse_uuid(item_id)
    # Owner check first: another person's item id behaves exactly like a missing one.
    if parsed is None or not resources.owns_item(state.db, browser.user_id, parsed):
        raise ApiError(404, "not_found", "That item no longer exists.")
    if action == "remove":
        if not resources.remove_item(state.db, browser.user_id, parsed):
            raise ApiError(409, "remove_connected",
                           "A connected resource is managed on the connection's page.")
        return {"status": "removed"}
    return {"status": await run_in_threadpool(resources.connect_item, state, browser.user_id,
                                              parsed)}


# --- Claude's Connect page -----------------------------------------------------------------------


def _flow_connection(request: Request, user_id, flow: str) -> IqConnection | None:
    """The connection Claude's sign-in is for, when it asked for a connection's MCP URL."""
    state = request.app.state
    with state.db.session() as session:
        row = session.get(OAuthFlow, flow)
        found = iq_connections.parse_resource(
            state.settings, [p.key for p in state.platforms.plugins()],
            row.resource if row else "")
        if found is None:
            return None
        try:
            connection = iq_connections.owned(session, user_id, found[1])
        except iq_connections.ConnectionNotFound:
            raise ApiError(404, "other_connection", "This connector URL belongs to a connection "
                                                    "that isn't yours (or was deleted). Copy the "
                                                    "URL from your own connection in IQ "
                                                    "Connect.") from None
        session.expunge(connection)
        return connection


@router.get("/connect")
def connect_info(request: Request, flow: str = "") -> dict[str, Any]:
    browser = person(request)
    flow = flow_id(flow)
    info = flow_info(request, flow)
    if info is None:
        raise ApiError(410, "expired", "This connection request has expired. Go back to "
                                       "Claude and press Connect again.")
    bind_flow(request, flow, browser.user_id)
    target = _flow_connection(request, browser.user_id, flow)
    with request.app.state.db.session() as session:
        user = session.get(User, browser.user_id)
        rows = connections.list_for_user(session, browser.user_id)
        if target is not None:
            rows = [r for r in rows if r.iq_connection_id == target.id]
        found = {"app": info["app"], "email": user.email if user else "",
                 "connections": [{"name": c.name, "platform": c.platform} for c in rows],
                 "connection": None}
    if target is not None:
        found["connection"] = {"id": str(target.id), "name": target.name,
                               "complete": target.completed_at is not None}
    return found


@router.post("/connect/{decision}")
async def connect_decide(request: Request, decision: str) -> dict[str, Any]:
    browser, data = await change(request)
    if decision not in ("approve", "deny"):
        raise ApiError(404, "not_found", "Unknown decision.")
    flow = flow_id(text(data, "flow"))
    if not flow:
        raise ApiError(410, "expired", EXPIRED)
    return {"redirect": await run_in_threadpool(_complete, request, browser, flow,
                                                allow=decision == "approve")}


def _complete(request: Request, browser, flow: str, *, allow: bool) -> str:
    state = request.app.state
    if allow:
        target = _flow_connection(request, browser.user_id, flow)
        if target is not None and target.completed_at is None:
            raise ApiError(409, "incomplete", f"Finish setting up “{target.name}” first, then "
                                              "connect again from Claude.")
    try:
        with state.db.session() as session:
            row = session.get(OAuthFlow, flow)
            if row is not None and row.user_id not in (None, browser.user_id):
                log.warning("Claude sign-in refused: flow bound to another user")
                raise ApiError(403, "other_user", "This sign-in from Claude was started by "
                                                  "another account. Go back to Claude and "
                                                  "press Connect again.")
            # Claude's registered return address and its own `state`, both checked at
            # /oauth/authorize.
            if allow:
                return complete_flow(session, flow, browser.user_id, state.settings.issuer)
            return deny_flow(session, flow, state.settings.issuer)
    except FlowNotFound as error:
        raise ApiError(410, "expired", EXPIRED) from error
