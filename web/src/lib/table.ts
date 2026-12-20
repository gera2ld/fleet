// Sticky header cells: the table's own wrapper is the scroll area (the page
// caps its height), so the header stays put while the rows scroll under it.
export const sticky = "sticky top-0 z-10 bg-card shadow-[inset_0_-1px_0_var(--border)]";
// On the element holding the table: caps it at the page's height and lets the
// table's wrapper shrink and scroll.
export const scrollingTable =
  "flex max-h-full flex-col [&_[data-slot=table-container]]:min-h-0 [&_[data-slot=table-container]]:overflow-auto";
// The first column, pinned while the table scrolls sideways (narrow screens).
// Its header cell is sticky both ways, so it sits above both.
export const pinned = "sticky left-0 z-[5] bg-card";
export const pinnedHead = "left-0 z-20";
