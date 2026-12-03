/**
 * One connection (what "Add a new connection" creates), at /connection/<id>/...:
 *
 *   /connection/new           the setup as a flow chart; "Start setup" creates the connection
 *                             (its own id), then opens its page
 *   /connection/<id>/setup    its page: warehouse and semantic model, each with its own
 *                             status, sign-in and Reconnect; instructions; finish; delete
 *   /connection/<id>/instructions   system prompt, tool instructions, guardrails
 *   /connection/<id>/done     its MCP URL, Copy, and Connect to Claude
 *
 * Claude has no supported way to pre-fill a custom connector, so "Connect to Claude" copies
 * the URL and opens Claude's connector settings; Claude's own sign-in then lands on our
 * Connect page, where the person only presses Allow -- no platform sign-in again.
 */
import { Activity, ArrowRight, Check, CircleAlert, Copy, Database, ExternalLink, Pencil, Plug, RotateCw, ScrollText, Shapes, ShieldCheck, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";

import {
  CopyUrl,
  formatDate,
  LoadFailure,
  Loading,
  Notice,
  Page,
  Panel,
  PartStatusBadge,
  PlatformMark,
  SchemaChips,
  SetupFlow,
  SetupSteps,
  SignedInAs,
  useToast,
} from "@/components/layout";
import { ConfirmDelete } from "@/components/confirm-delete";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { api, useAction, useApi, type ConnectionPart, type IqConnectionDetail, type PartKind } from "@/lib/api";
import { cn } from "@/lib/utils";
import { EditConnection } from "@/pages/Connections";

const connectingNow = (data: IqConnectionDetail | null) => !!data && Object.values(data.parts).some((p) => p.status === "connecting");

/** Copy the MCP URL, then open Claude's connector settings (where it is pasted). */
export async function connectToClaude(url: string, connectorsUrl: string) {
  try {
    await navigator.clipboard.writeText(url);
  } catch {
    // The URL is shown with its own Copy button too.
  }
  window.open(connectorsUrl, "_blank", "noopener,noreferrer");
}

// --- /connection/new ----------------------------------------------------------------------

/**
 * The whole setup as a flow chart. Nothing is created until the person presses
 * "Start setup": only then does the connection get its id and its own page.
 */
export function NewConnection() {
  const navigate = useNavigate();
  const action = useAction();
  const start = async () => {
    const made = await action.run(() => api.post<{ id: string }>("/api/iq-connections"));
    if (made) navigate(`/connection/${made.id}/setup`);
  };
  return (
    <Page
      back={{ to: "/app", label: "My connections" }}
      icon={<Plug />}
      eyebrow="Add a new connection"
      title="How a connection is set up"
      hook="Six steps, one connection: one warehouse, an optional semantic model, its own instructions and its own MCP URL for Claude."
    >
      <div className="flex flex-col gap-5">
        <Notice error={action.error} />
        <section className="rounded-2xl border bg-card p-6 shadow-soft sm:p-8">
          <SetupFlow />
        </section>
        <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card p-5 shadow-soft">
          <p className="mr-auto max-w-xl text-sm text-muted-foreground">
            Nothing is created until you start. If you stop halfway, the connection waits in My connections under Continue setup.
          </p>
          <Button asChild variant="ghost">
            <Link to="/app">Cancel</Link>
          </Button>
          <Button size="lg" disabled={action.busy} onClick={start}>
            Start setup <ArrowRight />
          </Button>
        </div>
      </div>
    </Page>
  );
}

// --- /connection/<id>/setup -----------------------------------------------------------------

export function ConnectionPage() {
  const { id = "" } = useParams();
  const found = useApi<IqConnectionDetail>(`/api/iq-connections/${id}`, {}, connectingNow);
  const navigate = useNavigate();
  const toast = useToast();
  const action = useAction();
  const [editing, setEditing] = useState<PartKind | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const data = found.data;

  if (found.error?.status === 404) return <Navigate replace to="/app" />;
  const finish = async () => {
    if (await action.run(() => api.post(`/api/iq-connections/${id}/complete`))) navigate(`/connection/${id}/done`);
  };
  const removePart = async (part: PartKind) => {
    if (await action.run(() => api.delete(`/api/iq-connections/${id}/parts/${part}`))) {
      toast(part === "model" ? "Semantic model removed. The warehouse is unchanged." : "Warehouse removed.");
      found.reload();
    }
  };
  const remove = async () => {
    if (await action.run(() => api.delete(`/api/iq-connections/${id}`))) {
      toast(`Deleted “${data?.name}”. Claude can no longer use its URL.`);
      navigate("/app");
    }
  };
  const resource = editing && data ? data.parts[editing].resource : null;

  return (
    <Page
      back={{ to: "/app", label: "My connections" }}
      icon={<Plug />}
      eyebrow={data?.complete ? "Connection" : "Add a new connection"}
      title={data ? <ConnectionName key={data.name} id={id} name={data.name} onSaved={found.reload} /> : "Connection"}
      hook={data ? <span className="font-mono text-xs">ID {data.id}</span> : undefined}
      step={data && !data.complete ? (data.parts.warehouse.status === "not_configured" ? "platform" : "connect") : undefined}
      aside={
        data && !data.complete ? (
          <SetupSteps current={data.parts.warehouse.status === "not_configured" ? "platform" : "connect"} />
        ) : undefined
      }
    >
      {found.error && <LoadFailure error={found.error} />}
      {found.loading && <Loading cards={3} />}
      <Notice error={action.error} />
      {data && (
        <div className="flex flex-col gap-5">
          <PartCard
            kind="warehouse"
            id={id}
            part={data.parts.warehouse}
            busy={action.busy}
            onEdit={() => setEditing("warehouse")}
            onRetry={async (itemId) => {
              await action.run(() => api.post(`/api/setup/items/${itemId}/retry`));
              found.reload();
            }}
          />
          <PartCard
            kind="model"
            id={id}
            part={data.parts.model}
            busy={action.busy}
            onEdit={() => setEditing("model")}
            onRemove={() => removePart("model")}
            onRetry={async (itemId) => {
              await action.run(() => api.post(`/api/setup/items/${itemId}/retry`));
              found.reload();
            }}
          />
          <Panel
            title="Instructions and guardrails"
            icon={<ScrollText />}
            action={
              <Button asChild size="sm" variant="outline">
                <Link to={`/connection/${id}/instructions`}>
                  <Pencil /> Edit
                </Link>
              </Button>
            }
          >
            <p className="text-sm text-muted-foreground">
              {data.instructions.useDefaults
                ? "IQ Connect's default instructions and guardrails. Customise them for this connection at any time."
                : "Your own instructions for this connection. The mandatory read-only rules always apply."}
            </p>
          </Panel>
          <Panel title="Claude" icon={<ShieldCheck />}>
            {data.complete ? (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">This connection's own MCP URL. Add it in Claude as a custom connector.</p>
                <CopyUrl url={data.mcpUrl} label="MCP URL" />
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => connectToClaude(data.mcpUrl, data.connectorsUrl)}>
                    Connect to Claude <ExternalLink />
                  </Button>
                  <Button asChild variant="ghost">
                    <Link to={`/connection/${id}/done`}>How to connect</Link>
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col items-start gap-3">
                <p className="text-sm text-muted-foreground">
                  {data.notReady || "Everything is ready. Finish to get this connection's MCP URL for Claude."}
                </p>
                <Button size="lg" disabled={!!data.notReady || action.busy} onClick={finish}>
                  Finish setup <ArrowRight />
                </Button>
              </div>
            )}
          </Panel>
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-destructive/20 bg-card p-4">
            <span className="mr-auto text-sm text-muted-foreground">Deleting removes this connection, its sign-ins and Claude's access to its URL.</span>
            <Button size="sm" variant="ghost" className="text-destructive hover:bg-blush hover:text-destructive" onClick={() => setConfirmDelete(true)}>
              <Trash2 /> Delete connection
            </Button>
          </div>
          <ConfirmDelete open={confirmDelete} onOpenChange={setConfirmDelete} title={`Delete “${data.name}”?`} onConfirm={remove}>
            This removes the connection, its warehouse and semantic model sign-ins, and Claude's access to its MCP URL. It can't be undone.
          </ConfirmDelete>
        </div>
      )}
      {resource && editing && (
        <EditConnection
          key={resource.id}
          connection={resource}
          onClose={() => setEditing(null)}
          onChanged={(text) => {
            toast(text);
            found.reload();
          }}
          onDeleted={(text) => {
            setEditing(null);
            toast(text);
            found.reload();
          }}
        />
      )}
    </Page>
  );
}

function ConnectionName({ id, name, onSaved }: { id: string; name: string; onSaved: () => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const action = useAction();
  if (!editing) {
    return (
      <span className="inline-flex items-center gap-2">
        {name}
        <button type="button" onClick={() => setEditing(true)} aria-label="Rename" className="cursor-pointer rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-ink">
          <Pencil className="size-4" />
        </button>
      </span>
    );
  }
  const save = async () => {
    if (await action.run(() => api.patch(`/api/iq-connections/${id}`, { name: value }))) {
      setEditing(false);
      onSaved();
    }
  };
  return (
    <span className="flex flex-wrap items-center gap-2 text-base font-normal">
      <Input value={value} maxLength={100} onChange={(event) => setValue(event.target.value)} className="h-10 w-72 text-lg font-extrabold" aria-label="Connection name" autoFocus />
      <Button size="sm" disabled={action.busy || !value.trim()} onClick={save}>
        Save
      </Button>
      <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
        Cancel
      </Button>
      {action.error && <span className="text-sm text-destructive">{action.error.message}</span>}
    </span>
  );
}

const PART_TEXT: Record<PartKind, { title: string; hint: string; setUp: string; icon: ReactNode }> = {
  warehouse: { title: "Data warehouse", hint: "Required · Fabric, Databricks or Snowflake", setUp: "Set up the warehouse", icon: <Database /> },
  model: { title: "Semantic model", hint: "Optional · Microsoft Fabric, whatever the warehouse platform", setUp: "Add a semantic model", icon: <Shapes /> },
};

function PartCard({
  kind,
  id,
  part,
  busy,
  onEdit,
  onRemove,
  onRetry,
}: {
  kind: PartKind;
  id: string;
  part: ConnectionPart;
  busy: boolean;
  onEdit: () => void;
  onRemove?: () => void;
  onRetry: (itemId: string) => Promise<void>;
}) {
  const text = PART_TEXT[kind];
  const platform = kind === "model" ? "fabric" : part.platform;
  // Where setting up starts: the warehouse picks its platform first; the model is always Fabric.
  const start = kind === "model" ? `/connection/${id}/semantic-model/fabric` : `/connection/${id}/warehouse`;
  const reconnect = platform ? `${part.path}/${platform}/auth` : start;
  const change = platform ? `${part.path}/${platform}` : start;
  const resource = part.resource;
  const unset = part.status === "not_configured";
  const attention = part.status === "expired" || part.status === "needs_sign_in";

  return (
    <section className={cn("rounded-2xl border bg-card p-5 shadow-soft", attention && "border-amber-ink/40", part.status === "failed" && "border-blush-ink/40")}>
      <div className="flex flex-wrap items-start gap-4">
        {platform && !unset ? (
          <PlatformMark platform={platform} className="size-12 rounded-xl p-2.5" />
        ) : (
          <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-lavender text-ink [&_svg]:size-5">{text.icon}</span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-extrabold">{text.title}</h2>
            <PartStatusBadge status={part.status} />
          </div>
          <p className="text-xs text-muted-foreground">{text.hint}</p>
          {!unset && (
            <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-sm @2xl:grid-cols-3">
              <Fact label="Platform">{part.platformLabel || "—"}</Fact>
              <Fact label="Workspace">{part.workspace || "—"}</Fact>
              <Fact label={kind === "model" ? "Model" : "Warehouse"}>{resource?.models.join(", ") || resource?.catalog || part.item?.name || "—"}</Fact>
            </dl>
          )}
        </div>
      </div>
      {resource && (
        <div className="mt-4 flex flex-col gap-2.5 rounded-xl bg-muted/70 px-4 py-3">
          <SignedInAs account={resource.account} />
          {kind === "warehouse" && resource.schemas.length > 0 && <SchemaChips schemas={resource.schemas} max={8} />}
          {resource.createdAt && <span className="text-xs text-muted-foreground">Connected {formatDate(resource.createdAt)} · Claude calls it “{resource.name}”</span>}
        </div>
      )}
      {attention && (
        <p className="mt-4 flex items-start gap-2 rounded-xl bg-amber px-3.5 py-2.5 text-sm text-amber-ink">
          <CircleAlert className="mt-0.5 size-4 shrink-0" />
          {part.status === "expired" ? "Its sign-in expired." : "It needs you to sign in again."} Reconnect it: the {kind === "model" ? "warehouse" : "semantic model"} is not affected.
        </p>
      )}
      {part.status === "failed" && part.item?.error && <p className="mt-4 rounded-xl bg-blush px-3.5 py-2.5 text-sm text-blush-ink">{part.item.error}</p>}
      <div className="mt-4 flex flex-wrap gap-2 border-t pt-4">
        {unset ? (
          <Button asChild>
            <Link to={start}>
              {text.setUp} <ArrowRight />
            </Link>
          </Button>
        ) : (
          <>
            <Button asChild variant={attention ? "default" : "outline"} size="sm">
              <Link to={reconnect}>
                <RotateCw /> Reconnect
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={change}>Change {kind === "model" ? "model" : "warehouse"}</Link>
            </Button>
            {part.status === "failed" && part.item && (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => onRetry(part.item!.id)}>
                <RotateCw /> Retry
              </Button>
            )}
            {resource && (
              <Button size="sm" variant="ghost" onClick={onEdit}>
                <Activity /> Notes, schemas, test
              </Button>
            )}
            {onRemove && (
              <Button size="sm" variant="ghost" className="ml-auto text-destructive hover:bg-blush hover:text-destructive" disabled={busy} onClick={onRemove}>
                <Trash2 /> Remove
              </Button>
            )}
          </>
        )}
      </div>
    </section>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs font-extrabold text-muted-foreground">{label}</dt>
      <dd className="truncate font-extrabold">{children}</dd>
    </div>
  );
}

// --- /connection/<id>/instructions ----------------------------------------------------------

export function InstructionsStep() {
  const { id = "" } = useParams();
  const found = useApi<IqConnectionDetail>(`/api/iq-connections/${id}`);
  const data = found.data;
  return (
    <Page
      back={{ to: `/connection/${id}/setup`, label: "Back to the connection" }}
      icon={<ScrollText />}
      eyebrow={data?.name ?? "Connection"}
      title="Instructions and guardrails"
      hook="What Claude is told when it connects to this connection. Each connection has its own."
      step={data && !data.complete ? "instructions" : undefined}
      aside={data && !data.complete ? <SetupSteps current="instructions" /> : undefined}
    >
      {found.error && <LoadFailure error={found.error} />}
      {found.loading && <Loading cards={2} />}
      {data && <InstructionsForm key={data.id} id={id} data={data} />}
    </Page>
  );
}

function InstructionsForm({ id, data }: { id: string; data: IqConnectionDetail }) {
  const navigate = useNavigate();
  const toast = useToast();
  const action = useAction();
  const given = data.instructions;
  const [useDefaults, setUseDefaults] = useState(given.useDefaults);
  const [texts, setTexts] = useState({
    systemPrompt: given.systemPrompt || given.defaults.systemPrompt,
    toolInstructions: given.toolInstructions || given.defaults.toolInstructions,
    guardrails: given.guardrails || given.defaults.guardrails,
  });
  const shown = useDefaults ? given.defaults : texts;
  const save = async () => {
    if (await action.run(() => api.put(`/api/iq-connections/${id}/instructions`, { useDefaults, ...texts }))) {
      toast(useDefaults ? "Using the default instructions and guardrails." : "Instructions saved. Claude gets them when it next connects.");
      navigate(`/connection/${id}/setup`);
    }
  };
  const fields = [
    { key: "systemPrompt", label: "System prompt", hint: "Who Claude is for this connection and how it should answer." },
    { key: "toolInstructions", label: "Tool instructions", hint: "How Claude should use the tools: which to call first, how to batch queries." },
    { key: "guardrails", label: "Guardrails", hint: "Extra rules for Claude's answers. They add to the mandatory rules below; they can't loosen them." },
  ] as const;

  return (
    <div className="flex flex-col gap-5">
      <Notice error={action.error} />
      <label className="flex cursor-pointer items-start gap-3 rounded-2xl border bg-card p-5 shadow-soft">
        <Checkbox checked={useDefaults} onCheckedChange={(on) => setUseDefaults(on === true)} className="mt-0.5" />
        <span>
          <span className="block font-extrabold">Use default instructions and guardrails</span>
          <span className="block text-sm text-muted-foreground">
            IQ Connect's defaults, shown below. Untick to customise them for this connection; you can switch back any time.
          </span>
        </span>
      </label>
      <div className="grid gap-5 @4xl:grid-cols-3">
        {fields.map((field) => (
          <div key={field.key} className="flex flex-col gap-2 rounded-2xl border bg-card p-5 shadow-soft">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`instr-${field.key}`}>{field.label}</Label>
              {useDefaults && <span className="rounded-md bg-lavender px-2 py-0.5 text-[0.6875rem] font-extrabold text-ink">IQ Connect default</span>}
            </div>
            <p className="text-xs text-muted-foreground">{field.hint}</p>
            <Textarea
              id={`instr-${field.key}`}
              value={shown[field.key]}
              readOnly={useDefaults}
              maxLength={given.max}
              onChange={(event) => setTexts({ ...texts, [field.key]: event.target.value })}
              className={cn("min-h-56 flex-1 font-mono text-xs leading-relaxed", useDefaults && "bg-muted/60 text-muted-foreground")}
            />
            <span className="text-right text-xs text-muted-foreground">
              {shown[field.key].length.toLocaleString()} / {given.max.toLocaleString()}
            </span>
          </div>
        ))}
      </div>
      <div className="rounded-2xl border border-mint-ink/30 bg-mint/50 p-5">
        <div className="mb-2 flex items-center gap-2 text-sm font-extrabold text-mint-ink">
          <ShieldCheck className="size-4" /> Mandatory rules (always applied, can't be changed)
        </div>
        <p className="font-mono text-xs leading-relaxed whitespace-pre-line text-ink/80">{given.defaults.mandatory}</p>
        <p className="mt-2 text-xs text-muted-foreground">They are enforced by the server on every call (read-only SQL and DAX, this connection's scope, limits, audit) whatever the text above says.</p>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button asChild variant="ghost">
          <Link to={`/connection/${id}/setup`}>Cancel</Link>
        </Button>
        <Button size="lg" disabled={action.busy} onClick={save}>
          Save instructions <Check />
        </Button>
      </div>
    </div>
  );
}

// --- /connection/<id>/done -----------------------------------------------------------------

export function DoneStep() {
  const { id = "" } = useParams();
  const found = useApi<IqConnectionDetail>(`/api/iq-connections/${id}`);
  const data = found.data;
  if (data && !data.complete) return <Navigate replace to={`/connection/${id}/setup`} />;
  return (
    <Page
      back={{ to: `/connection/${id}/setup`, label: "Back to the connection" }}
      icon={<Plug />}
      eyebrow={data?.name ?? "Connection"}
      title="Connect it to Claude"
      hook="This connection has its own MCP URL. Add it to Claude once; your warehouse and semantic model sign-ins are already done."
      step="connect"
      aside={<SetupSteps current="connect" />}
    >
      {found.error && <LoadFailure error={found.error} />}
      {found.loading && <Loading cards={1} />}
      {data && (
        <div className="flex flex-col gap-5">
          <Panel title="MCP URL" icon={<Copy />}>
            <div className="flex flex-col gap-4">
              <CopyUrl url={data.mcpUrl} label="MCP URL" />
              <div className="flex flex-wrap gap-2">
                <Button size="lg" onClick={() => connectToClaude(data.mcpUrl, data.connectorsUrl)}>
                  Connect to Claude <ExternalLink />
                </Button>
                <Button asChild size="lg" variant="outline">
                  <a href={data.chatUrl} target="_blank" rel="noopener noreferrer">
                    Open Claude chat
                  </a>
                </Button>
              </div>
            </div>
          </Panel>
          <Panel title="In Claude">
            <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm text-muted-foreground">
              <li>
                <strong className="text-ink">Connect to Claude</strong> copies the URL and opens Claude's connector settings.
              </li>
              <li>
                Choose <strong className="text-ink">Add → Add custom connector</strong>, give it a name (for example “{data.name}”) and paste the URL.
              </li>
              <li>
                Press <strong className="text-ink">Connect</strong>. IQ Connect opens: press <strong className="text-ink">Allow</strong>. No warehouse or semantic model sign-in is asked again.
              </li>
              <li>You are back in Claude, connected. Ask a question about your data.</li>
            </ol>
            <p className="mt-3 text-xs text-muted-foreground">
              Claude can't pre-fill a custom connector from another site, so the URL is pasted once. Claude reaches the URL from the internet: it must be a public https address.
            </p>
          </Panel>
        </div>
      )}
    </Page>
  );
}
