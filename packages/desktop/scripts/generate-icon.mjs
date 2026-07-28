import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(here, "..");
const buildDir = join(desktopRoot, "build");

mkdirSync(buildDir, { recursive: true });

const background = Buffer.from(`
  <svg width="1024" height="1024" viewBox="0 0 1024 1024" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="#26232d"/>
        <stop offset="1" stop-color="#111014"/>
      </linearGradient>
      <radialGradient id="glow" cx="70%" cy="18%" r="68%">
        <stop offset="0" stop-color="#8b5cf6" stop-opacity=".38"/>
        <stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect x="36" y="36" width="952" height="952" rx="220" fill="url(#bg)"/>
    <rect x="36" y="36" width="952" height="952" rx="220" fill="url(#glow)"/>
  </svg>
`);

const markSource = Buffer.from(`
  <svg width="610" height="610" viewBox="0 0 48 46" xmlns="http://www.w3.org/2000/svg">
    <defs>
      <linearGradient id="mark" x1="4" y1="2" x2="43" y2="44" gradientUnits="userSpaceOnUse">
        <stop offset="0" stop-color="#a855f7"/>
        <stop offset=".55" stop-color="#7c3aed"/>
        <stop offset="1" stop-color="#38bdf8"/>
      </linearGradient>
    </defs>
    <path fill="url(#mark)" d="M25.946 44.938c-.664.845-2.021.375-2.021-.698V33.937a2.26 2.26 0 0 0-2.262-2.262H10.287c-.92 0-1.456-1.04-.92-1.788l7.48-10.471c1.07-1.497 0-3.578-1.842-3.578H1.237c-.92 0-1.456-1.04-.92-1.788L10.013.474c.214-.297.556-.474.92-.474h28.894c.92 0 1.456 1.04.92 1.788l-7.48 10.471c-1.07 1.498 0 3.579 1.842 3.579h11.377c.943 0 1.473 1.088.89 1.83L25.947 44.94z"/>
  </svg>
`);
const mark = await sharp(markSource)
  .resize({ width: 610, height: 610, fit: "contain" })
  .png()
  .toBuffer();
await sharp(background)
  .composite([{ input: mark, left: 207, top: 207 }])
  .png()
  .toFile(join(buildDir, "icon.png"));
