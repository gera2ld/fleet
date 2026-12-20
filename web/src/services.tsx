import { For, Show } from "solid-js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { cn } from "~/lib/utils";
import { pinned, pinnedHead, scrollingTable, sticky } from "~/lib/table";
import { busy, status, type Cell, type StatusReport, statusRefresher, useRefresh } from "./api";
import { serviceActions } from "./actions";
import { act } from "./app";

// The actions for a service, scoped to the given hosts (empty: its own scope).
function ActionMenu(props: {
  service: StatusReport["services"][number];
  hosts: string[];
  trigger: any;
  class?: string;
}) {
  const actions = () => serviceActions(props.service, props.hosts);
  const subject = () =>
    `${props.service.name} ${props.hosts.length ? `on ${props.hosts.join(", ")}` : "(its scope)"}`;
  return (
    <DropdownMenu
      onAction={(value) => {
        const action = actions().find((a) => a.value === value);
        if (action) act(action, subject());
      }}
    >
      <DropdownMenuTrigger class={props.class}>{props.trigger}</DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuGroup>
          <DropdownMenuLabel>
            {subject()}
            {busy() ? " · waiting for the running job" : ""}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <For each={actions()}>
            {(a) => (
              <DropdownMenuItem
                value={a.value}
                variant={a.confirm ? "destructive" : "default"}
                disabled={busy()}
              >
                {a.label}
              </DropdownMenuItem>
            )}
          </For>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const tone: Record<Cell["state"], string> = {
  up: "bg-success/15 text-success ring-success/30",
  partial: "bg-warning/15 text-warning ring-warning/30",
  stopped: "bg-muted text-muted-foreground ring-border",
  none: "bg-destructive/15 text-destructive ring-destructive/30",
  unreachable: "bg-destructive/15 text-destructive ring-destructive/30",
};

function title(cell: Cell): string {
  if (cell.state === "unreachable") return "host unreachable";
  if (cell.containers.length === 0) return cell.inScope ? "in scope, not deployed" : "out of scope";
  return cell.containers
    .map(
      (c) =>
        `${c.service || "?"}: ${c.state}${c.healthy ? " (healthy)" : ""}${c.outdated ? " NEW" : ""} — ${c.ref}`,
    )
    .join("\n");
}

function StatusCell(props: {
  service: StatusReport["services"][number];
  host: string;
  cell: Cell;
}) {
  const c = () => props.cell;
  // Out of scope and absent is the correct state: nothing to act on.
  const quiet = () => c().state === "none" && !c().inScope && c().orphans === 0;
  return (
    <Show when={!quiet()} fallback={<span class="text-muted-foreground/40">·</span>}>
      <ActionMenu
        service={props.service}
        hosts={[props.host]}
        class="cursor-pointer rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        trigger={
          <span class="inline-flex items-center gap-1" title={title(c())}>
            <span
              class={cn(
                "inline-flex h-6 items-center gap-1 rounded-md px-2 text-xs font-medium ring-1 ring-inset",
                tone[c().state],
              )}
            >
              {c().state === "none" ? "absent" : c().state === "unreachable" ? "?" : c().state}
              <Show when={c().healthy}>
                <span aria-label="healthy">✓</span>
              </Show>
            </span>
            <Show when={c().outdated}>
              <span class="rounded bg-warning/20 px-1.5 py-0.5 text-[10px] font-semibold text-warning">
                NEW
              </span>
            </Show>
            <Show when={!c().inScope && c().state !== "unreachable"}>
              <span class="text-[10px] text-muted-foreground">off-scope</span>
            </Show>
            <Show when={c().orphans > 0}>
              <span class="text-[10px] text-destructive">
                {c().orphans} orphan{c().orphans > 1 ? "s" : ""}
              </span>
            </Show>
          </span>
        }
      />
    </Show>
  );
}

export function Services() {
  useRefresh(statusRefresher);
  const report = () => status().report;
  return (
    <Show
      when={report()}
      fallback={
        <p class="p-6 text-sm text-muted-foreground">
          {status().error ? `status failed: ${status().error}` : "Collecting status…"}
        </p>
      }
    >
      <div class={cn("overflow-hidden rounded-xl border bg-card", scrollingTable)}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead class={cn("w-48", sticky, pinnedHead)}>service</TableHead>
              <For each={report()!.hosts}>{(h) => <TableHead class={sticky}>{h}</TableHead>}</For>
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* Keyed by name: a poll brings new objects, and re-creating the
                rows would close a menu that is open under the cursor. */}
            <For each={report()!.services} keyed={(s) => s.name}>
              {(s) => (
                <TableRow
                  class={s().scope.some((h) => s().cells[h]?.warn) ? "bg-destructive/[0.03]" : ""}
                >
                  <TableCell class={cn("font-medium", pinned)}>
                    <ActionMenu
                      service={s()}
                      hosts={[]}
                      class="cursor-pointer rounded-md px-1 -mx-1 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                      trigger={<span>{s().name}</span>}
                    />
                  </TableCell>
                  <For each={report()!.hosts}>
                    {(h) => (
                      <TableCell>
                        <StatusCell service={s()} host={h} cell={s().cells[h]!} />
                      </TableCell>
                    )}
                  </For>
                </TableRow>
              )}
            </For>
          </TableBody>
        </Table>
      </div>
    </Show>
  );
}
