// The dashboard's state and its calls to `fleet serve`. Plain module-level
// signals: there is one page and one server, so no context is needed.
import { createSignal } from "solid-js";
import type { CommandInfo, JobEvent, JobSummary, LogEntry, StatusState } from "../../fleet/serve";

export type { CommandInfo, JobSummary, LogEntry, StatusState };
export type { Cell, StatusReport } from "../../fleet/status";

const POLL_MS = 5_000;

export const [status, setStatus] = createSignal<StatusState>({ report: null, refreshing: false });
export const [jobs, setJobs] = createSignal<JobSummary[]>([]);
export const [commandList, setCommandList] = createSignal<CommandInfo[]>([]);
export const [selectedId, setSelectedId] = createSignal<string | null>(null);
export const [log, setLog] = createSignal<LogEntry[]>([]);
export const [notice, setNotice] = createSignal<string | null>(null);
export const [now, setNow] = createSignal(Date.now());

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const body = await r.json();
  if (!r.ok) throw Object.assign(new Error(body.error ?? r.statusText), { body, status: r.status });
  return body as T;
}

async function poll(): Promise<void> {
  try {
    const [s, j] = await Promise.all([
      getJson<StatusState>("/api/status"),
      getJson<JobSummary[]>("/api/jobs"),
    ]);
    // Unchanged is common (the server refreshes once a minute): keep the
    // current objects so nothing re-renders.
    const cur = status();
    if (s.report?.at !== cur.report?.at || s.refreshing !== cur.refreshing || s.error !== cur.error)
      setStatus(s);
    setJobs(j);
  } catch (e) {
    setNotice(`cannot reach fleet serve: ${e instanceof Error ? e.message : e}`);
  }
}

export function start(): void {
  void poll();
  void getJson<CommandInfo[]>("/api/commands").then(setCommandList);
  setInterval(() => void poll(), POLL_MS);
  setInterval(() => setNow(Date.now()), 1_000);
}

export async function refreshStatus(): Promise<void> {
  setStatus({ ...status(), refreshing: true });
  setStatus(await getJson<StatusState>("/api/status/refresh", { method: "POST" }));
}

// Following one job at a time: its log replays, then streams until it ends.
let source: EventSource | null = null;
export function select(id: string): void {
  source?.close();
  setSelectedId(id);
  const entries: LogEntry[] = [];
  setLog([]);
  source = new EventSource(`/api/jobs/${id}/events`);
  source.addEventListener("log", (e) => {
    entries.push(
      (JSON.parse((e as MessageEvent).data) as Extract<JobEvent, { type: "log" }>).entry,
    );
    setLog([...entries]);
  });
  source.addEventListener("end", (e) => {
    const { job } = JSON.parse((e as MessageEvent).data) as Extract<JobEvent, { type: "end" }>;
    setJobs(jobs().map((j) => (j.id === job.id ? job : j)));
    source?.close();
    source = null;
  });
}

export async function run(command: string, input: Record<string, unknown>): Promise<void> {
  setNotice(null);
  try {
    const job = await getJson<JobSummary>(`/api/run/${command}`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    setJobs([job, ...jobs().filter((j) => j.id !== job.id)]);
    select(job.id);
  } catch (e) {
    const err = e as Error & { body?: { job?: JobSummary } };
    setNotice(err.message);
    if (err.body?.job) select(err.body.job.id);
  }
}

// `up caddy gc --force-recreate`, as the CLI would spell it.
export function describe(job: Pick<JobSummary, "command" | "input">): string {
  const parts = [job.command.replace("/", " ")];
  for (const [key, value] of Object.entries(job.input)) {
    if (Array.isArray(value)) parts.push(...value.map(String));
    else if (value === true) parts.push(`--${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    else if (typeof value === "string") parts.push(value);
  }
  return parts.join(" ");
}

export function ago(iso: string | undefined, at: number): string {
  if (!iso) return "never";
  const s = Math.max(0, Math.round((at - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  return `${Math.floor(s / 3600)}h ago`;
}
