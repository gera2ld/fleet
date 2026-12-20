// `fleet serve`: the dashboard and an HTTP API over the same command registry
// the CLI uses. There is no auth — bind it where only you can reach it. A run
// is a job: POST returns its id at once, the output streams over SSE, and the
// result is the command's JSON. Jobs live in memory and go with the process.
import { join } from "node:path";
import { z } from "zod";
import { commands } from "./commands";
import { commandPath, type AnyCommand, type Result } from "./command";
import { InventoryError } from "./inv";
import { SCRIPTS } from "./paths";
import { withSink, type Stream } from "./out";
import { collectStatus, type StatusReport } from "./status";

// The wire types, shared with the dashboard (web/src/api.ts imports them).
export type LogEntry = { t: number; stream: Stream; text: string };
export type JobState = "running" | "ok" | "failed" | "error";
export type Job = {
  id: string;
  command: string; // registry path, e.g. "up" or "secret/check"
  input: Record<string, unknown>;
  state: JobState;
  startedAt: string;
  endedAt?: string;
  result?: Result;
  error?: string;
  log: LogEntry[];
};
export type JobEvent = { type: "log"; entry: LogEntry } | { type: "end"; job: JobSummary };
export type JobSummary = Omit<Job, "log">;
export type StatusState = { report: StatusReport | null; error?: string; refreshing: boolean };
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
  const assets = await buildWeb();
  const api = commands.filter((c) => c.api !== false);
  const byPath = new Map(api.map((c) => [commandPath(c), c]));

  const jobs = new Map<string, Job>(); // insertion order = start order
  const subscribers = new Map<string, Set<(e: JobEvent) => void>>();
  const locks = new Map<string, string>(); // lock key -> job id
  const emit = (id: string, e: JobEvent) => {
    for (const fn of subscribers.get(id) ?? []) fn(e);
  };

  // --- the status cache: refreshed on a timer and after every job ---
  let status: StatusState = {
    report: null,
    refreshing: false,
  };
  let refreshing: Promise<void> | null = null;
  const refreshStatus = (): Promise<void> => {
    refreshing ??= (async () => {
      status = { ...status, refreshing: true };
      try {
        // Its progress lines are for a terminal; here they go nowhere.
        const report = await withSink({ interactive: false, write: () => {} }, () =>
          collectStatus([]),
        );
        status = { report, refreshing: false };
      } catch (e) {
        status = { ...status, error: message(e), refreshing: false };
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  };
  void refreshStatus();
  setInterval(() => void refreshStatus(), STATUS_EVERY_MS);

  function start(def: AnyCommand, input: Record<string, unknown>): Job | { busy: Job } {
    const key = def.lock?.(input);
    const holder = key ? locks.get(key) : undefined;
    if (holder) return { busy: jobs.get(holder)! };
    const job: Job = {
      id: crypto.randomUUID().slice(0, 8),
      command: commandPath(def),
      input,
      state: "running",
      startedAt: new Date().toISOString(),
      log: [],
    };
    jobs.set(job.id, job);
    for (const old of [...jobs.keys()].slice(0, Math.max(0, jobs.size - KEEP_JOBS))) {
      if (jobs.get(old)?.state !== "running") jobs.delete(old);
    }
    if (key) locks.set(key, job.id);
    console.log(`job ${job.id}: ${job.command} ${JSON.stringify(input)}`);
    const write = (stream: Stream, text: string) => {
      const entry = { t: Date.now(), stream, text };
      job.log.push(entry);
      emit(job.id, { type: "log", entry });
    };
    withSink({ interactive: false, write }, () => def.run(input))
      .then(
        (result: Result) => {
          job.result = result;
          job.state = result.ok ? "ok" : "failed";
          if (def.name[0] === "status")
            status = { report: result as StatusReport, refreshing: false };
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
        if (key) locks.delete(key);
        console.log(`job ${job.id}: ${job.state}`);
        emit(job.id, { type: "end", job: summary(job) });
        if (def.name[0] !== "status") void refreshStatus();
      });
    return job;
  }

  // Replays what the job already printed, then follows it to its end.
  function events(job: Job, req: Request): Response {
    let cleanup = () => {};
    const stream = new ReadableStream<string>({
      start(ctl) {
        const send = (e: JobEvent) =>
          ctl.enqueue(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
        for (const entry of job.log) send({ type: "log", entry });
        if (job.state !== "running") {
          send({ type: "end", job: summary(job) });
          ctl.close();
          return;
        }
        const fn = (e: JobEvent) => {
          send(e);
          if (e.type === "end") {
            cleanup();
            ctl.close();
          }
        };
        const ping = setInterval(() => ctl.enqueue(": ping\n\n"), 15_000);
        let set = subscribers.get(job.id);
        if (!set) subscribers.set(job.id, (set = new Set()));
        set.add(fn);
        cleanup = () => {
          clearInterval(ping);
          set.delete(fn);
          if (set.size === 0) subscribers.delete(job.id);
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

  const server = Bun.serve({
    hostname,
    port,
    idleTimeout: 60,
    routes: {
      "/api/commands": {
        GET: () =>
          Response.json(
            api.map((c): CommandInfo => ({
              path: commandPath(c),
              name: c.name,
              description: c.description,
              args: c.args ?? [],
              schema: z.toJSONSchema(c.input, { io: "input" }) as InputSchema,
            })),
          ),
      },
      "/api/run/*": {
        POST: async (req) => {
          const path = new URL(req.url).pathname.slice("/api/run/".length);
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
          if ("busy" in job) {
            return Response.json(
              {
                error: `busy: job ${job.busy.id} (${job.busy.command}) holds this lock`,
                job: summary(job.busy),
              },
              { status: 409 },
            );
          }
          return Response.json(summary(job), { status: 202 });
        },
      },
      "/api/jobs": { GET: () => Response.json([...jobs.values()].reverse().map(summary)) },
      "/api/jobs/:id": {
        GET: (req) => {
          const job = jobs.get(req.params.id);
          return job
            ? Response.json(job)
            : Response.json({ error: "no such job" }, { status: 404 });
        },
      },
      "/api/jobs/:id/events": {
        GET: (req) => {
          const job = jobs.get(req.params.id);
          return job ? events(job, req) : Response.json({ error: "no such job" }, { status: 404 });
        },
      },
      "/api/status": { GET: () => Response.json(status) },
      "/api/status/refresh": {
        POST: async () => {
          await refreshStatus();
          return Response.json(status);
        },
      },
    },
    fetch(req) {
      const path = new URL(req.url).pathname;
      if (path.startsWith("/api/")) return Response.json({ error: "not found" }, { status: 404 });
      const asset = assets.get(path) ?? assets.get("/index.html")!;
      return new Response(asset, { headers: { "content-type": asset.type } });
    },
  });
  console.log(`fleet serve: http://${server.hostname}:${server.port} (${api.length} commands)`);
  // Keep the process (and its jobs) alive until it is stopped.
  await new Promise(() => {});
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
