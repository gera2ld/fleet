// `fleet update`: bring the center itself up to date — the setup checkout, the
// engine commit it records and their dependencies. It touches no server.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { InventoryError, ROOT } from "./inv";
import { sh } from "./out";

async function must(cmd: string[]): Promise<void> {
  if ((await sh(cmd)) !== 0) throw new InventoryError(`update: \`${cmd.join(" ")}\` failed`);
}

export async function update(): Promise<{ ok: boolean }> {
  await must(["git", "-C", ROOT, "pull", "--ff-only"]);
  await must(["git", "-C", ROOT, "submodule", "update", "--init", "--recursive"]);
  if (existsSync(join(ROOT, "bun.lock")))
    await must([process.execPath, "install", "--frozen-lockfile", "--cwd", ROOT]);
  return { ok: true };
}
