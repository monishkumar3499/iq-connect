/**
 * The app's frame: who is signed in, the brand, the two looks (the split entry page,
 * and the signed-in app with its sidebar), and the small pieces every screen shares.
 *
 * Width: every page fills the space from the sidebar to the right edge, on every
 * screen, and card grids count columns from that space (container queries), so cards
 * stay evenly spread and aligned whatever the monitor.
 */
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  CirclePlus,
  Copy,
  Database,
  Layers,
  Loader2,
  LogOut,
  Menu,
  Settings,
  Snowflake,
  UserRound,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, Outlet, useLocation } from "react-router-dom";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { api, ApiError, go, setCsrf, useFlow, withFlow, type PartStatus, type Session, type Status } from "@/lib/api";
import { cn } from "@/lib/utils";

// --- session ---------------------------------------------------------------------------

const SessionContext = createContext<Session | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const flow = useFlow();
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    api.get<Session>("/api/session", { flow }).then((found) => {
      setCsrf(found.csrf);
      setSession(found);
    });
  }, [flow]);
  if (!session) return <FullPageLoader />;
  return (
    <SessionContext.Provider value={session}>
      <ToastProvider>{children}</ToastProvider>
    </SessionContext.Provider>
  );
}

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession outside SessionProvider");
  return session;
}

/**
 * Signing out, after an "Are you sure?" pop-up. `children` renders whatever opens it (the
 * sidebar's icon, the button in Settings) and gets the function that asks.
 */
export function SignOut({ children }: { children: (ask: () => void) => ReactNode }) {
  const session = useSession();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const confirm = async () => {
    setBusy(true);
    try {
      const done = await api.post<{ redirect: string }>("/api/logout");
      go(done.redirect);
    } catch {
      setBusy(false);
    }
  };
  return (
    <>
      {children(() => setOpen(true))}
      <Dialog open={open} onOpenChange={(next) => !busy && setOpen(next)}>
        <DialogContent>
          <div className="pr-6">
            <DialogTitle className="flex items-center gap-2">
              <LogOut className="size-5 text-ink" /> Are you sure you want to sign out?
            </DialogTitle>
            <DialogDescription className="mt-2">
              You're signed in as <strong className="text-ink">{session.email}</strong>. Your connections stay as they are and Claude can still use them; sign back in any time.
            </DialogDescription>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={confirm}>
              <LogOut /> Sign out
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Where Microsoft sign-in starts, coming back to `next` (a page of this site). */
export function signInUrl(next: string) {
  return `/auth/login?${new URLSearchParams({ next })}`;
}

// --- toasts: short confirmations that don't push the page around -------------------------

interface Toast {
  id: number;
  text: string;
  tone: "success" | "danger";
}

const ToastContext = createContext<(text: string, tone?: Toast["tone"]) => void>(() => {});

function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const show = useCallback((text: string, tone: Toast["tone"] = "success") => {
    const id = Date.now() + Math.random();
    setToasts((now) => [...now, { id, text, tone }]);
    window.setTimeout(() => setToasts((now) => now.filter((t) => t.id !== id)), 4500);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-[60] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        <AnimatePresence initial={false}>
        {toasts.map((toast) => (
          <motion.div
            key={toast.id}
            role="status"
            layout
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, x: 24 }}
            transition={{ duration: 0.25, ease: "easeOut" }}
            className={cn(
              "pointer-events-auto flex items-start gap-3 rounded-2xl border bg-card px-4 py-3 text-sm shadow-float",
              toast.tone === "danger" && "border-blush-ink/30",
            )}
          >
            {toast.tone === "success" ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-mint-ink" /> : <AlertCircle className="mt-0.5 size-4 shrink-0 text-blush-ink" />}
            <span className="flex-1">{toast.text}</span>
            <button type="button" aria-label="Dismiss" className="cursor-pointer text-muted-foreground hover:text-ink" onClick={() => setToasts((now) => now.filter((t) => t.id !== toast.id))}>
              <X className="size-4" />
            </button>
          </motion.div>
        ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

// --- brand -----------------------------------------------------------------------------

export function Logo({ className, small = false, to = "/setup", onNav = false }: { className?: string; small?: boolean; to?: string; onNav?: boolean }) {
  return (
    <Link to={to} className={cn("flex items-baseline gap-3", onNav ? "text-nav-foreground" : "text-ink", className)}>
      <span className={cn("font-display leading-none font-extrabold tracking-tight whitespace-nowrap", small ? "text-[1.5rem]" : "text-[1.75rem]")}>
        IQ<span className="text-teal">·</span>Connect
      </span>
      <span
        className={cn(
          "border-l pl-3 font-extralight whitespace-nowrap",
          onNav ? "border-nav-foreground/25 text-nav-foreground/80" : "border-ink/20 text-ink/80",
          small ? "text-xs" : "text-sm",
        )}
      >
        by JMAN Group
      </span>
    </Link>
  );
}

export function MicrosoftLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 21 21" className={cn("size-5", className)} aria-hidden>
      <path fill="#f25022" d="M1 1h9v9H1z" />
      <path fill="#7fba00" d="M11 1h9v9h-9z" />
      <path fill="#00a4ef" d="M1 11h9v9H1z" />
      <path fill="#ffb900" d="M11 11h9v9h-9z" />
    </svg>
  );
}

const MARKS: Record<string, { tint: string; node: ReactNode }> = {
  fabric: {
    tint: "bg-lavender",
    node: (
      <svg viewBox="0 0 32 32" className="size-full" aria-hidden>
        <defs>
          <linearGradient id="fab" x1="0" x2="1" y1="0" y2="1">
            <stop offset="0" stopColor="#1fb6a0" />
            <stop offset="1" stopColor="#0b6e5f" />
          </linearGradient>
        </defs>
        <path d="M6 7c0-1.7 1.3-3 3-3h16l-4 8H10l-4 8z" fill="url(#fab)" />
        <path d="M10 12h11l-4 8h-7z" fill="#57d3bd" />
        <path d="M6 20l4-8v13c0 1.7-1.3 3-3 3H6z" fill="#0b6e5f" />
      </svg>
    ),
  },
  databricks: {
    tint: "bg-lavender",
    node: (
      <svg viewBox="0 0 32 32" className="size-full" aria-hidden>
        <path d="M16 4l12 6.5-12 6.5-12-6.5z" fill="#ff3621" />
        <path d="M4 15.5l12 6.5 12-6.5v3.5l-12 6.5-12-6.5z" fill="#ff3621" opacity=".85" />
        <path d="M4 21.5l12 6.5 12-6.5" stroke="#ff3621" strokeWidth="2.4" fill="none" opacity=".7" />
      </svg>
    ),
  },
  snowflake: { tint: "bg-lavender", node: <Snowflake className="size-full text-[#29b5e8]" strokeWidth={2.2} /> },
  demo: { tint: "bg-lavender", node: <Database className="size-full text-ink" strokeWidth={2} /> },
};

export const PLATFORM_LABELS: Record<string, string> = {
  fabric: "Microsoft Fabric",
  databricks: "Databricks",
  snowflake: "Snowflake",
  demo: "Demo data",
};

export function PlatformMark({ platform, className }: { platform: string; className?: string }) {
  const mark = MARKS[platform] ?? MARKS.demo;
  return (
    <span className={cn("grid size-11 shrink-0 place-items-center rounded-xl p-2.5", mark.tint, className)}>
      {mark.node}
    </span>
  );
}

export function Initials({ name, email, className }: { name?: string; email?: string; className?: string }) {
  const source = (name || email || "?").trim();
  const letters = source.includes(" ") ? source.split(/\s+/).slice(0, 2).map((part) => part[0]) : [source[0]];
  return (
    <span className={cn("grid size-9 shrink-0 place-items-center rounded-full bg-primary text-xs font-extrabold text-primary-foreground uppercase", className)}>
      {letters.join("")}
    </span>
  );
}

// --- the entry look ----------------------------------------------------------------------

/** The one orchestrated reveal: each `Rise` child lifts in after the one before it. */
const RISE = { hidden: { opacity: 0, y: 18 }, shown: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.22, 1, 0.36, 1] } } } as const;
const STAGGER = { hidden: {}, shown: { transition: { staggerChildren: 0.09, delayChildren: 0.05 } } } as const;

function Rise({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <motion.div variants={RISE} className={className}>
      {children}
    </motion.div>
  );
}

/** What IQ Connect promises, in the hero: three facts, not features. */
const PROMISES = [
  { title: "Read-only, always", line: "Every statement is checked before it runs. Writes are refused." },
  { title: "Runs as you", line: "Your own sign-in and permissions on Fabric, Databricks or Snowflake." },
  { title: "Every query recorded", line: "Who asked, what ran, how long it took." },
] as const;

/** The entry hero: deep ink with depth, the promise in display type, then the facts. */
function Hero() {
  return (
    <motion.div initial="hidden" animate="shown" variants={STAGGER} className="hero-atmosphere relative flex h-full flex-col overflow-hidden px-12 pt-10 pb-12 text-hero-foreground">
      <div aria-hidden className="hero-grid pointer-events-none absolute inset-x-0 bottom-0 h-1/2" />
      <Rise>
        <Logo small onNav />
      </Rise>
      {/* Centred in the space below the logo, a touch above the middle. */}
      <div className="relative my-auto max-w-xl pb-10">
        <Rise>
          <h2 className="font-display text-[3.75rem] leading-[0.95] font-extrabold tracking-tight xl:text-[4.5rem]">Ask your warehouse.</h2>
        </Rise>
        <Rise>
          <p className="mt-3 font-display text-[2.25rem] leading-tight font-extralight text-hero-foreground/85 xl:text-[2.6rem]">Claude answers from your own data.</p>
        </Rise>
        <ul className="mt-12 grid gap-5 border-t border-hero-foreground/15 pt-8 xl:grid-cols-3">
          {PROMISES.map((promise) => (
            <Rise key={promise.title}>
              <li className="list-none">
                <span className="mb-3 block h-0.5 w-8 bg-teal" aria-hidden />
                <div className="text-sm font-extrabold">{promise.title}</div>
                <div className="mt-1 text-[0.8125rem] leading-snug text-hero-foreground/70">{promise.line}</div>
              </li>
            </Rise>
          ))}
        </ul>
      </div>
    </motion.div>
  );
}

/** The landing look: the hero on the left, one panel on the right. */
export function SplitPage({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-[1.25fr_1fr]">
      <div className="relative hidden lg:block">
        <div className="sticky top-0 h-screen">
          <Hero />
        </div>
      </div>
      <main className="backdrop relative flex min-h-screen flex-col px-6 py-8 sm:px-12 lg:bg-card">
        <Logo small className="mb-10 lg:hidden" />
        <motion.div initial="hidden" animate="shown" variants={STAGGER} className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center">
          <Rise>{children}</Rise>
        </motion.div>
        <footer className="mx-auto w-full max-w-md border-t pt-5 text-center text-[0.6875rem] text-muted-foreground">
          © {new Date().getFullYear()} JMAN Group. Read-only access to the data you choose.
        </footer>
      </main>
    </div>
  );
}

// --- the signed-in app: sidebar + pages ----------------------------------------------------

// The one-time server setup pages: reachable before anyone can sign in (Microsoft
// sign-in itself needs the app registration entered there).
const SERVER_SETUP = ["/app/setup/microsoft"];

/** The frame of every signed-in screen (a layout route: the sidebar stays put). */
export function AppShell() {
  const session = useSession();
  const flow = useFlow();
  const { pathname } = useLocation();
  // The mobile menu belongs to the page it was opened on, so moving on closes it.
  const [menuOn, setMenuOn] = useState<string | null>(null);
  const serverSetup = SERVER_SETUP.includes(pathname);

  if (!session.signedIn && !serverSetup) {
    // Claude's Connect page shows its own welcome; everything else starts there.
    if (pathname === "/connect") return <Outlet />;
    return <Navigate replace to={flow ? withFlow("/connect", flow) : "/setup"} />;
  }
  return (
    <div className="backdrop min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden lg:flex">
        <Sidebar />
      </aside>
      {menuOn === pathname && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <Sidebar onClose={() => setMenuOn(null)} />
          <button aria-label="Close menu" className="flex-1 bg-[#0d0b22]/40 backdrop-blur-sm" onClick={() => setMenuOn(null)} />
        </div>
      )}
      <div className="flex min-h-screen min-w-0 flex-col lg:pl-72">
        <header className="sticky top-0 z-20 flex items-center justify-between gap-3 bg-nav px-5 py-3 lg:hidden">
          <Logo small onNav to={session.signedIn ? "/app" : "/setup"} />
          <NavButton label="Open menu" onClick={() => setMenuOn(pathname)}>
            <Menu />
          </NavButton>
        </header>
        <Outlet />
      </div>
    </div>
  );
}

function Sidebar({ onClose }: { onClose?: () => void }) {
  const session = useSession();
  const flow = useFlow();
  const { pathname } = useLocation();
  const serverSetup = SERVER_SETUP.includes(pathname);
  const items = [
    { to: "/app", label: "My connections", icon: Layers, active: pathname === "/app" || (pathname.startsWith("/connection/") && pathname !== "/connection/new") },
    { to: "/connection/new", label: "Add a new connection", icon: CirclePlus, active: pathname === "/connection/new" },
  ];
  return (
    <nav
      className={cn(
        "flex h-full flex-col bg-nav px-3.5 pt-7 pb-5 text-nav-foreground shadow-[20px_0_60px_-40px_rgb(13_11_34/0.6)]",
        // The phone menu needs a little more room so the logo and its close button fit.
        onClose ? "w-[min(21rem,90vw)]" : "w-72",
      )}
    >
      <div className="flex items-center justify-between gap-2 px-1.5">
        <Logo small onNav to={session.signedIn ? "/app" : "/setup"} />
        {onClose && (
          <NavButton label="Close menu" onClick={onClose}>
            <X />
          </NavButton>
        )}
      </div>
      {session.signedIn ? (
        <>
          <p className="mt-10 mb-2 px-3 text-xs text-nav-muted">Your data</p>
          <ul className="flex flex-col gap-1">
            {items.map((item) => (
              <li key={item.to}>
                <NavItem to={withFlow(item.to, flow)} icon={item.icon} active={item.active}>
                  {item.label}
                </NavItem>
              </li>
            ))}
          </ul>
          <div className="mt-auto flex flex-col gap-3">
            <NavItem to={withFlow("/app/settings", flow)} icon={Settings} active={pathname === "/app/settings" || serverSetup}>
              Settings
            </NavItem>
            <div className="flex items-center gap-3 rounded-2xl bg-nav-raised p-3 ring-1 ring-nav-foreground/10">
              <Initials name={session.name} email={session.email} className="bg-nav-active text-nav-active-foreground" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-extrabold">{session.name || session.email}</div>
                <div className="truncate text-xs text-nav-muted">{session.email}</div>
              </div>
              <SignOut>
                {(ask) => (
                  <NavButton label="Sign out" onClick={ask}>
                    <LogOut />
                  </NavButton>
                )}
              </SignOut>
            </div>
          </div>
        </>
      ) : (
        <p className="mt-auto px-3 text-xs text-nav-muted">One-time server setup. People sign in once this is done.</p>
      )}
    </nav>
  );
}

function NavItem({ to, icon: Icon, active, children }: { to: string; icon: typeof Layers; active: boolean; children: ReactNode }) {
  return (
    <Link
      to={to}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-extrabold transition",
        active ? "bg-nav-active text-nav-active-foreground shadow-[0_10px_30px_-14px_rgb(0_0_0/0.6)]" : "text-nav-foreground/75 hover:bg-nav-raised hover:text-nav-foreground",
      )}
    >
      <Icon className="size-[1.1rem]" />
      {children}
    </Link>
  );
}

/** An icon button on the violet nav (the shared ghost button is made for white pages). */
function NavButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-xl text-nav-foreground/80 transition outline-none hover:bg-nav-raised hover:text-nav-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-4"
    >
      {children}
    </button>
  );
}

export interface Back {
  to: string;
  label: string;
}

/** One screen inside the app: Back, a header, actions on the right, an optional side rail. */
export function Page({
  back,
  icon,
  eyebrow,
  title,
  hook,
  actions,
  step,
  aside,
  children,
}: {
  back?: Back | null;
  icon?: ReactNode;
  eyebrow?: ReactNode;
  title: ReactNode;
  hook?: ReactNode;
  actions?: ReactNode;
  /** A guided-setup step: shown as a compact progress bar where the side rail isn't. */
  step?: SetupStep;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <motion.main initial="hidden" animate="shown" variants={STAGGER} className="w-full min-w-0 flex-1 px-5 py-6 sm:px-8 lg:px-10 lg:py-8">
      {back && (
        <Rise>
        <Link to={back.to} className="group mb-5 inline-flex items-center gap-2 rounded-lg py-1 pr-2 text-sm font-extrabold text-muted-foreground hover:text-ink">
          <span className="grid size-7 place-items-center rounded-full border bg-card transition group-hover:-translate-x-0.5 group-hover:border-ink/30">
            <ArrowLeft className="size-3.5" />
          </span>
          {back.label}
        </Link>
        </Rise>
      )}
      <Rise>
      <header className="mb-7 flex flex-wrap items-center justify-between gap-x-6 gap-y-4">
        <div className="flex min-w-0 items-center gap-4">
          {icon && <span className="hidden size-14 shrink-0 place-items-center rounded-2xl bg-card text-ink shadow-soft ring-1 ring-border sm:grid [&_svg]:size-6">{icon}</span>}
          <div className="min-w-0">
            {eyebrow && <p className="mb-1 text-sm text-mint-ink">{eyebrow}</p>}
            <h1 className="font-display text-[2rem] leading-[1.05] font-extrabold tracking-tight text-ink sm:text-[2.5rem]">{title}</h1>
            {hook && <p className="mt-1.5 max-w-2xl text-[0.95rem] text-muted-foreground">{hook}</p>}
          </div>
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </header>
      </Rise>
      {step && (
        <Rise>
          <SetupProgress current={step} className={aside ? "xl:hidden" : undefined} />
        </Rise>
      )}
      <Rise>
        {aside ? (
          <div className="grid items-start gap-8 xl:grid-cols-[minmax(0,1fr)_20rem]">
            <div className="@container min-w-0">{children}</div>
            <aside className="flex flex-col gap-5 xl:sticky xl:top-8">{aside}</aside>
          </div>
        ) : (
          <div className="@container">{children}</div>
        )}
      </Rise>
    </motion.main>
  );
}

/** A panel for side rails, settings and dialogs. */
export function Panel({ title, icon, action, children, className }: { title?: ReactNode; icon?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("rounded-2xl border bg-card p-5 shadow-soft", className)}>
      {title && (
        <div className="mb-4 flex items-center gap-2.5">
          <h2 className="flex flex-1 items-center gap-2.5 text-sm font-extrabold text-ink [&_svg]:size-4 [&_svg]:text-mint-ink">
            {icon}
            {title}
          </h2>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** A number with a label, for the tops of pages. */
export function StatTile({ icon, label, value, tone = "default", className }: { icon: ReactNode; label: string; value: ReactNode; tone?: "default" | "mint" | "amber" | "blush"; className?: string }) {
  const tones = { default: "bg-lavender text-ink", mint: "bg-mint text-mint-ink", amber: "bg-amber text-amber-ink", blush: "bg-blush text-blush-ink" };
  return (
    <div className={cn("flex items-center gap-4 rounded-2xl border bg-card p-4 shadow-soft", className)}>
      <span className={cn("grid size-11 shrink-0 place-items-center rounded-xl [&_svg]:size-5", tones[tone])}>{icon}</span>
      <div className="min-w-0">
        <div className="font-display text-[2rem] leading-none font-extrabold text-ink">{value}</div>
        <div className="mt-1 text-xs leading-snug text-muted-foreground">{label}</div>
      </div>
    </div>
  );
}

export function EmptyState({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-3xl border border-dashed bg-card/60 px-6 py-14 text-center">
      <span className="grid size-14 place-items-center rounded-2xl bg-lavender text-ink [&_svg]:size-6">{icon}</span>
      <h2 className="font-display text-xl font-extrabold">{title}</h2>
      <div className="max-w-md text-sm text-muted-foreground">{children}</div>
    </div>
  );
}

// --- the guided setup's steps ------------------------------------------------------------------

const SETUP_STEPS = [
  {
    key: "platform",
    label: "Warehouse platform",
    hint: "Fabric, Databricks or Snowflake",
    detail: "Choose where the data lives: Microsoft Fabric, Databricks or Snowflake.",
  },
  {
    key: "workspace",
    label: "Sign in and workspace",
    hint: "This connection's own sign-in",
    detail: "Sign in for this connection only (Microsoft SSO is recommended), then pick the workspace.",
  },
  {
    key: "warehouses",
    label: "Data warehouse",
    hint: "One warehouse, its schemas",
    detail: "Pick one warehouse or catalog and the schemas Claude may read.",
  },
  {
    key: "models",
    label: "Semantic model",
    hint: "Optional · Microsoft Fabric",
    detail: "Add a Fabric semantic model so Claude can use your measures, or skip it.",
  },
  {
    key: "instructions",
    label: "Instructions",
    hint: "Defaults or your own",
    detail: "Keep IQ Connect's defaults or write your own. The read-only rules always apply.",
  },
  {
    key: "connect",
    label: "Connect to Claude",
    hint: "This connection's MCP URL",
    detail: "Copy the connection's own MCP URL and add it in Claude as a custom connector.",
  },
] as const;

export type SetupStep = (typeof SETUP_STEPS)[number]["key"];

/**
 * The whole setup as a flow chart, before anything is created ("Add a new connection").
 * Wide containers: one row, left to right. Narrow: a column, top to bottom. The optional
 * step has a dashed outline. The steps draw in one after the other (the page's one reveal).
 */
export function SetupFlow() {
  return (
    <motion.ol aria-label="Setup steps" variants={STAGGER} className="grid gap-0 @5xl:grid-cols-6">
      {SETUP_STEPS.map((step, index) => {
        const optional = step.key === "models";
        const last = index === SETUP_STEPS.length - 1;
        return (
          <motion.li key={step.key} variants={RISE} className="flex gap-4 @5xl:flex-col @5xl:gap-4">
            <div className="flex flex-col items-center self-stretch @5xl:flex-row @5xl:self-auto">
              <span
                className={cn(
                  "grid size-11 shrink-0 place-items-center rounded-full font-display text-lg font-extrabold",
                  index === 0 ? "bg-primary text-primary-foreground ring-4 ring-primary/15" : "border-2 bg-card text-ink",
                  optional && "border-dashed",
                )}
              >
                {index + 1}
              </span>
              {!last && <span aria-hidden className="min-h-6 w-px flex-1 bg-border @5xl:h-px @5xl:min-h-0 @5xl:w-auto @5xl:mx-2" />}
            </div>
            <div className={cn("pb-7 @5xl:pr-4 @5xl:pb-0", last && "pb-0")}>
              <p className="flex flex-wrap items-center gap-2 text-sm font-extrabold text-ink">
                {step.label}
                {optional && <span className="rounded-md bg-lavender px-1.5 py-0.5 text-[0.6875rem] text-ink">Optional</span>}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">{step.detail}</p>
            </div>
          </motion.li>
        );
      })}
    </motion.ol>
  );
}

/** The steps in the side rail (wide screens). */
export function SetupSteps({ current }: { current: SetupStep }) {
  const at = SETUP_STEPS.findIndex((step) => step.key === current);
  return (
    <Panel title="Connection setup" className="hidden xl:block">
      <ol aria-label="Setup steps" className="relative flex flex-col gap-1">
        {SETUP_STEPS.map((step, index) => {
          const done = index < at;
          const now = index === at;
          return (
            <li key={step.key} aria-current={now ? "step" : undefined} className="relative flex gap-3 pb-3 last:pb-0">
              {index < SETUP_STEPS.length - 1 && (
                <span aria-hidden className={cn("absolute top-7 left-[0.8rem] h-[calc(100%-1.5rem)] w-px", done ? "bg-mint-ink/50" : "bg-border")} />
              )}
              <span
                className={cn(
                  "relative z-10 grid size-[1.65rem] shrink-0 place-items-center rounded-full text-[0.6875rem] font-extrabold",
                  done && "bg-mint text-mint-ink",
                  now && "bg-primary text-primary-foreground ring-4 ring-primary/15",
                  !done && !now && "border bg-card text-muted-foreground",
                )}
              >
                {done ? <Check className="size-3.5" strokeWidth={3} /> : index + 1}
              </span>
              <span className="pt-0.5">
                <span className={cn("block text-sm font-extrabold", now ? "text-ink" : done ? "text-ink/80" : "text-muted-foreground")}>{step.label}</span>
                <span className="block text-xs text-muted-foreground">{step.hint}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

/** The same steps as one bar, for laptops and phones where the rail sits below. */
function SetupProgress({ current, className }: { current: SetupStep; className?: string }) {
  const at = SETUP_STEPS.findIndex((step) => step.key === current);
  return (
    <div className={cn("mb-7 rounded-2xl border bg-card px-4 py-3 shadow-soft", className)}>
      <div className="mb-2 flex items-center justify-between gap-3 text-xs font-extrabold">
        <span className="text-ink">
          Step {at + 1} of {SETUP_STEPS.length}: {SETUP_STEPS[at].label}
        </span>
        <span className="text-muted-foreground">{at < SETUP_STEPS.length - 1 ? `Next: ${SETUP_STEPS[at + 1].label}` : "Last step"}</span>
      </div>
      <div className="grid grid-cols-6 gap-1.5" aria-hidden>
        {SETUP_STEPS.map((step, index) => (
          <span key={step.key} className={cn("h-1.5 rounded-full", index < at ? "bg-mint-ink/70" : index === at ? "bg-primary" : "bg-muted")} />
        ))}
      </div>
    </div>
  );
}

/**
 * Which accounts are involved: the one signed in to IQ Connect and the one the
 * platform runs queries as. Both are usually company accounts and easy to mix up.
 */
export function AccountCard({ platform, platformLabel, account }: { platform: string; platformLabel: string; account?: string }) {
  const session = useSession();
  const same = !!account && account.toLowerCase() === session.email?.toLowerCase();
  return (
    <Panel title="Who is connecting" icon={<UserRound />}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-3">
          <Initials name={session.name} email={session.email} className="size-9" />
          <div className="min-w-0">
            <div className="text-xs font-extrabold text-muted-foreground">IQ Connect</div>
            <div className="truncate text-sm font-extrabold">{session.email}</div>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <PlatformMark platform={platform} className="size-9 p-2" />
          <div className="min-w-0">
            <div className="text-xs font-extrabold text-muted-foreground">{platformLabel}</div>
            <div className={cn("truncate text-sm font-extrabold", !account && "text-muted-foreground")}>{account || "Not signed in yet"}</div>
          </div>
        </div>
        {account && (
          <p className={cn("rounded-xl px-3 py-2 text-xs", same ? "bg-mint text-mint-ink" : "bg-amber text-amber-ink")}>
            {same ? "The same company account for both." : `Two different accounts. Claude reads ${platformLabel} as ${account}.`}
          </p>
        )}
      </div>
    </Panel>
  );
}

/** "as alice@contoso.com": the account a connected resource signs in with. */
export function SignedInAs({ account, className }: { account: string; className?: string }) {
  if (!account) return null;
  return (
    <span title={`Signed in as ${account}`} className={cn("inline-flex max-w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground", className)}>
      <UserRound className="size-3.5 shrink-0" />
      <span className="truncate">{account}</span>
    </span>
  );
}

// --- small shared pieces ---------------------------------------------------------------

export function FullPageLoader() {
  return (
    <div className="grid min-h-screen place-items-center bg-page">
      <Loader2 className="size-7 animate-spin text-ink/40" aria-label="Loading" />
    </div>
  );
}

/** Placeholder cards in the shape of what is loading, so the page doesn't jump. */
export function Loading({ cards = 3 }: { cards?: number }) {
  return (
    <div role="status" aria-label="Loading" className="grid gap-4 @xl:grid-cols-2 @5xl:grid-cols-3">
      {Array.from({ length: cards }, (_, index) => (
        <div key={index} className="flex h-44 animate-pulse flex-col gap-4 rounded-2xl border bg-card p-5">
          <div className="flex items-center gap-3">
            <span className="size-11 rounded-xl bg-muted" />
            <span className="flex flex-1 flex-col gap-2">
              <span className="h-3.5 w-2/3 rounded-full bg-muted" />
              <span className="h-3 w-1/2 rounded-full bg-muted" />
            </span>
          </div>
          <span className="mt-auto h-12 rounded-xl bg-muted" />
        </div>
      ))}
    </div>
  );
}

export function Notice({ error, tone = "danger", children }: { error?: ApiError | null; tone?: "danger" | "success"; children?: ReactNode }) {
  const text = children ?? error?.message;
  if (!text) return null;
  const Icon = tone === "success" ? CheckCircle2 : AlertCircle;
  return (
    <div
      role={tone === "success" ? "status" : "alert"}
      className={cn("mb-5 flex items-start gap-2.5 rounded-xl px-4 py-3 text-sm", tone === "success" ? "bg-mint text-mint-ink" : "bg-blush text-blush-ink")}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <span>{text}</span>
    </div>
  );
}

const STATUS: Record<Status, { label: string; variant: "success" | "warning" | "default" | "danger" }> = {
  connected: { label: "Connected", variant: "success" },
  pending: { label: "Not connected", variant: "warning" },
  connecting: { label: "In progress", variant: "default" },
  failed: { label: "Failed", variant: "danger" },
};

export function StatusBadge({ status }: { status: Status }) {
  const { label, variant } = STATUS[status];
  return (
    <Badge variant={variant}>
      {status === "connecting" && <Loader2 className="animate-spin" />}
      {status === "connected" && <CheckCircle2 />}
      {label}
    </Badge>
  );
}

/**
 * A platform asks for its own sign-in (HTTP 428). Nothing chosen yet: straight to the Sign
 * in step, where the person picks how. Otherwise one button, then back here.
 */
export function SignInPrompt({ error }: { error: ApiError }) {
  const platform = error.data.platform as { key: string; label: string; signInLabel: string };
  const url = error.data.signInUrl as string;
  // Our own Sign in step (nothing chosen yet for this connection part): go straight there.
  if (url.startsWith("/app/") || url.startsWith("/connection/")) return <Navigate replace to={url} />;
  const microsoft = /microsoft/i.test(platform.signInLabel);
  return (
    <div className="flex flex-col items-center gap-6 rounded-3xl border bg-card p-8 text-center shadow-soft sm:p-10">
      <PlatformMark platform={platform.key} className="size-16 p-3.5" />
      <div>
        <h2 className="font-display text-2xl font-extrabold">Sign in to {platform.label}</h2>
        <p className="mt-1 text-sm text-muted-foreground">{error.message || "Claude only sees what your own account can see."}</p>
      </div>
      <Button size="lg" className="w-full max-w-sm" onClick={() => go(url)}>
        {microsoft && <MicrosoftLogo />}
        Continue with {platform.signInLabel} <ArrowRight />
      </Button>
      <p className="text-xs text-muted-foreground">No password or access token is stored.</p>
    </div>
  );
}

/** What a screen shows when its data failed to load. */
export function LoadFailure({ error }: { error: ApiError }) {
  if (error.code === "sign_in") return <SignInPrompt error={error} />;
  if (error.status === 401 || error.code === "needs_setup") return <Loading />;
  return <Notice error={error} />;
}

/** A URL with a Copy button (a connection's MCP URL). */
export function CopyUrl({ url, label = "URL" }: { url: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-lg bg-card px-3 py-2 font-mono text-xs ring-1 ring-border" title={url}>
        {url}
      </code>
      <Button variant="outline" size="icon" onClick={copy} aria-label={`Copy ${label}`}>
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

const PART_STATUS: Record<PartStatus, { label: string; variant: "success" | "warning" | "default" | "danger" | "outline" }> = {
  active: { label: "Connected", variant: "success" },
  expired: { label: "Expired", variant: "warning" },
  needs_sign_in: { label: "Needs sign-in", variant: "warning" },
  failed: { label: "Failed", variant: "danger" },
  connecting: { label: "Connecting", variant: "default" },
  pending: { label: "Not connected", variant: "warning" },
  not_configured: { label: "Not set up", variant: "outline" },
};

/** One connection part's status (warehouse or semantic model). */
export function PartStatusBadge({ status }: { status: PartStatus }) {
  const { label, variant } = PART_STATUS[status] ?? PART_STATUS.not_configured;
  return (
    <Badge variant={variant}>
      {status === "connecting" && <Loader2 className="animate-spin" />}
      {status === "active" && <CheckCircle2 />}
      {label}
    </Badge>
  );
}

/** A small list of schema names, trimmed to `max` with "+N more". */
export function SchemaChips({ schemas, max = 4 }: { schemas: string[]; max?: number }) {
  const shown = schemas.slice(0, max);
  return (
    <div className="flex flex-wrap gap-1.5">
      {shown.map((schema) => (
        <span key={schema} className="rounded-md bg-card px-2 py-0.5 font-mono text-[0.75rem] text-ink/80 ring-1 ring-border">
          {schema}
        </span>
      ))}
      {schemas.length > shown.length && <span className="px-1 text-xs leading-5 text-muted-foreground">+{schemas.length - shown.length} more</span>}
    </div>
  );
}

export function timeAgo(iso: string) {
  const seconds = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  for (const [unit, size] of [["d", 86400], ["h", 3600], ["min", 60]] as const) {
    if (seconds >= size) return `${Math.floor(seconds / size)} ${unit} ago`;
  }
  return "just now";
}

export function formatDate(iso: string | null) {
  return iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "—";
}
