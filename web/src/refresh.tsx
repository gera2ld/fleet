// The top bar's brand logo, and the refresh ring for the current page.
import { Show } from "solid-js";
import { cn } from "~/lib/utils";
import { ago, now, refresher } from "./api";

// Three containers stacked like a fleet in formation, on a rounded tile.
export function Logo() {
  return (
    <svg viewBox="0 0 32 32" class="size-7 shrink-0" role="img" aria-label="fleet">
      <defs>
        <linearGradient id="fleet-logo" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ "stop-color": "var(--brand)" }} />
          <stop offset="1" style={{ "stop-color": "var(--brand-strong)" }} />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#fleet-logo)" />
      <rect x="12.5" y="7.5" width="7" height="7" rx="1.6" class="fill-brand-foreground" />
      <rect
        x="8.5"
        y="16"
        width="7"
        height="7"
        rx="1.6"
        class="fill-brand-foreground"
        opacity="0.85"
      />
      <rect
        x="16.5"
        y="16"
        width="7"
        height="7"
        rx="1.6"
        class="fill-brand-foreground"
        opacity="0.6"
      />
    </svg>
  );
}

const R = 14;
const C = 2 * Math.PI * R;

// A ring that empties as the current page's next automatic refresh comes due,
// with the seconds left inside. Clicking refreshes now; it grays out while a
// refresh is under way. A page that does not refresh by itself gets a full
// ring around a refresh arrow.
export function RefreshRing() {
  const r = () => refresher();
  const pending = () => r()?.pending() ?? false;
  const disabled = () => !r() || pending() || (r()!.disabled?.() ?? false);
  const secsLeft = () => {
    const next = r()?.nextAt?.();
    return next ? Math.max(0, Math.round((Date.parse(next) - now()) / 1000)) : null;
  };
  // 1 right after a fetch, 0 when the next one is due.
  const left = () => {
    const next = r()?.nextAt?.();
    const at = r()?.at();
    if (!next || !at) return 1;
    const span = Date.parse(next) - Date.parse(at);
    return span > 0 ? Math.min(1, Math.max(0, (Date.parse(next) - now()) / span)) : 0;
  };
  const label = () => {
    if (!r()) return "Nothing to refresh";
    if (pending()) return "Refreshing…";
    const secs = secsLeft();
    return [
      "Refresh now",
      `updated ${ago(r()!.at(), now())}`,
      secs === null ? null : `next in ${secs}s`,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  return (
    <button
      type="button"
      title={label()}
      aria-label={label()}
      aria-busy={pending() ? "true" : "false"}
      disabled={disabled()}
      onClick={() => r()?.refresh()}
      class={cn(
        "rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
        pending()
          ? "text-muted-foreground"
          : disabled()
            ? "text-muted-foreground opacity-50"
            : "text-foreground",
        pending() && "cursor-wait",
        !disabled() && "hover:bg-muted",
      )}
    >
      <svg viewBox="0 0 32 32" class="size-8" aria-hidden="true">
        <circle
          cx="16"
          cy="16"
          r={R}
          fill="none"
          stroke="currentColor"
          stroke-width="2"
          class="opacity-15"
        />
        <Show when={!pending()}>
          <circle
            cx="16"
            cy="16"
            r={R}
            fill="none"
            stroke-width="2"
            stroke-linecap="round"
            stroke-dasharray={`${C}`}
            stroke-dashoffset={`${C * (1 - left())}`}
            transform="rotate(-90 16 16)"
            class="stroke-info transition-[stroke-dashoffset] duration-1000 ease-linear"
          />
        </Show>
        <Show
          when={!pending() && secsLeft() !== null}
          fallback={
            // A circular arrow: the page refreshes only when asked. While a
            // refresh runs it spins around the ring's center.
            <g class={pending() ? "animate-spin" : ""} style={{ "transform-origin": "16px 16px" }}>
              <path
                d="M21 13.5a5.5 5.5 0 1 0 .6 4.2M21 9.5v4h-4"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </g>
          }
        >
          <text
            x="16"
            y="16"
            text-anchor="middle"
            dominant-baseline="central"
            fill="currentColor"
            class="text-[10px] font-medium tabular-nums"
          >
            {secsLeft()}
          </text>
        </Show>
      </svg>
    </button>
  );
}
