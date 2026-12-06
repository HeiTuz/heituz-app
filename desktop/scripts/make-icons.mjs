// Generates every desktop icon from ONE source file, assets/brand/mark.svg (a single-colour glyph on a
// 120x120 box). To change the logo, replace that file and run `node scripts/sync-brand.mjs`; nothing else
// holds the artwork.
//   icon.png            1024x1024 app icon: the mark on the brand tile, inset like a macOS icon (electron-builder derives .icns)
//   icon.ico            16-256px multi-resolution app icon (Windows window/taskbar/installer), full-bleed tile
//   tray.png            32x32 tray icon, the tile (reads on light and dark trays)
//   tray.ico            16-48px multi-resolution tray icon (Windows notification area, per-DPI crisp)
//   tray-update.*       the same tray icon with an update dot (Windows/Linux pending-update indicator)
//   trayTemplate.png    22x22 + @2x template icon from the mark alone (macOS menubar); hairlines thinner than a menubar
//                       pixel (the whiskers) are dropped and the shape fills the height, so it reads at 16-22pt
// Callable as a CLI (`npm run icons`) or imported (main.mjs self-heal, beforeBuild hook).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const here = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(here, "..", "..");
const defaultOutDir = resolve(here, "..", "build");
const mark = join(rootDir, "assets", "brand", "mark.svg");
const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 };
const APP_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const TRAY_ICO_SIZES = [16, 20, 24, 32, 40, 48];

// Black and white like the profile drawing the mark comes from: a black glyph on a white tile.
export const TILE_COLOR = "#ffffff";
export const GLYPH_COLOR = "#000000";
const MENUBAR_OVERSAMPLE = 12;
// Strokes thinner than about this share of the mark's 120-unit box vanish from the menubar glyph.
const MENUBAR_HAIRLINE = 2.2 / 120;

// macOS template images must be black + alpha; the OS tints them for the menubar appearance.
function templateGlyph() {
  return Buffer.from(readFileSync(mark, "utf8").replace('fill="currentColor"', 'fill="#000"'));
}

/** The menubar glyph at `size` px: drawn large, hairlines blurred away, trimmed to the shape, then scaled down as black + alpha. */
async function menubarGlyph(size) {
  const big = size * MENUBAR_OVERSAMPLE;
  const alpha = await sharp(templateGlyph(), { density: 72 * big / 120 }).resize(big, big, { fit: "contain", background: CLEAR })
    .ensureAlpha().extractChannel(3).blur(big * MENUBAR_HAIRLINE).threshold(128).png().toBuffer();
  const mask = await sharp(alpha).trim({ threshold: 1 }).resize(size, size, { fit: "contain", background: "#000" })
    .flatten({ background: "#000" }).extractChannel(0).raw().toBuffer();
  return sharp({ create: { width: size, height: size, channels: 3, background: "#000" } })
    .joinChannel(mask, { raw: { width: size, height: size, channels: 1 } }).png().toBuffer();
}

/** The mark's own geometry (viewBox and path data), read from the single source file. */
export function markGeometry() {
  const svg = readFileSync(mark, "utf8");
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1];
  const path = /<path d="([^"]+)"/.exec(svg)?.[1];
  if (!viewBox || !path) throw new Error(`${mark} must hold one viewBox and one <path d>`);
  const [x, y, width, height] = viewBox.split(/\s+/).map(Number);
  return { viewBox: { x, y, width, height }, path };
}

const round3 = (value) => Math.round(value * 1000) / 1000;

/**
 * The brand tile: the mark in white on a flat colour square. `size` is the canvas, `inset` the transparent margin
 * (0 for full-bleed icons), `radius` the corner radius as a share of the tile (0 for an opaque square), `glyph` the
 * mark's share of the tile width.
 */
export function tileSvg({ size = 512, inset = 0, radius = 0.225, glyph = 0.62 } = {}) {
  const { viewBox, path } = markGeometry();
  const tile = size - inset * 2;
  const scale = (tile * glyph) / viewBox.width;
  const tx = size / 2 - (viewBox.x + viewBox.width / 2) * scale;
  const ty = size / 2 - (viewBox.y + viewBox.height / 2) * scale;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}"><title>HeiTuz</title>`
    + `<rect x="${inset}" y="${inset}" width="${tile}" height="${tile}" rx="${round3(tile * radius)}" fill="${TILE_COLOR}"/>`
    + `<path fill="${GLYPH_COLOR}" transform="translate(${round3(tx)} ${round3(ty)}) scale(${round3(scale)})" d="${path}"/></svg>`;
}

/** Packs PNG frames into a Vista+ ICO container (PNG-compressed entries). */
export function encodeIco(frames) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(frames.length, 4);
  const entries = [];
  let offset = 6 + 16 * frames.length;
  for (const { size, png } of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += png.length;
  }
  return Buffer.concat([header, ...entries, ...frames.map((f) => f.png)]);
}

function updateDot(size) {
  const r = Math.max(3, Math.round(size * 0.2));
  const c = size - r - Math.max(0, Math.round(size * 0.02));
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">`
    + `<circle cx="${c}" cy="${c}" r="${r}" fill="#ff5a4e" stroke="#111214" stroke-width="${Math.max(1, size / 20)}"/></svg>`,
  );
}

async function trayPng(size, withDot) {
  const base = sharp(Buffer.from(tileSvg({ size }))).png();
  if (!withDot) return base.toBuffer();
  return sharp(await base.toBuffer()).composite([{ input: updateDot(size) }]).png().toBuffer();
}

async function updateTemplate(size) {
  const r = Math.round(size * 0.18);
  // The rabbit's ear reaches the top-right corner, so the clearance ring is at least 1.5px: a whole pixel stays clear at 22px.
  const ring = Math.max(1.5, size * 0.06);
  const cx = size - r - 1;
  const cy = r + 1;
  const circle = (radius) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${cx}" cy="${cy}" r="${radius}" fill="#000"/></svg>`);
  return sharp(await menubarGlyph(size)).composite([
    { input: circle(r + ring), blend: "dest-out" },
    { input: circle(r), blend: "over" },
  ]).png().toBuffer();
}

async function writeIco(file, sizes, render) {
  const frames = [];
  for (const size of sizes) frames.push({ size, png: await render(size) });
  writeFileSync(file, encodeIco(frames));
}

export async function generateIcons(outDir = defaultOutDir) {
  mkdirSync(outDir, { recursive: true });
  // 824/1024 is the macOS icon grid: the tile sits inside the transparent margin the Dock expects.
  await sharp(Buffer.from(tileSvg({ size: 1024, inset: 100 }))).png().toFile(join(outDir, "icon.png"));
  await writeIco(join(outDir, "icon.ico"), APP_ICO_SIZES, (size) => sharp(Buffer.from(tileSvg({ size }))).png().toBuffer());
  // Every size is drawn from the vector at its own pixel size, so small frames stay crisp.
  for (const withDot of [false, true]) {
    const stem = withDot ? "tray-update" : "tray";
    writeFileSync(join(outDir, `${stem}.png`), await trayPng(32, withDot));
    writeFileSync(join(outDir, `${stem}@2x.png`), await trayPng(64, withDot));
    await writeIco(join(outDir, `${stem}.ico`), TRAY_ICO_SIZES, (size) => trayPng(size, withDot));
  }
  for (const [name, size] of [["trayTemplate.png", 22], ["trayTemplate@2x.png", 44]]) {
    writeFileSync(join(outDir, name), await menubarGlyph(size));
  }
  for (const [name, size] of [["trayUpdateTemplate.png", 22], ["trayUpdateTemplate@2x.png", 44]]) {
    writeFileSync(join(outDir, name), await updateTemplate(size));
  }
  return outDir;
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
  const outDir = await generateIcons();
  console.log(`[desktop] icons written to ${outDir}`);
}
