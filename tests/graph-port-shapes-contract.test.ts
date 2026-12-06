import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/**
 * A port's type is told by its shape as well as its colour (P5b S12): text a circle, an image a square, a collection of images a
 * square with a ring. The shape comes from `data-port` on the Handle, so a new Handle without one would be drawn in the old way.
 */

const PORTS = new Set(["text", "image", "images", "video"]);

function sources(dir = "ui/src"): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "generated" ? [] : sources(path);
    return /\.tsx$/.test(entry.name) ? [path] : [];
  });
}

test("every Handle in the canvas names the type of its port", () => {
  const seen = new Set<string>();
  for (const file of sources()) {
    for (const [tag] of readFileSync(file, "utf8").matchAll(/<Handle\b[^>]*?\/>|<Handle\b[^>]*?>/gs)) {
      const port = /data-port="([a-z]+)"/.exec(tag)?.[1];
      assert.ok(port && PORTS.has(port), `${file}: a Handle without a known data-port: ${tag.slice(0, 80)}`);
      seen.add(port);
    }
  }
  assert.deepEqual([...seen].sort(), ["image", "images", "text", "video"], "the canvas draws all four kinds");
});

test("the shapes are drawn from data-port, a circle against a sharp square, and no new colour", () => {
  const css = readFileSync("ui/src/styles/port-shapes.css", "utf8");
  assert.match(css, /\[data-port="text"\][^{]*\{[^}]*border-radius: var\(--r-pill\)/);
  assert.match(css, /\[data-port="image"\][^{]*\{[^}]*border-radius: 0;/);
  assert.match(css, /\[data-port="images"\][^{]*\{[^}]*outline: 2px solid var\(--accent\)/);
  assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i, "colours come from the existing tokens");
});
