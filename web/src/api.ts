// The dashboard's calls to `fleet serve`. The server's store is the only
// source of truth: `state` mirrors GET /api/state, only sync() writes it, and
// an action never edits it locally, it asks the server and syncs.
import { createSignal, onCleanup } from "solid-js";
import type {
  JobEvent,
  JobSummary,
  LogEntry,
  ServerState,
  StatusState,
  User,
} from "../../fleet/serve";

export type { JobSummary, LogEntry, StatusState };
export type { Cell, StatusReport } from "../../fleet/status";

const POLL_MS = 2_000;

// False until the first answer: before it, "no jobs" means "not known yet".
export const [synced, setSynced] = createSignal(false);
const [state, setState] = createSignal<ServerState>({
  jobs: [],
  running: null,
  status: { report: null, refreshing: false },
});
export const status = () => state().status;
export const jobs = () => state().jobs;
// The server runs one job at a time and queues the rest; the page offers no new
// action while one runs.
export const runningJob = () => jobs().find((j) => j.id === state().running);
export const busy = () => state().running !== null;

// Page-local view state: which job's log is open, and the last error.
export const [selectedId, setSelectedId] = createSignal<string | null>(null);
export const [log, setLog] = createSignal<LogEntry[]>([]);
export const [notice, setNotice] = createSignal<string | null>(null);
export const [user, setUser] = createSignal<User | null>(null);
export const [now, setNow] = createSignal(Date.now());

// Whether the sidebar is open: this browser's choice, kept across reloads.
const SIDEBAR_OPEN = "fleet.sidebarOpen";
// With no choice made yet it starts open only where it gets its own column;
// on a narrow screen it would cover the page.
const savedSidebar = localStorage.getItem(SIDEBAR_OPEN);
export const [sidebarOpen, setSidebarOpenSignal] = createSignal(
  savedSidebar === null ? matchMedia("(min-width: 1024px)").matches : savedSidebar === "1",
);
export function setSidebarOpen(open: boolean): void {
  localStorage.setItem(SIDEBAR_OPEN, open ? "1" : "0");
  setSidebarOpenSignal(open);
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  const body = await r.json();
  if (!r.ok) throw Object.assign(new Error(body.error ?? r.statusText), { body, status: r.status });
  return body as T;
}

// The store's version as an ETag: an unchanged store answers 304 with no
// body, and the current objects stay, so nothing re-renders (an open menu
// stays open).
let etag = "";
async function fetchState(): Promise<void> {
  try {
    const r = await fetch("/api/state", { headers: etag ? { "if-none-match": etag } : {} });
    if (r.status !== 304) {
      if (!r.ok) throw new Error(r.statusText);
      setState((await r.json()) as ServerState);
      etag = r.headers.get("etag") ?? "";
    }
    setSynced(true);
  } catch (e) {
    setNotice(`cannot reach fleet serve: ${e instanceof Error ? e.message : e}`);
  }
}

// At most one request in flight. A call during one does not start another:
// it asks for exactly one more after it, since the one in flight may predate
// whatever the caller just changed. Every caller resolves once that is done.
let inflight: Promise<void> | null = null;
let again = false;
export function sync(): Promise<void> {
  if (inflight) {
    again = true;
    return inflight;
  }
  inflight = (async () => {
    do {
      again = false;
      await fetchState();
    } while (again);
    inflight = null;
  })();
  return inflight;
}

// The next poll is scheduled when the last one is done, so a slow server
// never gets a pile of requests, and a hidden tab does not poll at all.
let timer: ReturnType<typeof setTimeout> | undefined;
async function poll(): Promise<void> {
  clearTimeout(timer);
  if (document.hidden) return;
  await sync();
  // Two polls can wait on one sync (a tab shown mid-poll): keep one timer.
  clearTimeout(timer);
  if (!document.hidden) timer = setTimeout(() => void poll(), POLL_MS);
}

export function start(): void {
  void poll();
  getJson<User | null>("/api/user").then(setUser, () => {}); // fetchState reports a dead server
  document.addEventListener("visibilitychange", () => void poll());
  setInterval(() => setNow(Date.now()), 1_000);
}

export async function refreshStatus(): Promise<void> {
  await fetch("/api/status/refresh", { method: "POST" });
  await sync();
}

// What the header's Refresh button does on the current page: each page
// registers one while it is mounted.
export type Refresher = {
  refresh: () => void;
  pending: () => boolean; // its refresh is under way
  at: () => string | undefined; // when its data was last fetched
  nextAt?: () => string | undefined; // when it refreshes by itself, if it does
  disabled?: () => boolean; // cannot start now (a job-based refresh while a job runs)
};
const [refresher, setRefresher] = createSignal<Refresher | null>(null);
export { refresher };
export function useRefresh(r: Refresher): void {
  // A copy per page: the next page registers before this one cleans up, and
  // pages that share a refresher would otherwise clear each other's.
  const own = { ...r };
  setRefresher(() => own);
  onCleanup(() => setRefresher((cur) => (cur === own ? null : cur)));
}

// Services and Hosts both show the status report.
export const statusRefresher: Refresher = {
  refresh: () => void refreshStatus(),
  pending: () => status().refreshing,
  at: () => status().report?.at,
  nextAt: () => status().nextAt,
};

// Following one job at a time: its log replays, then streams until it ends.
let source: EventSource | null = null;
// Opening a job's log opens the sidebar, so an action shows its output.
export function select(id: string): void {
  source?.close();
  setSelectedId(id);
  setSidebarOpen(true);
  const entries: LogEntry[] = [];
  setLog([]);
  source = new EventSource(`/api/jobs/${id}/events`);
  source.addEventListener("log", (e) => {
    entries.push(
      (JSON.parse((e as MessageEvent).data) as Extract<JobEvent, { type: "log" }>).entry,
    );
    setLog([...entries]);
  });
  source.addEventListener("end", () => {
    void sync();
    source?.close();
    source = null;
  });
}

// follow: open the job's log (and so the sidebar); off for background runs.
export async function run(
  command: string,
  input: Record<string, unknown>,
  { follow = true } = {},
): Promise<void> {
  setNotice(null);
  try {
    const job = await getJson<JobSummary>(`/api/run/${command}?async=1`, {
      method: "POST",
      body: JSON.stringify(input),
    });
    await sync();
    if (follow) select(job.id);
  } catch (e) {
    setNotice((e as Error).message);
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
