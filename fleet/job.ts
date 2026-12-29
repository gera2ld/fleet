// One served command in a process of its own, so it runs the engine, the hooks
// and the config that are on disk now, not the ones `serve` started with (an
// `update` may have replaced them). The command arrives as JSON on stdin,
// output leaves on stdout/stderr, and the outcome goes back over IPC.
import { fileURLToPath } from "node:url";
import { commandPath, type Result } from "./command";
import { InventoryError, ROOT } from "./inv";
import { routeConsole, spawn, withSink } from "./out";

type Outcome = { result: Result } | { error: string };

// The parent's side. Output follows the caller's sink.
export async function runInProcess(
  command: string,
  input: Record<string, unknown>,
): Promise<Result> {
  let outcome: Outcome | undefined;
  const { exited } = spawn([process.execPath, fileURLToPath(import.meta.url)], {
    stdin: new Blob([JSON.stringify({ command, input })]),
    env: { ...process.env, FLEET_ROOT: ROOT },
    ipc: (message) => (outcome = message as Outcome),
  });
  const code = await exited;
  if (!outcome) throw new InventoryError(`${command}: exited with ${code} and no result`);
  if ("error" in outcome) throw new InventoryError(outcome.error);
  return outcome.result;
}

async function child(): Promise<Outcome> {
  const { command, input } = await Bun.stdin.json();
  // Imported here: only the child needs the commands, and serve has its own.
  const { commands } = await import("./commands");
  const def = commands.find((c) => commandPath(c) === command);
  if (!def) return { error: `no command '${command}'` };
  routeConsole();
  const write = (stream: "out" | "err", text: string) =>
    void (stream === "out" ? process.stdout : process.stderr).write(text);
  try {
    return {
      result: await withSink({ interactive: false, write }, () => def.run(def.input.parse(input))),
    };
  } catch (e) {
    if (!(e instanceof InventoryError)) console.error(e);
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

if (import.meta.main) {
  process.send!(await child());
  process.disconnect?.();
}
