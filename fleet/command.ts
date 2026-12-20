// One definition per command, read by both front ends: the CLI builds its
// commander verbs from it and `serve` its HTTP routes. A command's input is a
// zod object (validated the same way from argv or from a JSON body), its
// result a JSON value with an `ok` flag; each front end renders that result its
// own way — `print` for the terminal, the dashboard for the web.
import { Command as Commander } from "commander";
import { z } from "zod";
import { withSink } from "./out";

export type Result = { ok: boolean };

export type CommandDef<S extends z.ZodObject = z.ZodObject, R extends Result = Result> = {
  // ["secret", "list"] is `fleet secret list` and POST /api/run/secret/list.
  name: string[];
  description: string;
  input: S;
  // Input keys taken positionally, in order; every other key is a --flag.
  args?: (keyof z.infer<S> & string)[];
  // false keeps it off the HTTP API (still a CLI verb).
  api?: boolean;
  // Jobs sharing a lock key never run at once in one `serve`.
  lock?(input: z.infer<S>): string | undefined;
  run(input: z.infer<S>): Promise<R>;
  // Terminal rendering of the result, after the run's own output.
  print?(result: R): void;
};

// Identity, so each definition is checked against its own input and result.
export function defineCommand<S extends z.ZodObject, R extends Result>(
  def: CommandDef<S, R>,
): CommandDef<S, R> {
  return def;
}

// The registry erases the per-command types; input is re-validated at the edge.
export type AnyCommand = CommandDef<z.ZodObject, any>;

export const commandPath = (c: AnyCommand) => c.name.join("/");

// Peel optional/default wrappers off a field, noting whether any was there.
function base(field: z.ZodType): { inner: z.ZodType; optional: boolean } {
  let inner = field;
  let optional = false;
  for (;;) {
    if (inner instanceof z.ZodOptional || inner instanceof z.ZodDefault) {
      optional = true;
      inner = inner.unwrap() as z.ZodType;
    } else return { inner, optional };
  }
}

const kebab = (s: string) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

// The parent command for a nested name, created when the CLI did not already.
function parentFor(program: Commander, path: string[]): Commander {
  let at = program;
  for (const part of path) {
    at = at.commands.find((c) => c.name() === part) ?? at.command(part);
  }
  return at;
}

export function addToCli(program: Commander, def: AnyCommand): void {
  const shape = def.input.shape as Record<string, z.ZodType>;
  const args = def.args ?? [];
  const leaf = def.name[def.name.length - 1]!;
  const cmd = parentFor(program, def.name.slice(0, -1)).command(leaf).description(def.description);
  for (const key of args) {
    const field = shape[key];
    if (!field) throw new Error(`${def.name.join(" ")}: arg '${key}' is not an input key`);
    const { inner, optional } = base(field);
    const spec = inner instanceof z.ZodArray ? `${key}...` : key;
    cmd.argument(optional ? `[${spec}]` : `<${spec}>`, field.description ?? "");
  }
  for (const [key, field] of Object.entries(shape)) {
    if (args.includes(key)) continue;
    const { inner } = base(field);
    const flag = inner instanceof z.ZodBoolean ? `--${kebab(key)}` : `--${kebab(key)} <${key}>`;
    cmd.option(flag, field.description ?? "");
  }
  cmd.option("--json", "print the result as JSON on stdout (the run's output goes to stderr)");
  cmd.action(async (...given: unknown[]) => {
    const raw: Record<string, unknown> = {};
    args.forEach((key, i) => {
      raw[key] = given[i];
    });
    const { json, ...flags } = (given[args.length] ?? {}) as Record<string, unknown>;
    Object.assign(raw, flags);
    const input = def.input.parse(raw);
    const result = json
      ? await withSink({ interactive: true, write: (_s, text) => process.stderr.write(text) }, () =>
          def.run(input),
        )
      : await def.run(input);
    if (json) process.stdout.write(JSON.stringify(result, null, 2) + "\n");
    else def.print?.(result);
    if (!result.ok) process.exitCode = 1;
  });
}
