// `fleet serve`: the dashboard and an HTTP API over the same command registry
// the CLI uses; auth.ts decides who may call it. A run is a job: POST answers
// with its result, or at once with ?async=1, and the output streams over SSE.
// Each job is its own process (job.ts). Jobs live in memory and go with the
// process.
import { join } from "node:path";
import { z } from "zod";
import { authenticator, type Grant } from "./auth";
import { commands } from "./commands";
import { commandPath, type AnyCommand, type Result } from "./command";
import { InventoryError } from "./inv";
import { runInProcess } from "./job";
import { SCRIPTS } from "./paths";
import { withSink, type Stream } from "./out";
import type { StatusReport } from "./status";

// The wire types, shared with the dashboard (web/src/api.ts imports them).
export type LogEntry = { t: number; stream: Stream; text: string };
export type JobState = "queued" | "running" | "ok" | "failed" | "error";
export type Job = {
  id: string;
  command: string; // registry path, e.g. "up" or "secret/check"
  input: Record<string, unknown>;
  state: JobState;
  startedAt: string; // when it was asked for, until it starts
  endedAt?: string;
  result?: Result;
  error?: string;
  log: LogEntry[];
};
export type JobEvent = { type: "log"; entry: LogEntry } | { type: "end"; job: JobSummary };
export type JobSummary = Omit<Job, "log">;
export type StatusState = {
  report: StatusReport | null;
  error?: string;
  refreshing: boolean;
  // When the next refresh is due: the first read of the state after it starts one.
  nextAt?: string;
};
// The server's whole store, as GET /api/state returns it. The server is the
// only source of truth: a page mirrors this and never edits its own copy.
export type ServerState = { jobs: JobSummary[]; running: string | null; status: StatusState };
export type CommandInfo = {
  path: string;
  name: string[];
  description: string;
  args: string[];
  schema: InputSchema;
};
// The slice of the JSON Schema of a command's input that a form needs.
export type InputSchema = {
  properties?: Record<string, { type?: string; description?: string; default?: unknown }>;
  required?: string[];
};

const KEEP_JOBS = 100;
const STATUS_EVERY_MS = 60_000;

const summary = ({ log: _log, ...rest }: Job): JobSummary => rest;

function parseListen(listen: string): { hostname: string; port: number } {
  const m = /^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/.exec(listen);
  if (!m) throw new InventoryError(`serve: --listen wants host:port, got '${listen}'`);
  return { hostname: m[1] ?? m[2]!, port: Number(m[3]) };
}

// The dashboard is built once per start, in memory (write: false), so there
// is no separate build step and nothing lands on disk. Vite is loaded only
// here, keeping it off every other command's startup.
async function buildWeb(): Promise<Map<string, Blob>> {
  const { build } = await import("vite");
  const out = await build({
    configFile: join(SCRIPTS, "web", "vite.config.ts"),
    logLevel: "warn",
    build: { write: false },
  });
  const bundles = Array.isArray(out) ? out : [out];
  const assets = new Map<string, Blob>();
  for (const bundle of bundles) {
    if (!("output" in bundle))
      throw new InventoryError("serve: vite returned a watcher, not a build");
    for (const file of bundle.output) {
      const body = file.type === "chunk" ? file.code : file.source;
      const part = typeof body === "string" ? body : new Uint8Array(body);
      const type = Bun.file(file.fileName).type; // by extension
      assets.set(`/${file.fileName}`, new Blob([part], { type }));
    }
  }
  if (!assets.has("/index.html"))
    throw new InventoryError("serve: the dashboard build has no index.html");
  return assets;
}

export async function serve(listen: string): Promise<void> {
  const { hostname, port } = parseListen(listen);
  const api = commands.filter((c) => c.api !== false);
  const byPath = new Map(api.map((c) => [commandPath(c), c]));
  const authenticate = await authenticator(hostname, byPath.keys());
  const assets = await buildWeb();

  const jobs = new Map<string, Job>(); // insertion order = start order
  const subscribers = new Map<string, Set<(e: JobEvent) => void>>();
  // One job at a time across every client; the others wait in line.
  let current: Job | null = null;
  const queue: (() => void)[] = [];
  const ended = (job: Job) => job.endedAt !== undefined;
  const emit = (id: string, e: JobEvent) => {
    for (const fn of subscribers.get(id) ?? []) fn(e);
  };
  // Bumped on every change to what /api/state returns, and sent as its ETag:
  // a page polling an unchanged store gets an empty 304.
  let version = 0;
  const changed = () => void version++;

  // --- the status cache: collected only when a page asks for it ---
  // Nothing polls the boxes on its own: a read of /api/state starts a refresh
  // when the report is older than STATUS_EVERY_MS or a job has run since, so
  // with no page open no ssh happens. At most one refresh runs at a time.
  let status: StatusState = { report: null, refreshing: false };
  let collectedAt = 0; // last refresh end, success or not: a failure waits too
  let stale = true;
  const setStatus = (next: StatusState) => {
    status = next;
    changed();
  };
  let refreshing: Promise<void> | null = null;
  const refreshStatus = (): Promise<void> => {
    refreshing ??= (async () => {
      setStatus({ ...status, refreshing: true });
      try {
        // Its progress lines are for a terminal; here they go nowhere.
        const report = await withSink({ interactive: false, write: () => {} }, () =>
          runInProcess("status", {}),
        );
        setStatus({ report: report as StatusReport, refreshing: false });
      } catch (e) {
        setStatus({ ...status, error: message(e), refreshing: false });
      } finally {
        collected();
        refreshing = null;
      }
    })();
    return refreshing;
  };
  const collected = () => {
    collectedAt = Date.now();
    stale = false;
    setStatus({ ...status, nextAt: new Date(collectedAt + STATUS_EVERY_MS).toISOString() });
  };
  const refreshIfStale = () => {
    if (stale || Date.now() - collectedAt > STATUS_EVERY_MS) void refreshStatus();
  };

  function start(def: AnyCommand, input: Record<string, unknown>): Job {
    const job: Job = {
      id: crypto.randomUUID().slice(0, 8),
      command: commandPath(def),
      input,
      state: "queued",
      startedAt: new Date().toISOString(),
      log: [],
    };
    jobs.set(job.id, job);
    for (const old of [...jobs.keys()].slice(0, Math.max(0, jobs.size - KEEP_JOBS))) {
      if (ended(jobs.get(old)!)) jobs.delete(old);
    }
    queue.push(() => execute(def, job));
    if (!current) queue.shift()!();
    changed();
    return job;
  }

  function execute(def: AnyCommand, job: Job): void {
    current = job;
    job.state = "running";
    job.startedAt = new Date().toISOString();
    changed();
    console.log(`job ${job.id}: ${job.command} ${JSON.stringify(job.input)}`);
    const write = (stream: Stream, text: string) => {
      const entry = { t: Date.now(), stream, text };
      job.log.push(entry);
      emit(job.id, { type: "log", entry });
    };
    withSink({ interactive: false, write }, () => runInProcess(job.command, job.input))
      .then(
        (result: Result) => {
          job.result = result;
          job.state = result.ok ? "ok" : "failed";
          if (def.name[0] === "status") {
            setStatus({ report: result as StatusReport, refreshing: false });
            collected();
          }
        },
        (e: unknown) => {
          job.state = "error";
          job.error = message(e);
          write("err", `fleet: ${job.error}\n`);
          if (!(e instanceof InventoryError)) console.error(e);
        },
      )
      .finally(() => {
        job.endedAt = new Date().toISOString();
        current = null;
        console.log(`job ${job.id}: ${job.state}`);
        emit(job.id, { type: "end", job: summary(job) });
        // The boxes may have changed: the next read of the state refreshes.
        if (def.name[0] !== "status") {
          stale = true;
          status = { ...status, nextAt: new Date().toISOString() };
        }
        changed();
        queue.shift()?.();
      });
  }

  function whenEnded(job: Job): Promise<void> {
    return new Promise((resolve) => {
      if (ended(job)) return resolve();
      follow(job.id, (e, stop) => {
        if (e.type !== "end") return;
        stop();
        resolve();
      });
    });
  }

  // Calls fn on every event of the job until stopped.
  function follow(id: string, fn: (e: JobEvent, stop: () => void) => void): () => void {
    let set = subscribers.get(id);
    if (!set) subscribers.set(id, (set = new Set()));
    const on = (e: JobEvent) => fn(e, stop);
    const stop = () => {
      set.delete(on);
      if (set.size === 0) subscribers.delete(id);
    };
    set.add(on);
    return stop;
  }

  // Replays what the job already printed, then follows it to its end.
  function events(job: Job, req: Request): Response {
    let cleanup = () => {};
    const stream = new ReadableStream<string>({
      start(ctl) {
        const send = (e: JobEvent) =>
          ctl.enqueue(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
        for (const entry of job.log) send({ type: "log", entry });
        if (ended(job)) {
          send({ type: "end", job: summary(job) });
          ctl.close();
          return;
        }
        const ping = setInterval(() => ctl.enqueue(": ping\n\n"), 15_000);
        const stop = follow(job.id, (e) => {
          send(e);
          if (e.type === "end") {
            cleanup();
            ctl.close();
          }
        });
        cleanup = () => {
          clearInterval(ping);
          stop();
        };
        req.signal.addEventListener("abort", () => cleanup());
      },
      cancel() {
        cleanup();
      },
    });
    return new Response(stream, {
      headers: { "content-type": "text/event-stream", "cache-control": "no-store" },
    });
  }

  // Every /api route goes through here: 401 without a valid token, 403 when
  // the token may not run the command the route is about. `about` answers null
  // for what only full access may see, such as the store with every job in it.
  type Handler<R> = (req: R, server: Bun.Server<undefined>) => Response | Promise<Response>;
  const guard =
    <R extends Request>(about: (req: R, may: Grant) => boolean, handle: Handler<R>): Handler<R> =>
    (req, server) => {
      const may = authenticate(req);
      if (!may)
        return Response.json(
          { error: "a valid bearer token is required" },
          { status: 401, headers: { "www-authenticate": "Bearer" } },
        );
      return about(req, may)
        ? handle(req, server)
        : Response.json({ error: "this token does not allow that" }, { status: 403 });
    };
  const flag = (req: Request, name: string) => new URL(req.url).searchParams.get(name) === "1";
  const view = (req: Request, job: Job) => (flag(req, "detail") ? job : summary(job));
  const full = (_req: Request, may: Grant) => may(null);
  const runPath = (req: Request) => new URL(req.url).pathname.slice("/api/run/".length);
  const ownJob = (req: Bun.BunRequest<"/api/jobs/:id">, may: Grant) =>
    may(jobs.get(req.params.id)?.command ?? null);

  // A busy port is a plain error, not a stack trace.
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      hostname,
      port,
      idleTimeout: 60,
      routes: {
        "/api/commands": {
          GET: guard(
            () => true,
            () =>
              Response.json(
                api.map((c): CommandInfo => ({
                  path: commandPath(c),
                  name: c.name,
                  description: c.description,
                  args: c.args ?? [],
                  schema: z.toJSONSchema(c.input, { io: "input" }) as InputSchema,
                })),
              ),
          ),
        },
        "/api/run/*": {
          POST: guard(
            (req, may) => may(runPath(req)),
            async (req, server) => {
              const path = runPath(req);
              const def = byPath.get(path);
              if (!def) return Response.json({ error: `no command '${path}'` }, { status: 404 });
              const text = await req.text();
              let body: unknown;
              try {
                body = text ? JSON.parse(text) : {};
              } catch {
                return Response.json({ error: "body is not JSON" }, { status: 400 });
              }
              const parsed = def.input.safeParse(body);
              if (!parsed.success) {
                return Response.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
              }
              const job = start(def, parsed.data);
              if (flag(req, "async")) return Response.json(summary(job), { status: 202 });
              server.timeout(req, 0);
              await whenEnded(job);
              // An error status, so that `curl --fail` fails when the job does.
              return Response.json(view(req, job), { status: job.state === "ok" ? 200 : 500 });
            },
          ),
        },
        "/api/state": {
          GET: guard(full, (req) => {
            refreshIfStale();
            const etag = `"${version}"`;
            if (req.headers.get("if-none-match") === etag)
              return new Response(null, { status: 304, headers: { etag } });
            const state: ServerState = {
              jobs: [...jobs.values()].reverse().map(summary),
              running: current?.id ?? null,
              status,
            };
            return Response.json(state, { headers: { etag, "cache-control": "no-cache" } });
          }),
        },
        "/api/jobs/:id": {
          GET: guard(ownJob, (req) => {
            const job = jobs.get(req.params.id);
            return job
              ? Response.json(view(req, job))
              : Response.json({ error: "no such job" }, { status: 404 });
          }),
        },
        "/api/jobs/:id/events": {
          GET: guard(ownJob, (req) => {
            const job = jobs.get(req.params.id);
            return job
              ? events(job, req)
              : Response.json({ error: "no such job" }, { status: 404 });
          }),
        },
        // Starts a refresh and answers at once; /api/state shows it running.
        "/api/status/refresh": {
          POST: guard(full, () => {
            void refreshStatus();
            return new Response(null, { status: 202 });
          }),
        },
      },
      fetch(req) {
        const path = new URL(req.url).pathname;
        if (path.startsWith("/api/")) return Response.json({ error: "not found" }, { status: 404 });
        // Vite puts content-hashed files under /assets/, so they never change;
        // everything else keeps its name across builds and must be revalidated
        // ("Webmanifest and PWA", Notes). A missing hashed file is a 404, not
        // the page.
        const hashed = path.startsWith("/assets/");
        const asset = assets.get(path) ?? (hashed ? undefined : assets.get("/index.html")!);
        if (!asset) return new Response("not found", { status: 404 });
        const cache = hashed ? "public, max-age=31536000, immutable" : "no-cache";
        return new Response(asset, {
          headers: { "content-type": asset.type, "cache-control": cache },
        });
      },
    });
  } catch (e) {
    throw new InventoryError(`serve: cannot listen on ${listen}: ${message(e)}`);
  }
  console.log(`fleet serve: http://${server.hostname}:${server.port} (${api.length} commands)`);
  // Keep the process (and its jobs) alive until it is stopped.
  await new Promise(() => {});
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
