// Where a command's output goes. With no sink — a plain CLI run — console and
// child stdio go straight to the terminal, as they always have. A served job,
// or a CLI run with --json, runs inside a sink, which receives the same output
// as text chunks; the command's return value is then the only thing that
// reaches stdout as JSON.
import { AsyncLocalStorage } from "node:async_hooks";
import { formatWithOptions } from "node:util";
import type { BunFile } from "bun";

export type Stream = "out" | "err";
// interactive: a terminal is behind this run, so a command may prompt.
export type Sink = { write(stream: Stream, text: string): void; interactive: boolean };

const als = new AsyncLocalStorage<Sink>();

export function currentSink(): Sink | undefined {
  return als.getStore();
}

export function withSink<T>(sink: Sink, fn: () => Promise<T>): Promise<T> {
  return als.run(sink, fn);
}

// True when the run may ask the person at the terminal for something.
export function canPrompt(): boolean {
  const sink = als.getStore();
  return (sink ? sink.interactive : true) && process.stdin.isTTY === true;
}

// console.* inside a sink lands in it, which covers engine messages and a
// service hook's own prints alike. Outside a sink the originals run untouched.
let routed = false;
export function routeConsole(): void {
  if (routed) return;
  routed = true;
  const wrap =
    (stream: Stream, orig: (...a: unknown[]) => void) =>
    (...args: unknown[]) => {
      const sink = als.getStore();
      if (!sink) return orig(...args);
      sink.write(stream, formatWithOptions({ colors: false }, ...args) + "\n");
    };
  console.log = wrap("out", console.log.bind(console));
  console.info = wrap("out", console.info.bind(console));
  console.warn = wrap("err", console.warn.bind(console));
  console.error = wrap("err", console.error.bind(console));
  const table = console.table.bind(console);
  console.table = (data: unknown, props?: string[]) => {
    const sink = als.getStore();
    if (!sink) return table(data, props);
    sink.write("out", Bun.inspect.table(data as object, props, { colors: false }) + "\n");
  };
}

export type Stdin = "ignore" | Blob | BunFile | Uint8Array | ReadableStream<Uint8Array>;

export type SpawnOpts = {
  stdin?: Stdin;
  // pipe: the caller reads proc.stdout; ignore: dropped. Default: routed.
  stdout?: "pipe" | "ignore";
  // Drop stdout and stderr both (probes whose output means nothing).
  quiet?: boolean;
  env?: Record<string, string | undefined>;
  // Opens an IPC channel; called with every message the child sends.
  ipc?: (message: unknown) => void;
};

// A child process whose stdout and stderr follow the sink: inherited on a
// plain run, streamed into the sink inside one. `exited` resolves once the
// process has exited and its routed output has been delivered.
export function spawn(cmd: string[], opts: SpawnOpts = {}) {
  const sink = als.getStore();
  const routedIo: "ignore" | "pipe" | "inherit" = opts.quiet ? "ignore" : sink ? "pipe" : "inherit";
  const proc = Bun.spawn(cmd, {
    stdin: opts.stdin ?? "ignore",
    stdout: opts.quiet ? "ignore" : (opts.stdout ?? routedIo),
    stderr: routedIo,
    env: opts.env,
    ipc: opts.ipc,
  });
  const pumps: Promise<void>[] = [];
  if (sink && routedIo === "pipe") {
    if (!opts.stdout) pumps.push(pump(proc.stdout as ReadableStream<Uint8Array>, "out", sink));
    pumps.push(pump(proc.stderr as ReadableStream<Uint8Array>, "err", sink));
  }
  const exited = (async () => {
    const code = await proc.exited;
    await Promise.all(pumps);
    return code;
  })();
  return { proc, exited };
}

// Exit code only.
export function sh(cmd: string[], opts: SpawnOpts = {}): Promise<number> {
  return spawn(cmd, opts).exited;
}

async function pump(stream: ReadableStream<Uint8Array>, which: Stream, sink: Sink) {
  const dec = new TextDecoder();
  for await (const chunk of stream) {
    const text = dec.decode(chunk, { stream: true });
    if (text) sink.write(which, text);
  }
  const rest = dec.decode();
  if (rest) sink.write(which, rest);
}
