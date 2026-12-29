import { createEffect, createSignal, Show } from "solid-js";
import { useLocation } from "@solidjs/router";
import type { JSX } from "@solidjs/web";
import { Button, buttonVariants } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { Badge } from "~/components/ui/badge";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "~/components/ui/dialog";
import {
  ago,
  describe,
  sidebarOpen,
  notice,
  now,
  run,
  runningJob,
  select,
  setSidebarOpen,
  setNotice,
  status,
} from "./api";
import type { Action } from "./actions";
import { Jobs } from "./jobs";
import { Logo, RefreshRing } from "./refresh";
import { UserMenu } from "./user";

// A destructive action waits here for a yes; subject names what it acts on.
type Pending = { action: Action; subject: string };
const [pending, setPending] = createSignal<Pending | null>(null);

export function act(action: Action, subject: string): void {
  if (action.confirm) setPending({ action, subject });
  else void run(action.command, action.input);
}

// A panel with its right column: the chevron says which way it will move.
function SidebarIcon(props: { open: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class="size-4"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M15 3v18" />
      <path d={props.open ? "m8 9 3 3-3 3" : "m10 15-3-3 3-3"} />
    </svg>
  );
}

function Header() {
  const report = () => status().report;
  return (
    <header class="flex h-14 shrink-0 items-center gap-2 border-b px-3 sm:gap-3 sm:px-4">
      <Logo />
      <span class="-ml-1 hidden font-heading text-lg font-semibold tracking-tight sm:inline">
        fleet
      </span>
      <Nav />
      <div class="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
        {/* Whatever the server is running, started from this page or another. */}
        <Show when={runningJob()}>
          {(job) => (
            <button
              type="button"
              class="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-xs hover:bg-muted"
              title={describe(job())}
              onClick={() => select(job().id)}
            >
              <span class="size-2 shrink-0 animate-pulse rounded-full bg-info" />
              {/* Small screens keep the dot; its title names the job. */}
              <span class="hidden truncate font-mono md:inline">{describe(job())}</span>
              <span class="hidden shrink-0 text-muted-foreground md:inline">
                {ago(job().startedAt, now())}
              </span>
            </button>
          )}
        </Show>
        <Show when={report()}>
          <span class="hidden text-xs whitespace-nowrap text-muted-foreground lg:inline">
            {report()!.hosts.length} hosts · {report()!.services.length} services
          </span>
          <Show when={report()!.unreachable.length > 0}>
            <Badge variant="destructive" title={report()!.unreachable.join(", ")}>
              <span class="sm:hidden">{report()!.unreachable.length} down</span>
              <span class="hidden sm:inline">unreachable: {report()!.unreachable.join(", ")}</span>
            </Badge>
          </Show>
        </Show>
        <RefreshRing />
        <Button
          variant="ghost"
          size="icon-sm"
          title={sidebarOpen() ? "Hide sidebar" : "Show sidebar"}
          aria-label={sidebarOpen() ? "Hide sidebar" : "Show sidebar"}
          aria-expanded={sidebarOpen() ? "true" : "false"}
          onClick={() => setSidebarOpen(!sidebarOpen())}
        >
          <SidebarIcon open={sidebarOpen()} />
        </Button>
        <UserMenu />
      </div>
    </header>
  );
}

function Confirm() {
  const p = () => pending();
  return (
    <Dialog open={p() !== null} onOpenChange={(open) => !open && setPending(null)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {p()?.action.label}: {p()?.subject}?
          </DialogTitle>
          <DialogDescription>{p()?.action.confirm}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose class={buttonVariants({ variant: "outline" })}>Cancel</DialogClose>
          <DialogClose
            class={buttonVariants({ variant: "destructive" })}
            action={() => {
              const x = p();
              if (x) void run(x.action.command, x.action.input);
            }}
          >
            {p()?.action.label}
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const PAGES = [
  { href: "/services", label: "Services" },
  { href: "/hosts", label: "Hosts" },
  { href: "/secrets", label: "Secrets" },
];

// The pages, as links in the header: the router marks the current one
// data-active, drawn as a bar on the header's bottom edge.
function Nav() {
  return (
    <nav class="ml-1 flex h-full items-stretch gap-3 sm:ml-4 sm:gap-5">
      {PAGES.map((p) => (
        <a
          href={p.href}
          class="relative inline-flex items-center text-sm text-muted-foreground transition-colors outline-none after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:rounded-full hover:text-foreground focus-visible:text-foreground data-active:font-medium data-active:text-foreground data-active:after:bg-foreground"
        >
          {p.label}
        </a>
      ))}
    </nav>
  );
}

export function App(props: { children?: JSX.Element }) {
  // Where the sidebar is a drawer over the page, going to a page closes it:
  // otherwise the page would change out of sight behind it.
  const location = useLocation();
  createEffect(
    () => location.pathname,
    () => {
      if (!matchMedia("(min-width: 1024px)").matches) setSidebarOpen(false);
    },
    { defer: true },
  );
  return (
    <div class="flex h-dvh flex-col">
      <Header />
      <Show when={notice()}>
        <div class="flex items-center gap-3 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          <span class="min-w-0 flex-1 truncate">{notice()}</span>
          <Button variant="ghost" size="xs" onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </div>
      </Show>
      {/* Wide screens give the sidebar a column; narrower ones lay it over the
          page as a drawer from the right, closed by its backdrop. */}
      <main
        class={cn(
          "relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] p-2 sm:p-4",
          sidebarOpen() && "lg:grid-cols-[minmax(0,1fr)_30rem] lg:gap-4",
        )}
      >
        {/* p-px: cards draw their edge as a 1px ring outside the box, which the
            scroll container would otherwise clip. */}
        <div class="min-h-0 overflow-auto p-px">{props.children}</div>
        {/* The sidebar: jobs today, room for other panels later. */}
        <Show when={sidebarOpen()}>
          <div
            class="absolute inset-0 z-20 bg-background/70 backdrop-blur-[2px] lg:hidden"
            aria-hidden="true"
            onClick={() => setSidebarOpen(false)}
          />
          <aside class="absolute inset-y-0 right-0 z-30 flex w-[min(30rem,calc(100%-3rem))] min-h-0 flex-col gap-4 bg-background p-2 shadow-xl sm:p-4 lg:static lg:z-auto lg:w-auto lg:bg-transparent lg:p-0 lg:shadow-none">
            <Jobs />
          </aside>
        </Show>
      </main>
      <Confirm />
    </div>
  );
}
