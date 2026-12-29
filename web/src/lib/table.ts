// Sticky header cells: the table's own wrapper is the scroll area (the page
// caps its height), so the header stays put while the rows scroll under it.
export const sticky = "sticky top-0 z-10 bg-card shadow-[inset_0_-1px_0_var(--border)]";
// On the element holding the table: caps it at the page's height and lets the
// table's wrapper shrink and scroll.
export const scrollingTable =
  "flex max-h-full flex-col [&_[data-slot=table-container]]:min-h-0 [&_[data-slot=table-container]]:overflow-auto";
// The first column, pinned while the table scrolls sideways (narrow screens).
// Its header cell is sticky both ways, so it sits above both.
// The row's hover and warning tints are translucent, so the cell inherits them
// over an opaque layer that hides what scrolls under it.
export const pinned =
  "sticky left-0 z-[5] bg-inherit before:absolute before:inset-0 before:-z-10 before:bg-card after:absolute after:inset-0 after:-z-10 after:bg-inherit";
export const pinnedHead = "left-0 z-20";
