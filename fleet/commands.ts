// Every command with a JSON result: the CLI and `serve` both build from this
// list. Commands whose job is a byte stream or a terminal (exec, the volume
// stream verbs, secret edit/show, env, pg-restore) stay hand-written in cli.ts.
import { z } from "zod";
import { defineCommand, type AnyCommand } from "./command";
import { render } from "./render";
import { up, restart, pushVolumes, down, setupVolumes } from "./up";
import { dumpBackup, resticBackup } from "./backup";
import { prepareService } from "./prepare";
import { collectStatus, printStatus } from "./status";
import { setup } from "./host";
import { update } from "./update";
import { check, printCheck } from "./check";
import { printSecrets, secretCheck, secretList } from "./secrets";

const service = z.string().describe("service name");
const hosts = z.array(z.string()).default([]).describe("defaults to the service's own scope");

// The per-host lifecycle verbs share one shape.
const svcInput = z.object({ service, hosts });

export const commands: AnyCommand[] = [
  defineCommand({
    name: ["status"],
    description: "deployment, disk and reboot state of every host",
    input: z.object({
      hosts: z.array(z.string()).default([]).describe("defaults to every inventory server"),
    }),
    args: ["hosts"],
    run: (i) => collectStatus(i.hosts),
    print: printStatus,
  }),
  defineCommand({
    name: ["check"],
    description: "can this machine read every vault secret and env file? (fails on any problem)",
    input: z.object({}),
    run: () => check(),
    print: printCheck,
  }),
  defineCommand({
    name: ["render"],
    description: "render a service's files into _tmp/<host>/<svc>/ (touches no box)",
    input: svcInput,
    args: ["service", "hosts"],
    run: async (i) => {
      const { names, push } = await render(i.service, i.hosts);
      return { ok: true, hosts: names, push: Object.fromEntries(push) };
    },
  }),
  defineCommand({
    name: ["up"],
    description: "render, push generated files, pull and `compose up -d`",
    input: svcInput.extend({
      forceRecreate: z
        .boolean()
        .optional()
        .describe("recreate the containers even if the config is unchanged"),
      removeOrphans: z
        .boolean()
        .optional()
        .describe("remove containers of services no longer in the compose file"),
    }),
    args: ["service", "hosts"],
    run: (i) => up(i.service, i.hosts, i),
  }),
  defineCommand({
    name: ["update"],
    description: "update this checkout and its engine (touches no box)",
    input: z.object({}),
    run: () => update(),
  }),
  defineCommand({
    name: ["restart"],
    description: "bounce the running containers (no pull, no recreate)",
    input: svcInput,
    args: ["service", "hosts"],
    run: (i) => restart(i.service, i.hosts),
  }),
  defineCommand({
    name: ["push-volumes"],
    description: "overwrite the volumes' declared config files (follow with up --force-recreate)",
    input: svcInput,
    args: ["service", "hosts"],
    run: (i) => pushVolumes(i.service, i.hosts),
  }),
  defineCommand({
    name: ["down"],
    description: "stop and remove the deployment (networks and volumes stay)",
    input: svcInput.extend({
      removeOrphans: z
        .boolean()
        .optional()
        .describe("also remove containers of services no longer in the compose file"),
    }),
    args: ["service", "hosts"],
    run: (i) => down(i.service, i.hosts, i),
  }),
  defineCommand({
    name: ["setup-volumes"],
    description: "create missing volumes and seed empty ones (never touches seeded data)",
    input: svcInput,
    args: ["service", "hosts"],
    run: (i) => setupVolumes(i.service, i.hosts),
  }),
  defineCommand({
    name: ["dump-backup"],
    description: "snapshot the service's declared database dumps to restic",
    input: svcInput,
    args: ["service", "hosts"],
    run: (i) => dumpBackup(i.service, i.hosts),
  }),
  // Deploy runs this with no force, so only a human can change a committed value.
  defineCommand({
    name: ["prepare"],
    description: "derive a service's committed env from the vault (validates what is committed)",
    input: z.object({
      service,
      force: z.boolean().optional().describe("regenerate, replacing the committed values"),
    }),
    args: ["service"],
    run: async (i) => {
      await prepareService(i.service, { force: i.force });
      return { ok: true };
    },
  }),
  defineCommand({
    name: ["setup"],
    description: "converge host units: docker networks, then host/host.yaml's units",
    input: z.object({
      hosts: z
        .array(z.string())
        .default([])
        .describe("defaults to every inventory server; narrows each unit's scope"),
      only: z.string().optional().describe("comma-separated unit names (built-in: networks)"),
      check: z.boolean().optional().describe("report drift and change nothing (fails on drift)"),
      renderOnly: z
        .boolean()
        .optional()
        .describe("write the scripts to _tmp/<host>/_host/ and touch no box"),
    }),
    args: ["hosts"],
    run: (i) => setup(i.hosts, i),
  }),
  defineCommand({
    name: ["volume", "restic-backup"],
    description: "snapshot a volume's declared backup set to the restic repository",
    input: z.object({ volume: z.string(), host: z.string() }),
    args: ["volume", "host"],
    run: (i) => resticBackup(i.volume, i.host),
  }),
  defineCommand({
    name: ["secret", "list"],
    description: "every vault secret with the projects that use it",
    input: z.object({}),
    run: () => secretList(),
    print: printSecrets,
  }),
  defineCommand({
    name: ["secret", "check"],
    description: "missing / unused vault secrets (fails on drift)",
    input: z.object({}),
    run: () => secretCheck(),
    print: printSecrets,
  }),
];
