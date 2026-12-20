import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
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
import { pinned, pinnedHead, scrollingTable, sticky } from "~/lib/table";
import { busy, jobs, run, synced, useRefresh } from "./api";
import type { SecretReport } from "../../fleet/secrets";

// The tab shows the newest finished `secret list` job: listing is a job like
// any other, so it shows up in the job list with its log.
const latest = () =>
  jobs().find((j) => j.command === "secret/list" && j.state !== "running" && j.result);

const tone = (tag: string) =>
  tag === "missing" ? "destructive" : tag === "unused" ? "secondary" : "outline";

export function Secrets() {
  const [driftOnly, setDriftOnly] = createSignal(false);
  const report = () => latest()?.result as SecretReport | undefined;
  const running = () => jobs().some((j) => j.command === "secret/list" && j.state === "running");
  const counts = createMemo(() => {
    const rows = report()?.rows ?? [];
    return {
      missing: rows.filter((r) => r.missing).length,
      unused: rows.filter((r) => r.unused).length,
    };
  });
  const rows = () => (report()?.rows ?? []).filter((r) => !driftOnly() || r.missing || r.unused);

  useRefresh({
    refresh: () => void run("secret/list", {}),
    pending: running,
    at: () => latest()?.endedAt,
    disabled: busy,
  });

  // With no listing on the server yet, list the vault once, quietly, as soon
  // as the page knows what the server has.
  let asked = false;
  createEffect(
    () => synced() && !latest() && !busy(),
    (go) => {
      if (!go || asked) return;
      asked = true;
      void run("secret/list", {}, { follow: false });
    },
  );

  return (
    <Card class="max-h-full">
      <CardHeader class="flex flex-row flex-wrap items-center gap-x-3 gap-y-2">
        <CardTitle>Vault</CardTitle>
        <Show when={report()}>
          <span class="text-sm text-muted-foreground">
            {report()!.vault} entries
            <Show when={counts().missing > 0}>
              {" · "}
              <span class="text-red-600 dark:text-red-400">{counts().missing} missing</span>
            </Show>
            <Show when={counts().unused > 0}>
              {" · "}
              <span class="text-amber-700 dark:text-amber-400">{counts().unused} unused</span>
            </Show>
          </span>
        </Show>
        <div class="ml-auto flex items-center gap-2">
          {/* A toggle: the label stays, the pressed look says it is on. */}
          <Button
            variant={driftOnly() ? "secondary" : "outline"}
            size="sm"
            aria-pressed={driftOnly() ? "true" : "false"}
            class={driftOnly() ? "ring-1 ring-foreground/20" : ""}
            onClick={() => setDriftOnly(!driftOnly())}
          >
            Drift only
          </Button>
        </div>
      </CardHeader>
      <CardContent class={cn("min-h-0", scrollingTable)}>
        <Show
          when={report()}
          fallback={
            <p class="text-sm text-muted-foreground">
              {running() ? "Reading the vault…" : "Refresh to list the vault."}
            </p>
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead class={cn(sticky, pinnedHead)}>secret</TableHead>
                <TableHead class={sticky}>used by</TableHead>
                <TableHead class={cn("w-40", sticky)}>tags</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              <For each={rows()} keyed={(r) => r.secret}>
                {(r) => (
                  <TableRow>
                    <TableCell class={cn("font-mono text-xs", pinned)}>{r().secret}</TableCell>
                    <TableCell class="text-xs text-muted-foreground">
                      {r().projects === "-" ? "" : r().projects}
                    </TableCell>
                    <TableCell class="flex gap-1">
                      <For each={r().tags ? r().tags.split(/[ ,]+/).filter(Boolean) : []}>
                        {(t) => <Badge variant={tone(t)}>{t}</Badge>}
                      </For>
                    </TableCell>
                  </TableRow>
                )}
              </For>
            </TableBody>
          </Table>
        </Show>
      </CardContent>
    </Card>
  );
}
