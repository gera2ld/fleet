// A form for every command the API serves, built from its input schema: the
// same registry the CLI reads, so a new command shows up here with no UI code.
import { For, Show } from "solid-js";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "~/components/ui/card";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { commandList, run, type CommandInfo } from "./api";

function CommandForm(props: { info: CommandInfo }) {
  const values: Record<string, unknown> = {};
  const fields = () => Object.entries(props.info.schema.properties ?? {});
  const required = () => new Set(props.info.schema.required ?? []);
  const submit = () => {
    const input: Record<string, unknown> = {};
    for (const [key, spec] of fields()) {
      const v = values[key];
      if (spec.type === "array") {
        const list = String(v ?? "")
          .split(/\s+/)
          .filter(Boolean);
        if (list.length) input[key] = list;
      } else if (spec.type === "boolean") {
        if (v === true) input[key] = true;
      } else if (typeof v === "string" && v !== "") input[key] = v;
    }
    void run(props.info.path, input);
  };
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle class="font-mono text-sm">fleet {props.info.name.join(" ")}</CardTitle>
        <CardDescription>{props.info.description}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          class="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <For each={fields()}>
            {([key, spec]) => (
              <Show
                when={spec.type === "boolean"}
                fallback={
                  <label class="grid gap-1 text-xs text-muted-foreground">
                    <span>
                      {key}
                      {required().has(key) ? " *" : ""}
                      {spec.type === "array" ? " (space-separated)" : ""}
                    </span>
                    <Input
                      class="w-44"
                      placeholder={spec.description ?? ""}
                      onValueChange={(v: string) => {
                        values[key] = v;
                      }}
                    />
                  </label>
                }
              >
                <label class="flex h-8 items-center gap-2 text-xs" title={spec.description ?? ""}>
                  <Checkbox
                    onCheckedChange={(v: unknown) => {
                      values[key] = v === true;
                    }}
                  />
                  {key}
                </label>
              </Show>
            )}
          </For>
          <Button type="submit" size="sm">
            Run
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export function Commands() {
  return (
    <div class="grid gap-3">
      <For each={commandList()}>{(c) => <CommandForm info={c} />}</For>
    </div>
  );
}
