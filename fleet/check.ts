// `fleet check`: can this machine use everything the setup declares? The names
// have to line up (as in `secret check`), and every vault entry and encrypted
// env file has to open with the keys here. Prints names, never values.
import { existsSync, readdirSync } from "node:fs";
import { loadEnv } from "../shared/load-env";
import { ENV_DIR } from "./paths";
import { readSecret } from "./prepare";
import { secretList } from "./secrets";

export type CheckRow = { kind: "secret" | "env"; name: string; problem: string };
export type CheckReport = { ok: boolean; secrets: number; envs: number; problems: CheckRow[] };

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function check(): Promise<CheckReport> {
  const problems: CheckRow[] = [];

  const { rows, vault } = await secretList();
  for (const { secret: name, missing, unused } of rows) {
    if (missing) {
      problems.push({ kind: "secret", name, problem: "missing from the vault" });
      continue;
    }
    if (unused) problems.push({ kind: "secret", name, problem: "unused" });
    try {
      await readSecret(name);
    } catch {
      // The provider has already said why on stderr.
      problems.push({ kind: "secret", name, problem: "not readable" });
    }
  }

  const envs = existsSync(ENV_DIR)
    ? readdirSync(ENV_DIR)
        .filter((f) => f.endsWith(".env.enc"))
        .sort()
    : [];
  if (envs.length > 0) {
    const key = await readSecret("FLEET_ENCRYPTION_KEY").catch(() => undefined);
    for (const name of envs) {
      try {
        if (key === undefined) throw new Error("FLEET_ENCRYPTION_KEY is not readable");
        const env = await loadEnv([name], { key, dir: ENV_DIR });
        if (Object.keys(env).length === 0) throw new Error("holds no variables");
      } catch (e) {
        problems.push({ kind: "env", name, problem: reason(e) });
      }
    }
  }

  return { ok: problems.length === 0, secrets: vault, envs: envs.length, problems };
}

export function printCheck(r: CheckReport): void {
  if (r.problems.length > 0) console.table(r.problems);
  console.log(
    `checked ${r.secrets} vault secret(s) and ${r.envs} env file(s): ` +
      (r.ok ? "all good" : `${r.problems.length} problem(s)`),
  );
}
