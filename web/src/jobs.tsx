import { For, Show } from "solid-js";
import { cn } from "~/lib/utils";
import { ago, describe, jobs, log, now, select, selectedId, type JobSummary } from "./api";

const dot: Record<JobSummary["state"], string> = {
  running: "bg-sky-400 animate-pulse",
  ok: "bg-emerald-400",
  failed: "bg-red-400",
  error: "bg-red-400",
};

// Colour codes never mean anything in the browser. Matching ESC is the point.
// oxlint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");

export function Jobs() {
  const job = () => jobs().find((j) => j.id === selectedId());
  let pre: HTMLPreElement | undefined;
  // Follow the tail unless the reader has scrolled up.
  const follow = () => {
    if (!pre) return;
    const atEnd = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
    if (atEnd) requestAnimationFrame(() => pre && (pre.scrollTop = pre.scrollHeight));
  };
  return (
    <section class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border bg-card">
      <div class="border-b px-3 py-2 text-sm font-medium">Jobs</div>
      <div class="max-h-[38%] shrink-0 overflow-auto border-b">
        <For
          each={jobs()}
          keyed={(j) => j.id}
          fallback={<p class="p-3 text-xs text-muted-foreground">No jobs yet.</p>}
        >
          {(item) => {
            const j = () => item();
            return (
              <button
                type="button"
                class={cn(
                  "flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs hover:bg-muted",
                  j().id === selectedId() && "bg-muted",
                )}
                onClick={() => select(j().id)}
              >
                <span class={cn("size-2 shrink-0 rounded-full", dot[j().state])} />
                <span class="min-w-0 flex-1 truncate font-mono">{describe(j())}</span>
                <span class="shrink-0 text-muted-foreground">{ago(j().startedAt, now())}</span>
              </button>
            );
          }}
        </For>
      </div>
      <Show
        when={job()}
        fallback={
          <p class="p-3 text-xs text-muted-foreground">
            Run something, or pick a job to see its log.
          </p>
        }
      >
        <div class="flex items-center gap-2 px-3 py-2 text-xs">
          <span class={cn("size-2 rounded-full", dot[job()!.state])} />
          <span class="font-mono">{describe(job()!)}</span>
          <span class="ml-auto text-muted-foreground">{job()!.state}</span>
        </div>
        <pre
          ref={(el) => (pre = el)}
          class="min-h-0 flex-1 overflow-auto bg-muted/60 dark:bg-black/40 px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap"
        >
          <For each={log()}>
            {(e) => {
              follow();
              return (
                <span class={e.stream === "err" ? "text-amber-700 dark:text-amber-300/90" : ""}>
                  {plain(e.text)}
                </span>
              );
            }}
          </For>
        </pre>
        <Show when={job()!.result}>
          <details class="max-h-[30%] shrink-0 overflow-auto border-t px-3 py-2 text-xs">
            <summary class="cursor-pointer text-muted-foreground">result</summary>
            <pre class="mt-2 font-mono text-[11px]">{JSON.stringify(job()!.result, null, 2)}</pre>
          </details>
        </Show>
      </Show>
    </section>
  );
}
