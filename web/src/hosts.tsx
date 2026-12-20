import { For, Show } from "solid-js";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "~/components/ui/table";
import { cn } from "~/lib/utils";
import { busy, run, status, statusRefresher, useRefresh } from "./api";
import { Button } from "~/components/ui/button";

const size = (blocks: number) => {
  const gb = blocks / 1024 / 1024;
  return gb >= 10
    ? `${gb.toFixed(0)} GB`
    : gb >= 1
      ? `${gb.toFixed(1)} GB`
      : `${(blocks / 1024).toFixed(0)} MB`;
};

export function Hosts() {
  useRefresh(statusRefresher);
  const report = () => status().report;
  return (
    <Show
      when={report()}
      fallback={<p class="p-6 text-sm text-muted-foreground">Collecting status…</p>}
    >
      <div class="grid gap-4">
        <Card>
          <CardHeader>
            <CardTitle>Disk</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead class="w-48">mount</TableHead>
                  <For each={report()!.hosts}>{(h) => <TableHead>{h}</TableHead>}</For>
                </TableRow>
              </TableHeader>
              <TableBody>
                <For each={report()!.disks}>
                  {(d) => (
                    <TableRow>
                      <TableCell class="font-mono text-xs">{d.mount}</TableCell>
                      <For each={report()!.hosts}>
                        {(h) => {
                          const c = d.cells[h];
                          if (report()!.unreachable.includes(h))
                            return <TableCell class="text-red-600 dark:text-red-400">?</TableCell>;
                          if (!c) return <TableCell class="text-muted-foreground/40">·</TableCell>;
                          return (
                            <TableCell>
                              <div class="w-28">
                                <div class="flex justify-between text-xs">
                                  <span
                                    class={cn(
                                      c.pct >= 90
                                        ? "text-red-600 dark:text-red-400"
                                        : c.pct >= 80
                                          ? "text-amber-700 dark:text-amber-400"
                                          : "",
                                    )}
                                  >
                                    {c.pct}%
                                  </span>
                                  <span class="text-muted-foreground">
                                    {size(c.used)} / {size(c.used + c.avail)}
                                  </span>
                                </div>
                                <div class="mt-1 h-1.5 rounded-full bg-muted">
                                  <div
                                    class={cn(
                                      "h-full rounded-full",
                                      c.pct >= 90
                                        ? "bg-red-500"
                                        : c.pct >= 80
                                          ? "bg-amber-500"
                                          : "bg-emerald-500",
                                    )}
                                    style={{ width: `${Math.min(100, c.pct)}%` }}
                                  />
                                </div>
                              </div>
                            </TableCell>
                          );
                        }}
                      </For>
                    </TableRow>
                  )}
                </For>
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Host setup</CardTitle>
          </CardHeader>
          <CardContent class="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy()}
              onClick={() => run("setup", { check: true })}
            >
              Check drift
            </Button>
            <Button variant="outline" size="sm" disabled={busy()} onClick={() => run("setup", {})}>
              Apply setup
            </Button>
          </CardContent>
        </Card>

        <Show when={report()!.reboots.length > 0}>
          <Card>
            <CardHeader>
              <CardTitle class="text-amber-700 dark:text-amber-400">Reboot needed</CardTitle>
            </CardHeader>
            <CardContent class="grid gap-1 text-sm">
              <For each={report()!.reboots}>
                {(r) => (
                  <div class="flex gap-3">
                    <span class="w-20 font-medium">{r.host}</span>
                    <span class="text-muted-foreground">{r.packages.join(", ") || "yes"}</span>
                  </div>
                )}
              </For>
            </CardContent>
          </Card>
        </Show>

        <Show when={report()!.unmanaged.length > 0}>
          <Card>
            <CardHeader>
              <CardTitle>Unmanaged projects (no service.yaml)</CardTitle>
            </CardHeader>
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead class="w-48">project</TableHead>
                    <For each={report()!.hosts}>{(h) => <TableHead>{h}</TableHead>}</For>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <For each={report()!.unmanaged}>
                    {(u) => (
                      <TableRow>
                        <TableCell class="font-medium">{u.project}</TableCell>
                        <For each={report()!.hosts}>
                          {(h) => {
                            const c = u.cells[h];
                            if (!c)
                              return <TableCell class="text-muted-foreground/40">·</TableCell>;
                            const base =
                              c.up === c.all ? "up" : c.up === 0 ? "stopped" : `${c.up}/${c.all}`;
                            return (
                              <TableCell class="text-xs">
                                {base}
                                {c.outdated > 0 ? (
                                  <span class="ml-1 text-amber-700 dark:text-amber-300">NEW</span>
                                ) : null}
                              </TableCell>
                            );
                          }}
                        </For>
                      </TableRow>
                    )}
                  </For>
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </Show>
      </div>
    </Show>
  );
}
