/**
 * /app, My connections: every connection with its own ID, warehouse, semantic model,
 * statuses, instructions and MCP URL; Edit, Reconnect and Delete each act on that one
 * connection only. EditConnection (one resource's name, notes, schemas, test) is used on the
 * connection's own page.
 */
import { Activity, CalendarDays, CircleAlert, CirclePlus, Layers, ListFilter, Pencil, Plug, RotateCw, ScrollText, Shapes, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";

import {
  CopyUrl,
  EmptyState,
  formatDate,
  LoadFailure,
  Loading,
  Notice,
  Page,
  PartStatusBadge,
  PLATFORM_LABELS,
  PlatformMark,
  SchemaChips,
  SignedInAs,
  StatTile,
  useToast,
} from "@/components/layout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, useAction, useApi, type Connection, type ConnectionPart, type IqConnection } from "@/lib/api";
import { cn } from "@/lib/utils";
import { Finder, matches, SchemaDialog } from "@/pages/Setup";

export function MyConnections() {
  const found = useApi<{ connections: IqConnection[] }>("/api/iq-connections", {}, (d) =>
    !!d?.connections.some((c) => Object.values(c.parts).some((p) => p.status === "connecting")),
  );
  const toast = useToast();
  const action = useAction();
  const [filter, setFilter] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const all = found.data?.connections ?? [];
  const shown = all.filter((c) =>
    matches(`${c.name} ${c.id} ${c.parts.warehouse.platformLabel} ${c.parts.warehouse.workspace} ${c.parts.warehouse.item?.name ?? ""}`, filter),
  );
  const attention = all.filter((c) => Object.values(c.parts).some((p) => ["expired", "needs_sign_in", "failed"].includes(p.status))).length;
  const remove = async (connection: IqConnection) => {
    if (await action.run(() => api.delete(`/api/iq-connections/${connection.id}`))) {
      setDeleting(null);
      toast(`Deleted “${connection.name}”. Claude can no longer use its URL.`);
      found.reload();
    }
  };

  // The home page: always shown after signing in, also when nothing is connected yet.
  return (
    <Page icon={<Layers />} title="My connections" hook="Each connection has its own warehouse, optional semantic model, instructions and MCP URL. Changing one never affects another.">
      {found.error && <LoadFailure error={found.error} />}
      {found.loading && <Loading cards={3} />}
      <Notice error={action.error} />
      {found.data && all.length === 0 && (
        <EmptyState icon={<Layers />} title="No connections yet">
          <p>Connect a data warehouse and, if you like, a semantic model. Claude can then answer questions from them.</p>
          <Button asChild size="lg" className="mt-5">
            <Link to="/connection/new">
              <CirclePlus /> Add a new connection
            </Link>
          </Button>
        </EmptyState>
      )}
      {all.length > 0 && (
        <div className="flex flex-col gap-6">
          <div className="grid grid-cols-2 gap-4 @3xl:grid-cols-4">
            <StatTile icon={<Layers />} label="Connections" value={all.length} />
            <StatTile icon={<Plug />} label="Ready for Claude" value={all.filter((c) => c.complete).length} tone="mint" />
            <StatTile icon={<Shapes />} label="With a semantic model" value={all.filter((c) => c.parts.model.status !== "not_configured").length} />
            <StatTile icon={<CircleAlert />} label="Need attention" value={attention} tone={attention ? "amber" : "mint"} />
          </div>
          {all.length > 4 && <Finder value={filter} onChange={setFilter} label="Find a connection" />}
          {shown.length === 0 ? (
            <EmptyState icon={<ListFilter />} title="Nothing matches">
              No connection matches “{filter}”.
            </EmptyState>
          ) : (
            <div className="grid gap-5 @4xl:grid-cols-2 @[110rem]:grid-cols-3">
              {shown.map((connection) => (
                <ConnectionCard
                  key={connection.id}
                  connection={connection}
                  confirming={deleting === connection.id}
                  busy={action.busy}
                  onDelete={() => setDeleting(connection.id)}
                  onCancel={() => setDeleting(null)}
                  onConfirm={() => remove(connection)}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </Page>
  );
}

function PartLine({ label, part }: { label: string; part: ConnectionPart }) {
  const what = part.resource?.models.join(", ") || part.resource?.catalog || part.item?.name || "";
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="flex min-w-0 items-center gap-2">
        {part.platform ? <PlatformMark platform={part.platform} className="size-6 shrink-0 bg-transparent p-0" /> : <span className="size-6 shrink-0" />}
        <span className="min-w-0">
          <span className="block text-xs font-semibold text-muted-foreground">{label}</span>
          <span className="block truncate font-semibold">
            {part.status === "not_configured" ? "Not set up" : [part.platformLabel, part.workspace, what].filter(Boolean).join(" · ")}
          </span>
        </span>
      </span>
      <PartStatusBadge status={part.status} />
    </div>
  );
}

function ConnectionCard({
  connection,
  confirming,
  busy,
  onDelete,
  onCancel,
  onConfirm,
}: {
  connection: IqConnection;
  confirming: boolean;
  busy: boolean;
  onDelete: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const warehouse = connection.parts.warehouse;
  const page = `/connection/${connection.id}/setup`;
  const reconnect = warehouse.platform ? `${warehouse.path}/${warehouse.platform}/auth` : `/connection/${connection.id}/warehouse`;
  return (
    <article className="flex h-full min-w-0 flex-col rounded-2xl border bg-card shadow-soft transition hover:shadow-lift">
      <div className="flex items-start gap-3.5 p-5 pb-4">
        <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-lavender text-ink">
          <Plug className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-base font-bold" title={connection.name}>
            {connection.name}
          </h3>
          <p className="truncate font-mono text-xs text-muted-foreground" title={connection.id}>
            {connection.id}
          </p>
        </div>
        <Badge variant={connection.complete ? "success" : "outline"}>{connection.complete ? "Ready for Claude" : "Setup not finished"}</Badge>
      </div>
      <div className="mx-5 flex flex-col gap-3 rounded-xl bg-muted/70 px-4 py-3">
        <PartLine label="Data warehouse" part={warehouse} />
        <PartLine label="Semantic model" part={connection.parts.model} />
        <div className="flex items-center justify-between gap-3 border-t pt-3 text-xs">
          <span className="flex items-center gap-1.5 font-semibold text-muted-foreground">
            <ScrollText className="size-3.5" /> Instructions
          </span>
          <span className="font-semibold">{connection.instructions.useDefaults ? "IQ Connect defaults" : "Customised"}</span>
        </div>
      </div>
      <div className="mx-5 mt-3">
        {connection.mcpUrl ? <CopyUrl url={connection.mcpUrl} label="MCP URL" /> : <p className="text-sm text-muted-foreground/70 italic">The MCP URL appears once the setup is finished.</p>}
      </div>
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t px-5 py-3.5">
        <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          <CalendarDays className="size-3.5" /> Added {formatDate(connection.createdAt)}
        </span>
        {confirming ? (
          <>
            <span className="text-sm font-semibold text-destructive">Delete for good?</span>
            <Button size="sm" variant="destructive" disabled={busy} onClick={onConfirm}>
              Yes, delete
            </Button>
            <Button size="sm" variant="ghost" onClick={onCancel}>
              Keep it
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" className="text-destructive hover:bg-blush hover:text-destructive" onClick={onDelete}>
              <Trash2 /> Delete
            </Button>
            {warehouse.status !== "not_configured" && (
              <Button asChild size="sm" variant="outline">
                <Link to={reconnect}>
                  <RotateCw /> Reconnect
                </Link>
              </Button>
            )}
            <Button asChild size="sm">
              <Link to={page}>
                <Pencil /> {connection.complete ? "Edit" : "Continue setup"}
              </Link>
            </Button>
          </>
        )}
      </div>
    </article>
  );
}

function ConnectionStatus({ connection }: { connection: Connection }) {
  const label = connection.status === "active" ? "Connected" : connection.status === "expired" ? "Expired" : "Needs sign-in";
  return <Badge variant={connection.status === "active" ? "success" : "warning"}>{label}</Badge>;
}

function accountOf(connection: Connection) {
  return connection.account;
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl bg-muted/70 px-3.5 py-2.5">
      <dt className="text-xs font-semibold text-muted-foreground">{label}</dt>
      <dd className="line-clamp-2 min-w-0 text-sm font-semibold break-words">{children}</dd>
    </div>
  );
}

export function EditConnection({
  connection,
  onClose,
  onChanged,
  onDeleted,
}: {
  connection: Connection;
  onClose: () => void;
  onChanged: (text: string) => void;
  onDeleted: (text: string) => void;
}) {
  const [name, setName] = useState(connection.name);
  const [notes, setNotes] = useState(connection.notes);
  const [limiting, setLimiting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; warn: boolean; lines: string[]; relink: boolean } | null>(null);
  const action = useAction();
  const model = connection.kind === "model";
  const dirty = name !== connection.name || notes !== connection.notes;
  const base = `/api/connections/${connection.id}`;
  const scopeLabel = connection.platform === "snowflake" ? "Database" : connection.platform === "databricks" ? "Catalog" : "Warehouse";

  const save = async () => {
    if (await action.run(() => api.patch(base, { name, notes }))) {
      onChanged(`Saved “${name.trim()}”. Claude uses it from its next question.`);
      onClose();
    }
  };
  const test = async () => {
    setResult(null);
    const done = await action.run(() => api.post<typeof result>(`${base}/test`));
    if (done) setResult(done);
  };
  const remove = async () => {
    if (await action.run(() => api.delete(base))) onDeleted(`Deleted “${connection.name}”. Claude can no longer read it.`);
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-3xl gap-0 p-0">
        <div className="flex items-start gap-4 border-b p-6 pr-14">
          <PlatformMark platform={connection.platform} className="size-14 rounded-2xl p-3" />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-xl">{connection.name}</DialogTitle>
            <DialogDescription asChild>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                <ConnectionStatus connection={connection} />
                <SignedInAs account={accountOf(connection)} />
              </div>
            </DialogDescription>
          </div>
        </div>

        <div className="grid gap-6 p-6 md:grid-cols-[1fr_1.15fr]">
          <section className="flex min-w-0 flex-col gap-3">
            <h3 className="text-sm font-bold">Details</h3>
            <dl className="grid grid-cols-2 gap-2.5">
              <Fact label="Platform">{PLATFORM_LABELS[connection.platform] ?? connection.platform}</Fact>
              <Fact label="Type">{model ? "Semantic model" : "Data warehouse"}</Fact>
              <Fact label="Workspace">{connection.workspace || "—"}</Fact>
              {model ? <Fact label="Model">{connection.models.join(", ") || "—"}</Fact> : <Fact label={scopeLabel}>{connection.catalog || "—"}</Fact>}
              <Fact label="Signed in as">{accountOf(connection) || "Not linked"}</Fact>
              <Fact label="Added">{formatDate(connection.createdAt)}</Fact>
            </dl>
            {!model && (
              <div className="flex flex-col gap-3 rounded-xl border p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold">Schemas Claude can read</div>
                    <div className="text-xs text-muted-foreground">{connection.schemas.length} selected</div>
                  </div>
                  <Button size="sm" variant="secondary" onClick={() => setLimiting(true)}>
                    <ListFilter /> Limit schemas
                  </Button>
                </div>
                {connection.schemas.length > 0 && <SchemaChips schemas={connection.schemas} max={12} />}
              </div>
            )}
          </section>

          <section className="flex min-w-0 flex-col gap-4">
            <h3 className="text-sm font-bold">Edit</h3>
            <div className="grid gap-2">
              <Label htmlFor="conn-name">Name Claude uses</Label>
              <Input id="conn-name" value={name} maxLength={100} onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="conn-notes">Notes for Claude</Label>
              <Textarea
                id="conn-notes"
                value={notes}
                maxLength={2000}
                onChange={(event) => setNotes(event.target.value)}
                placeholder="What this connection holds, currency, fiscal year, known gaps…"
                className="min-h-36"
              />
              <span className="text-right text-xs text-muted-foreground">{notes.length.toLocaleString()} / 2,000</span>
            </div>
          </section>
        </div>

        {(action.error || result) && (
          <div className="px-6 pb-4">
            <Notice error={action.error} />
            {result && (
              <div className={cn("rounded-xl px-4 py-3 text-sm", result.ok ? "bg-mint text-mint-ink" : result.warn ? "bg-amber text-amber-ink" : "bg-blush text-blush-ink")}>
                {result.lines.map((line) => (
                  <p key={line}>{line}</p>
                ))}
                {result.relink && <p className="font-semibold">Use Reconnect on this connection to sign in again.</p>}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 rounded-b-2xl border-t bg-muted/40 px-6 py-4">
          {confirmDelete ? (
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-destructive">Delete for good?</span>
              <Button size="sm" variant="destructive" disabled={action.busy} onClick={remove}>
                Yes, delete
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                Keep it
              </Button>
            </span>
          ) : (
            <Button variant="ghost" className="text-destructive hover:bg-blush hover:text-destructive" disabled={action.busy} onClick={() => setConfirmDelete(true)}>
              <Trash2 /> Delete
            </Button>
          )}
          <div className="ml-auto flex flex-wrap gap-2">
            <Button variant="outline" disabled={action.busy} onClick={test}>
              <Activity /> Test
            </Button>
            <Button disabled={action.busy || !dirty || !name.trim()} onClick={save}>
              Save changes
            </Button>
          </div>
        </div>

        {limiting && (
          <SchemaDialog
            name={connection.name}
            load={`${base}/schemas`}
            onClose={() => setLimiting(false)}
            onSave={async (schemas) => {
              await api.put(`${base}/schemas`, { schemas });
              onChanged(`Schemas of “${connection.name}” updated and checked. Claude uses them from its next question.`);
              return null;
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
