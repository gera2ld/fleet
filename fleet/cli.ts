// CLI dispatch: argv -> command modules. Exit codes are set by the commands.
import { Command, CommanderError } from "commander";
import { z } from "zod";
import { InventoryError } from "./inv";
import { envTool, resticRestore } from "./backup";
import { pgRestore } from "./postgres";
import { exec } from "./up";
import { volumeDownload, volumeRun, volumeSqliteDump, volumeUpload } from "./volume";
import { secretEdit, secretShow } from "./secret";
import { addToCli } from "./command";
import { commands } from "./commands";
import { routeConsole } from "./out";
import { serve } from "./serve";

function build(): { program: Command; diag: () => string } {
  // Buffer what commander writes so main() can pick the stream and exit code.
  let diag = "";
  const program = new Command()
    .name("fleet")
    .description("docker compose fleet control plane")
    .exitOverride()
    .configureOutput({
      writeOut: (str) => {
        diag += str;
      },
      writeErr: (str) => {
        diag += str;
      },
    });

  // The groups first, so registry verbs and hand-written ones share them.
  const volumeCmd = program
    .command("volume")
    .description("ad-hoc access to a named volume via a helper container at /v");
  const secretCmd = program
    .command("secret")
    .description("vault usage report, plus decrypt/re-encrypt repo .enc files");

  // Every command with a JSON result comes from the shared registry.
  for (const def of commands) addToCli(program, def);

  program
    .command("serve")
    .description("web dashboard and HTTP API over the same commands")
    .option(
      "--listen <addr>",
      "host:port or socket path to bind (whoever reaches it can run every command)",
      "127.0.0.1:7070",
    )
    .action(async (opts: { listen: string }) => {
      await serve(opts.listen);
    });

  // These hand their tail to another command, so `--` is the boundary: everything
  // after it passes as-is, options before it stay ours.
  program
    .command("exec")
    .description("one-off command in a running container (stdio passthrough)")
    .argument("<service[:key]>", "compose service, or project when the project has one running")
    .argument("<host>")
    .argument("<cmd...>", "use -- before the command if it takes flags")
    .action(async (svcArg: string, host: string, cmd: string[]) => {
      const [svc = "", ...keyParts] = svcArg.split(":");
      if (keyParts.length > 1) {
        throw new InventoryError(`fleet.ts exec: too many ':' in '${svcArg}'`);
      }
      await exec(svc, keyParts[0] ?? "", host, cmd);
    });

  volumeCmd
    .command("run")
    .description("run a command with the volume mounted at /v")
    .argument("<volume>")
    .argument("<host>")
    .argument("<cmd...>", "use -- before it if the command takes flags")
    .action(volumeRun);
  volumeCmd
    .command("download")
    .description("stream a file out of the volume to stdout")
    .argument("<volume>")
    .argument("<host>")
    .argument("<path>", "volume-root-relative")
    .action(volumeDownload);
  volumeCmd
    .command("upload")
    .description("stream a file from stdin into the volume (creates the volume if absent)")
    .argument("<volume>")
    .argument("<host>")
    .argument("<path>", "volume-root-relative")
    .action(volumeUpload);
  volumeCmd
    .command("sqlite-dump")
    .description("online sqlite snapshot to stdout (safe while the service runs)")
    .argument("<volume>")
    .argument("<host>")
    .argument("<path>", "db path inside the volume")
    .action(volumeSqliteDump);
  volumeCmd
    .command("restic-restore")
    .description("restore a volume's declared backup set (the service must be stopped)")
    .argument("<volume>")
    .argument("<host>")
    .argument("[snapshot]", "default is the volume's latest, from any host")
    .action(resticRestore);

  secretCmd
    .command("edit")
    .description("decrypt to a temp file, open $EDITOR, re-encrypt on save")
    .argument("<path>", "repo-relative .enc file")
    .action(secretEdit);
  secretCmd
    .command("show")
    .description("decrypt a .enc file to stdout")
    .argument("<path>", "repo-relative .enc file")
    .action(secretShow);

  // Reaches no volume (postgres_data is compose-managed), so it has no volume
  // verb to live under.
  program
    .command("pg-restore")
    .description("replay a pg_dumpall file into a FRESH EMPTY cluster")
    .argument("<file>", "a .sql dump, e.g. from a backup or a restic restore")
    .argument("<host>")
    .action(pgRestore);

  program
    .command("env")
    .description("run an arbitrary command with values from encrypted env files")
    .argument("<files-and-command...>", "repo-relative .env.enc paths, --, command and args")
    .action(async (args: string[]) => {
      await envTool(args);
    });

  return { program, diag: () => diag };
}

export async function main() {
  routeConsole();
  const { program, diag } = build();
  try {
    await program.parseAsync(process.argv);
  } catch (e) {
    if (e instanceof InventoryError) {
      console.error(`fleet: ${e.message}`);
      process.exit(1);
    }
    if (e instanceof z.ZodError) {
      console.error(`fleet: ${z.prettifyError(e)}`);
      process.exit(1);
    }
    if (e instanceof CommanderError) {
      // --help/--version: commander already composed the text, just emit it.
      if (e.exitCode === 0) {
        process.stdout.write(diag());
        process.exit(0);
      }
      // Bare invocation: commander asks for help rather than naming a verb.
      if (e.code === "commander.help") {
        process.stderr.write(diag());
        process.exit(1);
      }
      console.error(`fleet: ${e.message.replace(/^error: /, "")}`);
      process.exit(1);
    }
    throw e;
  }
}
