// What a service row or cell offers. Each entry is one registry command and
// the input it gets; confirm marks the ones that take something away.
import type { StatusReport } from "./api";

export type Action = {
  value: string;
  label: string;
  command: string;
  input: Record<string, unknown>;
  confirm?: string;
};

type Service = StatusReport["services"][number];

// hosts empty: the row, i.e. the service's own scope; one host: a cell.
export function serviceActions(s: Service, hosts: string[]): Action[] {
  const on = { service: s.name, hosts };
  const actions: Action[] = [
    { value: "up", label: "Up", command: "up", input: on },
    {
      value: "recreate",
      label: "Up, force recreate",
      command: "up",
      input: { ...on, forceRecreate: true },
    },
    { value: "restart", label: "Restart", command: "restart", input: on },
    { value: "render", label: "Render", command: "render", input: on },
    { value: "setup-volumes", label: "Set up volumes", command: "setup-volumes", input: on },
  ];
  // prepare runs on the center and takes no host, so only the row offers it.
  if (s.prepare && hosts.length === 0) {
    actions.push({
      value: "prepare",
      label: "Prepare (verify)",
      command: "prepare",
      input: { service: s.name },
    });
  }
  if (s.dumps) {
    actions.push({
      value: "dump-backup",
      label: "Back up dumps",
      command: "dump-backup",
      input: on,
    });
  }
  // A volume backup runs on one box, so only a cell offers it.
  if (hosts.length === 1) {
    for (const volume of s.backupVolumes) {
      actions.push({
        value: `restic-backup:${volume}`,
        label: `Back up ${volume}`,
        command: "volume/restic-backup",
        input: { volume, host: hosts[0] },
      });
    }
  }
  actions.push({
    value: "push-volumes",
    label: "Push volumes",
    command: "push-volumes",
    input: on,
    confirm: "Overwrites the volumes' declared config files. Follow with a force recreate.",
  });
  if (s.prepare && hosts.length === 0) {
    actions.push({
      value: "prepare-force",
      label: "Prepare, regenerate",
      command: "prepare",
      input: { service: s.name, force: true },
      confirm: "Replaces the committed generated-envs.json values with freshly derived ones.",
    });
  }
  actions.push({
    value: "down",
    label: "Down",
    command: "down",
    input: on,
    confirm: "Stops and removes the containers. Networks and volumes stay.",
  });
  return actions;
}
