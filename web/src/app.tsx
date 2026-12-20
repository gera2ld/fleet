import { createSignal, Show } from "solid-js";
import { Button, buttonVariants } from "~/components/ui/button";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { ago, notice, now, refreshStatus, run, setNotice, status } from "./api";
import type { Action } from "./actions";
import { Services } from "./services";
import { Hosts } from "./hosts";
import { Commands } from "./commands";
import { Jobs } from "./jobs";

// A destructive action waits here for a yes.
type Pending = { action: Action; service: string; hosts: string[] };
const [pending, setPending] = createSignal<Pending | null>(null);

export function act(action: Action, service: string, hosts: string[]): void {
  if (action.confirm) setPending({ action, service, hosts });
  else void run(action.command, { service, hosts, ...action.flags });
}

function Header() {
  const report = () => status().report;
  return (
    <header class="flex h-14 items-center gap-3 border-b px-4">
      <span class="font-heading text-lg font-semibold tracking-tight">fleet</span>
      <Show when={report()}>
        <span class="text-sm text-muted-foreground">
          {report()!.hosts.length} hosts · {report()!.services.length} services
        </span>
        <Show when={report()!.unreachable.length > 0}>
          <Badge variant="destructive">unreachable: {report()!.unreachable.join(", ")}</Badge>
        </Show>
      </Show>
      <div class="ml-auto flex items-center gap-3">
        <span class="text-xs text-muted-foreground">
          {status().refreshing ? "refreshing…" : `status ${ago(report()?.at, now())}`}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={status().refreshing}
          onClick={() => refreshStatus()}
        >
          Refresh
        </Button>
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
            {p()?.action.label} {p()?.service}
            {p()?.hosts.length ? ` on ${p()!.hosts.join(", ")}` : ""}?
          </DialogTitle>
          <DialogDescription>{p()?.action.confirm}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogClose class={buttonVariants({ variant: "outline" })}>Cancel</DialogClose>
          <DialogClose
            class={buttonVariants({ variant: "destructive" })}
            action={() => {
              const x = p();
              if (x)
                void run(x.action.command, {
                  service: x.service,
                  hosts: x.hosts,
                  ...x.action.flags,
                });
            }}
          >
            {p()?.action.label}
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function App() {
  return (
    <div class="flex h-screen flex-col">
      <Header />
      <Show when={notice()}>
        <div class="flex items-center gap-3 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive">
          <span class="min-w-0 flex-1 truncate">{notice()}</span>
          <Button variant="ghost" size="xs" onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </div>
      </Show>
      <main class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_30rem] gap-4 p-4">
        <div class="min-h-0 overflow-auto">
          <Tabs defaultValue="services">
            <TabsList>
              <TabsTrigger value="services">Services</TabsTrigger>
              <TabsTrigger value="hosts">Hosts</TabsTrigger>
              <TabsTrigger value="commands">Commands</TabsTrigger>
            </TabsList>
            <TabsContent value="services" class="pt-3">
              <Services />
            </TabsContent>
            <TabsContent value="hosts" class="pt-3">
              <Hosts />
            </TabsContent>
            <TabsContent value="commands" class="pt-3">
              <Commands />
            </TabsContent>
          </Tabs>
        </div>
        <Jobs />
      </main>
      <Confirm />
    </div>
  );
}
