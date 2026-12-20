// What a service row or cell offers: each entry is one registry command with
// fixed flags. confirm marks the ones that take something away.
export type Action = {
  value: string;
  label: string;
  command: string;
  flags?: Record<string, boolean>;
  confirm?: string;
};

export const SERVICE_ACTIONS: Action[] = [
  { value: "up", label: "Up", command: "up" },
  { value: "recreate", label: "Up, force recreate", command: "up", flags: { forceRecreate: true } },
  { value: "restart", label: "Restart", command: "restart" },
  { value: "render", label: "Render", command: "render" },
  { value: "setup-volumes", label: "Set up volumes", command: "setup-volumes" },
  {
    value: "push-volumes",
    label: "Push volumes",
    command: "push-volumes",
    confirm: "Overwrites the volumes' declared config files. Follow with a force recreate.",
  },
  {
    value: "down",
    label: "Down",
    command: "down",
    confirm: "Stops and removes the containers. Networks and volumes stay.",
  },
];
