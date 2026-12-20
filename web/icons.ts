// Writes the logo and the PWA icons from one drawing: src/logo.svg (the
// header and the favicon) and src/icons/*.png (the manifest and iOS). Run
// `bun web/icons.ts` after changing the drawing; it needs ImageMagick. The
// outputs are committed, so serving never needs it.
//
// The colours are literal: a favicon and an installed icon are drawn outside
// the page, where no theme token reaches.
import { $ } from "bun";
import { join } from "node:path";

const SRC = join(import.meta.dirname, "src");

// The artwork spans x 8.5–23.5 and y 7.5–23 of the 32-unit tile, about 48% of
// its side. `scale` resizes it around its own centre.
function svg({ round, scale }: { round: boolean; scale: number }): string {
  const art =
    scale === 1 ? "" : ` transform="translate(16 16) scale(${scale}) translate(-16 -15.25)"`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <defs>
    <linearGradient id="fleet-logo" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="32" y2="32">
      <stop offset="0" stop-color="#38bdf8" />
      <stop offset="1" stop-color="#2563eb" />
    </linearGradient>
  </defs>
  <rect width="32" height="32"${round ? ' rx="8"' : ""} fill="url(#fleet-logo)" />
  <g fill="#fff"${art}>
    <rect x="12.5" y="7.5" width="7" height="7" rx="1.6" />
    <rect x="8.5" y="16" width="7" height="7" rx="1.6" opacity="0.85" />
    <rect x="16.5" y="16" width="7" height="7" rx="1.6" opacity="0.6" />
  </g>
</svg>
`;
}

// Tile and artwork share per "Webmanifest and PWA" (Notes): `any` icons are
// the rounded tile at about 50%; maskable and Apple icons fill the square
// unrounded (the OS masks or rounds them), maskable at about 44%.
const logo = svg({ round: true, scale: 1 });
const icons: [name: string, size: number, drawing: string][] = [
  ["icon-192.png", 192, logo],
  ["icon-512.png", 512, logo],
  ["icon-maskable-512.png", 512, svg({ round: false, scale: 0.44 / 0.48 })],
  ["apple-touch-icon.png", 180, svg({ round: false, scale: 1 })],
];

await Bun.write(join(SRC, "logo.svg"), logo);
for (const [name, size, drawing] of icons) {
  const out = join(SRC, "icons", name);
  // msvg: is ImageMagick's own renderer; plain svg: may hand off to Inkscape.
  await $`magick -background none -density 1536 msvg:- -resize ${size}x${size} -strip ${out} < ${new Response(drawing)}`;
  console.log(out);
}
