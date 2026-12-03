/**
 * Setting up one part of a connection: its warehouse (platform -> sign in -> workspace ->
 * one warehouse) or its optional semantic model (Microsoft Fabric: sign in -> workspace ->
 * one model). Every screen works for the connection and part in its address
 * (/connection/<id>/warehouse/<platform>/..., /connection/<id>/semantic-model/fabric/...)
 * and sends that to the API, so nothing here touches another part or another connection.
 * The connection's own page (/connection/<id>/setup) is the hub every step returns to.
 */
import { ArrowRight, Building2, Check, CircleCheck, Database, Lightbulb, ListFilter, RotateCw, Search, Shapes, Trash2 } from "lucide-react";
import { useState } from "react";
import { Link, Navigate, useParams, useSearchParams } from "react-router-dom";

import {
  AccountCard,
  EmptyState,
  LoadFailure,
  Loading,
  Notice,
  Page,
  Panel,
  PlatformMark,
  SchemaChips,
  SetupSteps,
  SignedInAs,
  StatusBadge,
  type Back,
} from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api, useAction, useApi, type Item, type Models, type PartKind, type PlatformList, type Resource, type Warehouses, type Workspaces } from "@/lib/api";
import { cn } from "@/lib/utils";

const connecting = (resources?: Resource[]) => !!resources?.some((r) => r.item?.status === "connecting");

/** Where this screen sits: the connection, its part and platform, all from the address. */
export function useConn() {
  const { id = "", part: partPath = "warehouse", platform = "" } = useParams();
  const part: PartKind = partPath === "semantic-model" ? "model" : "warehouse";
  const path = part === "model" ? "semantic-model" : "warehouse";
  const base = `/connection/${id}/${path}`;
  const q = { conn: id, part };
  return {
    id,
    part,
    platform: part === "model" ? "fabric" : platform,
    base,
    hub: `/connection/${id}/setup`,
    q,
    /** An API path with this connection part in its query (POST bodies stay plain). */
    at: (apiPath: string) => `${apiPath}?${new URLSearchParams(q)}`,
  };
}

/** A search box for long lists. */
export function Finder({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <div className="relative w-full sm:w-72">
      <Search className="absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input value={value} onChange={(event) => onChange(event.target.value)} placeholder={label} aria-label={label} className="bg-card pl-10" />
    </div>
  );
}

export const matches = (text: string, filter: string) => text.toLowerCase().includes(filter.trim().toLowerCase());

// --- the warehouse's platform -------------------------------------------------------------

const GOOD_TO_KNOW = [
  "Each connection has one data warehouse, on the platform you pick here, and its own sign-in.",
  "A semantic model (Microsoft Fabric) can be added to any connection afterwards, whichever platform its warehouse is on.",
  "Claude only ever reads, and only what this connection's sign-in can see.",
];

/** What each platform gives Claude, under its card on the platform page. */
const PLATFORM_NOTES: Record<string, string> = {
  fabric:
    "Warehouses in your Fabric workspaces, queried with read-only T-SQL, plus Power BI semantic models with their published measures (read-only DAX).",
  databricks:
    "Unity Catalog tables and views in your Databricks workspace (Azure, AWS or GCP), queried with read-only SQL through one of your SQL warehouses.",
  snowflake:
    "Databases and schemas in your Snowflake account, queried with read-only SQL through a warehouse, always in one fixed role.",
};

export function Platforms() {
  const { base, hub } = useConn();
  const found = useApi<PlatformList>("/api/setup/platforms");
  return (
    <Page
      back={{ to: hub, label: "Back to the connection" }}
      icon={<Database />}
      eyebrow="Data warehouse"
      title="Where does the warehouse live?"
      hook="Pick the platform of this connection's data warehouse. You sign in with your own account, so Claude sees exactly what you can."
      step="platform"
      aside={
        <>
          <SetupSteps current="platform" />
          <Panel title="Good to know" icon={<Lightbulb />}>
            <ul className="flex flex-col gap-3 text-sm text-muted-foreground">
              {GOOD_TO_KNOW.map((line) => (
                <li key={line} className="flex gap-2.5">
                  <Check className="mt-0.5 size-4 shrink-0 text-mint-ink" />
                  {line}
                </li>
              ))}
            </ul>
          </Panel>
        </>
      }
    >
      {found.error && <LoadFailure error={found.error} />}
      {found.loading && <Loading cards={3} />}
      {/* One platform per row, full width: no empty half-row with an odd number of platforms. */}
      <div className="grid gap-4">
        {found.data?.platforms.map((platform) => {
          const next = `${base}/${platform.key}`;
          const to = platform.setupUrl ? `${platform.setupUrl}?${new URLSearchParams({ next })}` : platform.available ? next : "";
          const body = (
            <>
              <PlatformMark platform={platform.key} className="size-14 shrink-0 rounded-2xl p-3" />
              <div className="flex min-w-0 flex-1 flex-col gap-3">
                <div>
                  <div className="text-lg font-extrabold">{platform.label}</div>
                  <p className="mt-1 text-sm text-ink/80">{PLATFORM_NOTES[platform.key] ?? ""}</p>
                  <p className="mt-1 text-xs text-muted-foreground">Sign in with: {platform.setupUrl ? platform.whyNot : platform.how}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Badge variant="default">
                    <Database /> Data warehouses
                  </Badge>
                  {platform.key === "fabric" && (
                    <Badge variant="default">
                      <Shapes /> Semantic models
                    </Badge>
                  )}
                </div>
              </div>
              {to ? (
                <span className="grid size-10 shrink-0 place-items-center self-center rounded-full bg-lavender text-ink transition group-hover:bg-primary group-hover:text-primary-foreground">
                  <ArrowRight className="size-4" />
                </span>
              ) : (
                <Badge variant="outline" className="self-center">
                  {platform.whyNot}
                </Badge>
              )}
            </>
          );
          const tile = "group flex w-full min-w-0 items-start gap-5 rounded-2xl border bg-card p-6 shadow-soft transition";
          return to ? (
            <Link key={platform.key} to={to} className={cn(tile, "hover:-translate-y-0.5 hover:border-ink/25 hover:shadow-lift")}>
              {body}
            </Link>
          ) : (
            <div key={platform.key} aria-disabled className={cn(tile, "opacity-60")}>
              {body}
            </div>
          );
        })}
      </div>
    </Page>
  );
}

// --- workspace ----------------------------------------------------------------------------

export function WorkspacePicker() {
  const { part, platform, base, hub, q } = useConn();
  const found = useApi<Workspaces>(`/api/setup/${platform}/workspaces`, q);
  const [filter, setFilter] = useState("");
  const page = (id: string) => `${base}/${platform}/ws/${encodeURIComponent(id)}`;
  const data = found.data;
  const model = part === "model";

  if (data?.workspaces.length === 1 && !data.addUrl) return <Navigate replace to={page(data.workspaces[0].id)} />;
  const shown = data?.workspaces.filter((w) => matches(`${w.name} ${w.detail}`, filter)) ?? [];
  return (
    <Page
      back={model ? { to: hub, label: "Back to the connection" } : { to: base, label: "Back to platforms" }}
      icon={<Building2 />}
      eyebrow={model ? "Semantic model · Microsoft Fabric" : `Data warehouse · ${data?.platform.label ?? ""}`}
      title={platform === "snowflake" ? "Choose an account" : "Choose a workspace"}
      hook={model ? "Which workspace holds the semantic model?" : "Pick the workspace that holds the data warehouse."}
      step={model ? "models" : "workspace"}
      aside={
        <>
          <SetupSteps current={model ? "models" : "workspace"} />
          {data && <AccountCard platform={data.platform.key} platformLabel={data.platform.label} account={data.platform.account} />}
        </>
      }
    >
      {found.error && <LoadFailure error={found.error} />}
      {found.loading && <Loading cards={4} />}
      {data && data.workspaces.length === 0 && (
        <EmptyState icon={<Building2 />} title="No workspaces here">
          This sign-in can't see any workspaces on {data.platform.label}. Ask your administrator for access, or sign in with another account.
        </EmptyState>
      )}
      {data && data.workspaces.length > 6 && (
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <Finder value={filter} onChange={setFilter} label="Find a workspace" />
          <span className="text-sm text-muted-foreground">
            {shown.length} of {data.workspaces.length} workspaces
          </span>
        </div>
      )}
      <div className="grid gap-4 @xl:grid-cols-2">
        {shown.map((workspace) => (
          <Link
            key={workspace.id}
            to={page(workspace.id)}
            className="group flex h-full min-w-0 items-center gap-4 rounded-2xl border bg-card p-5 shadow-soft transition hover:-translate-y-0.5 hover:border-ink/25 hover:shadow-lift"
          >
            <PlatformMark platform={platform} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-extrabold">{workspace.name}</div>
              <div className="truncate text-sm text-muted-foreground">{workspace.detail || "Workspace"}</div>
            </div>
            <span className="grid size-9 shrink-0 place-items-center rounded-full bg-lavender text-ink transition group-hover:bg-primary group-hover:text-primary-foreground">
              <ArrowRight className="size-4" />
            </span>
          </Link>
        ))}
        {data?.addUrl && (
          <Link
            to={data.addUrl}
            className="group flex h-full min-w-0 items-center gap-4 rounded-2xl border border-dashed bg-card/60 p-5 transition hover:border-ink/25 hover:bg-card"
          >
            <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-lavender text-ink">
              <Building2 className="size-5" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate font-extrabold">Use another {platform === "snowflake" ? "account" : "workspace"}</div>
              <div className="truncate text-sm text-muted-foreground">Sign in to another one of yours</div>
            </div>
          </Link>
        )}
      </div>
      {data && filter && shown.length === 0 && <p className="text-sm text-muted-foreground">No workspace matches “{filter}”.</p>}
    </Page>
  );
}

// --- one warehouse, or one model ------------------------------------------------------------

/** Pick one resource and connect it. The part holds one: connecting another replaces it. */
function ResourcePicker({
  kind,
  resources,
  onConnect,
  onItem,
  extra,
  busy,
  done,
}: {
  kind: PartKind;
  resources: Resource[];
  onConnect: (id: string) => Promise<void>;
  onItem: (item: Item, action: "retry" | "remove") => Promise<void>;
  extra?: (resource: Resource) => React.ReactNode;
  busy: boolean;
  done: Back;
}) {
  const [picked, setPicked] = useState("");
  const [filter, setFilter] = useState("");
  const shown = resources.filter((r) => matches(`${r.name} ${r.detail}`, filter));
  const connected = resources.find((r) => r.item?.status === "connected");
  const Icon = kind === "model" ? Shapes : Database;
  const noun = kind === "model" ? "semantic model" : "warehouse";

  if (resources.length === 0) {
    return (
      <EmptyState icon={<Icon />} title={`No ${noun}s here`}>
        This sign-in can't use any {noun} in this workspace yet.
      </EmptyState>
    );
  }
  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        {resources.length > 6 ? (
          <Finder value={filter} onChange={setFilter} label={`Find a ${noun}`} />
        ) : (
          <span className="text-sm text-muted-foreground">
            {resources.length} {noun}
            {resources.length === 1 ? "" : "s"} you can use · pick one
          </span>
        )}
      </div>
      <div className="grid gap-4 @xl:grid-cols-2" role="radiogroup" aria-label={`Choose a ${noun}`}>
        {shown.map((resource) => {
          const item = resource.item;
          const selectable = item?.status !== "connected" && item?.status !== "connecting";
          const ticked = picked === resource.id;
          return (
            <div
              key={resource.id}
              role="radio"
              aria-checked={ticked}
              tabIndex={selectable ? 0 : -1}
              onClick={selectable ? () => setPicked(resource.id) : undefined}
              onKeyDown={(event) => selectable && (event.key === " " || event.key === "Enter") && setPicked(resource.id)}
              className={cn(
                "flex h-full min-w-0 flex-col gap-4 rounded-2xl border bg-card p-5 shadow-soft transition outline-none focus-visible:ring-4 focus-visible:ring-primary/20",
                selectable && "cursor-pointer hover:border-ink/25 hover:shadow-lift",
                ticked && "border-primary/60 ring-4 ring-primary/15",
                item?.status === "connected" && "border-mint-ink/30",
                item?.status === "failed" && "border-blush-ink/30",
              )}
            >
              <div className="flex items-start gap-3.5">
                <span className={cn("grid size-11 shrink-0 place-items-center rounded-xl", item?.status === "connected" ? "bg-mint text-mint-ink" : ticked ? "bg-primary text-primary-foreground" : "bg-lavender text-ink")}>
                  {ticked ? <Check className="size-5" /> : <Icon className="size-5" />}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="truncate text-base font-extrabold">{resource.name}</div>
                  <div className="truncate text-sm text-muted-foreground">{resource.detail}</div>
                </div>
                {item && <StatusBadge status={item.status} />}
              </div>
              {item?.status === "connected" && (
                <div className="flex flex-col gap-2.5 rounded-xl bg-muted/70 px-3.5 py-3">
                  <SignedInAs account={item.account} />
                  {item.schemas.length > 0 && <SchemaChips schemas={item.schemas} max={6} />}
                </div>
              )}
              {item?.error && <p className="rounded-xl bg-blush px-3.5 py-2.5 text-sm text-blush-ink">{item.error}</p>}
              {item && (item.status === "failed" || item.status === "connected") && (
                <div className="mt-auto flex flex-wrap items-center gap-2 border-t pt-4" onClick={(event) => event.stopPropagation()}>
                  <Button size="sm" variant="secondary" disabled={busy} onClick={() => onItem(item, "retry")}>
                    <RotateCw /> {item.status === "failed" ? "Retry" : "Check again"}
                  </Button>
                  {item.status === "failed" && (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => onItem(item, "remove")}>
                      <Trash2 /> Remove
                    </Button>
                  )}
                  {item.status === "connected" && extra?.(resource)}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {filter && shown.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Nothing matches “{filter}”.</p>}
      <div className="sticky bottom-4 z-10 mt-8 flex flex-wrap items-center gap-3 rounded-2xl border bg-card/95 p-3 pl-5 shadow-float backdrop-blur">
        <span className="mr-auto flex items-center gap-2 text-sm text-muted-foreground">
          {picked ? (
            <>
              <strong className="text-ink">{resources.find((r) => r.id === picked)?.name}</strong> selected
              {connected && " · replaces the one connected now"}
            </>
          ) : connected ? (
            <>
              <CircleCheck className="size-4 text-mint-ink" /> <strong className="text-ink">{connected.name}</strong> is connected
            </>
          ) : (
            <>Pick one {noun}</>
          )}
        </span>
        <Button
          disabled={busy || !picked}
          onClick={async () => {
            await onConnect(picked);
            setPicked("");
          }}
        >
          {busy ? "Connecting…" : `Connect ${noun}`}
        </Button>
        <Button asChild variant={connected ? "default" : "outline"}>
          <Link to={done.to}>
            {done.label} <ArrowRight />
          </Link>
        </Button>
      </div>
    </>
  );
}

function useItemAction(reload: () => void) {
  const action = useAction();
  const onItem = async (item: Item, verb: "retry" | "remove") => {
    await action.run(() => api.post(`/api/setup/items/${item.id}/${verb}`));
    reload();
  };
  return { action, onItem };
}

/** The warehouses (warehouse part) or semantic models (model part) of one workspace. */
export function ResourceStep() {
  const { part } = useConn();
  return part === "model" ? <ModelsStep /> : <WarehousesStep />;
}

function WarehousesStep() {
  const { platform, base, hub, q, at } = useConn();
  const { workspace = "" } = useParams();
  const [search, setSearch] = useSearchParams();
  const path = `/api/setup/${platform}/ws/${encodeURIComponent(workspace)}/warehouses`;
  const found = useApi<Warehouses>(path, { ...q, catalog: search.get("catalog") ?? "" }, (d) => connecting(d?.warehouses));
  const { action, onItem } = useItemAction(found.reload);
  const [schemasOf, setSchemasOf] = useState<Resource | null>(null);
  const data = found.data;
  const catalogLabel = platform === "snowflake" ? "Database" : "Catalog";

  const connect = async (id: string) => {
    const done = await action.run(() => api.post<Warehouses>(at(path), { id, catalog: data?.catalog ?? "" }));
    if (done) found.setData(done);
  };
  // With one workspace the picker was skipped, so Back skips it too.
  const back = data && !data.workspace.only ? { to: `${base}/${platform}`, label: "Back to workspaces" } : { to: base, label: "Back to platforms" };

  return (
    <Page
      back={back}
      icon={<Database />}
      eyebrow={data ? `Data warehouse · ${data.platform.label} · ${data.workspace.name}` : "Data warehouse"}
      title="Choose the data warehouse"
      hook="One warehouse per connection. It is checked with this connection's sign-in before it turns green."
      step="warehouses"
      actions={
        data?.platform.hasCatalogs && data.catalogs.length > 0 ? (
          <label className="flex items-center gap-3 rounded-2xl border bg-card py-1.5 pr-1.5 pl-4 text-sm font-extrabold shadow-soft">
            {catalogLabel}
            <select value={data.catalog} onChange={(event) => setSearch(new URLSearchParams({ catalog: event.target.value }))} className="h-9 rounded-xl border bg-background px-3">
              {data.catalogs.map((catalog) => (
                <option key={catalog}>{catalog}</option>
              ))}
            </select>
          </label>
        ) : undefined
      }
      aside={
        <>
          <SetupSteps current="warehouses" />
          {data && <AccountCard platform={data.platform.key} platformLabel={data.platform.label} account={data.platform.account} />}
          {data?.platform.warehouseNote && (
            <Panel title="About this list" icon={<Lightbulb />}>
              <p className="text-sm text-muted-foreground">{data.platform.warehouseNote}</p>
            </Panel>
          )}
        </>
      }
    >
      {found.error && <LoadFailure error={found.error} />}
      {found.loading && <Loading cards={2} />}
      <Notice error={action.error} />
      {data && (
        <>
          <ResourcePicker
            kind="warehouse"
            resources={data.warehouses}
            busy={action.busy}
            onConnect={connect}
            onItem={onItem}
            extra={(resource) => (
              <Button size="sm" variant="ghost" onClick={() => setSchemasOf(resource)}>
                <ListFilter /> Limit schemas
              </Button>
            )}
            done={{ to: hub, label: "Continue" }}
          />
          {schemasOf && (
            <SchemaDialog
              name={schemasOf.name}
              load={`${path}/${encodeURIComponent(schemasOf.id)}/schemas`}
              params={{ ...q, catalog: data.catalog }}
              onClose={() => setSchemasOf(null)}
              onSave={async (schemas) => {
                const done = await api.post<Warehouses>(at(`${path}/${encodeURIComponent(schemasOf.id)}/schemas`), { schemas, catalog: data.catalog });
                found.setData(done);
                const item = done.warehouses.find((w) => w.id === schemasOf.id)?.item;
                return item?.status === "failed" ? item.error || "That warehouse couldn't be checked." : null;
              }}
            />
          )}
        </>
      )}
    </Page>
  );
}

function ModelsStep() {
  const { platform, base, hub, q, at } = useConn();
  const { workspace = "" } = useParams();
  const path = `/api/setup/${platform}/ws/${encodeURIComponent(workspace)}/models`;
  const found = useApi<Models>(path, q, (d) => connecting(d?.models));
  const { action, onItem } = useItemAction(found.reload);
  const data = found.data;

  return (
    <Page
      back={data && !data.workspace.only ? { to: `${base}/${platform}`, label: "Back to workspaces" } : { to: hub, label: "Back to the connection" }}
      icon={<Shapes />}
      eyebrow={data ? `Semantic model · ${data.workspace.name}` : "Semantic model"}
      title="Choose the semantic model"
      hook="Optional, from Microsoft Fabric. It is checked with a read-only query before it turns green, and keeps its own sign-in."
      step="models"
      aside={
        <>
          <SetupSteps current="models" />
          {data && <AccountCard platform={data.platform.key} platformLabel={data.platform.label} account={data.platform.account} />}
          {data?.platform.modelNote && (
            <Panel title="About this list" icon={<Lightbulb />}>
              <p className="text-sm text-muted-foreground">{data.platform.modelNote}</p>
            </Panel>
          )}
        </>
      }
    >
      {found.error && <LoadFailure error={found.error} />}
      {found.loading && <Loading cards={2} />}
      <Notice error={action.error} />
      {data && (
        <ResourcePicker
          kind="model"
          resources={data.models}
          busy={action.busy}
          onItem={onItem}
          onConnect={async (id) => {
            const done = await action.run(() => api.post<Models>(at(path), { id }));
            if (done) found.setData(done);
          }}
          done={{ to: hub, label: "Continue" }}
        />
      )}
    </Page>
  );
}

const SAVED = "\u0000saved";

/**
 * Pick the schemas Claude may read in one warehouse (any platform). `load` answers
 * {schemas, ticked}; `onSave` saves and returns a problem to show, or null when done.
 */
export function SchemaDialog({
  name,
  load,
  params,
  onSave,
  onClose,
}: {
  name: string;
  load: string;
  params?: Record<string, string>;
  onSave: (schemas: string[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const found = useApi<{ schemas: string[]; ticked: string[] }>(load, params);
  const [ticked, setTicked] = useState<string[] | null>(null);
  const [filter, setFilter] = useState("");
  const [problem, setProblem] = useState("");
  const action = useAction();
  const all = found.data?.schemas ?? [];
  const chosen = ticked ?? found.data?.ticked ?? [];
  const shown = all.filter((schema) => matches(schema, filter));
  const save = async () => {
    setProblem("");
    // `run` answers null when the request itself failed (its error is shown), so
    // success needs its own value.
    const result = await action.run(async () => (await onSave(chosen)) ?? SAVED);
    if (result === SAVED) onClose();
    else if (result) setProblem(result);
  };
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-xl">
        <div className="pr-6">
          <DialogTitle>Limit schemas · {name}</DialogTitle>
          <DialogDescription className="mt-1">Claude can read only the schemas ticked here, from its next question.</DialogDescription>
        </div>
        {found.error ? <LoadFailure error={found.error} /> : <Notice error={action.error} />}
        <Notice>{problem}</Notice>
        {found.loading && !found.error && <p className="py-6 text-center text-sm text-muted-foreground">Listing schemas as you…</p>}
        {found.data && (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              {all.length > 8 ? (
                <Finder value={filter} onChange={setFilter} label="Find a schema" />
              ) : (
                <span className="text-sm text-muted-foreground">
                  {all.length} schema{all.length === 1 ? "" : "s"} you can read
                </span>
              )}
              <div className="flex gap-1">
                <Button size="sm" variant="ghost" onClick={() => setTicked(all)}>
                  Select all
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setTicked([])}>
                  Clear
                </Button>
              </div>
            </div>
            <div className="grid max-h-[45vh] gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
              {shown.map((schema) => (
                <label key={schema} className={cn("flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 transition hover:bg-muted", chosen.includes(schema) && "border-primary/50 bg-lavender/60")}>
                  <Checkbox checked={chosen.includes(schema)} onCheckedChange={(on) => setTicked(on === true ? [...chosen, schema] : chosen.filter((s) => s !== schema))} />
                  <span className="truncate font-extrabold">{schema}</span>
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
              <span className="text-sm text-muted-foreground">
                {chosen.length} of {all.length} selected
              </span>
              <div className="flex gap-2">
                <Button variant="ghost" onClick={onClose}>
                  Cancel
                </Button>
                <Button disabled={action.busy || chosen.length === 0} onClick={save}>
                  {action.busy ? "Checking…" : "Save and check"}
                </Button>
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
