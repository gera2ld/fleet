// Who the proxy signed in, in the top bar. Nothing shows without a proxy.
import { createSignal, Show } from "solid-js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { user } from "./api";

export function UserMenu() {
  const [broken, setBroken] = createSignal(false);
  return (
    <Show when={user()}>
      {(u) => (
        <DropdownMenu
          onAction={(value) => {
            if (value === "sign-out") location.assign(u().signOut);
          }}
        >
          <DropdownMenuTrigger
            aria-label="User menu"
            class="flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full bg-muted text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <Show when={u().picture && !broken()} fallback={u().email[0]!.toUpperCase()}>
              <img
                src={u().picture}
                alt=""
                referrerpolicy="no-referrer"
                class="size-full object-cover"
                onError={() => setBroken(true)}
              />
            </Show>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            <DropdownMenuGroup>
              <DropdownMenuLabel class="max-w-72 break-all">{u().email}</DropdownMenuLabel>
              <Show when={u().signOut}>
                <DropdownMenuSeparator />
                <DropdownMenuItem value="sign-out">Sign out</DropdownMenuItem>
              </Show>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </Show>
  );
}
