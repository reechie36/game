#!/usr/bin/env node
/**
 * Build the deployable site into dist/ (or the directory in OUT).
 *
 * Copies web/, stamps every script and stylesheet URL with one version hash so
 * browsers never mix two releases, and generates the service worker's file list.
 * Run tools/generate_env.mjs first to include the leaderboard configuration.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateMusicManifest } from "./generate_music_manifest.mjs";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.resolve(process.env.OUT || path.join(WEB_DIR, "..", "dist"));
const CONTENT = ["index.html", "env.js", "manifest.webmanifest", "css", "src", "assets"];

if (OUT === WEB_DIR || WEB_DIR.startsWith(OUT + path.sep)) {
  throw new Error(`Refusing to build over the sources: ${OUT}`);
}
if (!fs.existsSync(path.join(WEB_DIR, "env.js"))) {
  throw new Error("web/env.js is missing; run tools/generate_env.mjs first");
}

await generateMusicManifest();
fs.rmSync(OUT, { recursive: true, force: true });
for (const name of CONTENT) {
  fs.cpSync(path.join(WEB_DIR, name), path.join(OUT, name), { recursive: true });
}

const files = fs
  .readdirSync(OUT, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(OUT, path.join(entry.parentPath ?? entry.path, entry.name)))
  .map((file) => file.split(path.sep).join("/"))
  // Fetched on demand: music, and the picture for link previews
  .filter((file) => !file.endsWith(".m4a") && file !== "assets/preview.png")
  .sort();

const hash = createHash("sha256");
const swSource = fs.readFileSync(path.join(WEB_DIR, "sw.js"), "utf-8");
hash.update(swSource + (process.env.BUILD_SALT || ""));
for (const file of files) hash.update(file).update(fs.readFileSync(path.join(OUT, file)));
const version = hash.digest("hex").slice(0, 10);

function rewrite(file, pattern, replacement) {
  const target = path.join(OUT, file);
  const before = fs.readFileSync(target, "utf-8");
  const after = before.replace(pattern, replacement);
  fs.writeFileSync(target, after);
  return before !== after;
}

const versioned = (file) => file === "env.js" || file.startsWith("src/") || file.startsWith("css/");
for (const file of files.filter((f) => f.startsWith("src/"))) {
  rewrite(file, /(from\s+")(\.\/[\w-]+\.js)"/g, `$1$2?v=${version}"`);
}
const stamped =
  rewrite("index.html", /((?:href|src)=")((?:css|src)\/[\w-]+\.(?:css|js)|env\.js)"/g, `$1$2?v=${version}"`) &&
  rewrite("index.html", "<title>", `<meta name="app-version" content="${version}">\n  <title>`);
if (!stamped) throw new Error("index.html could not be stamped");

const precache = files.map((file) => (versioned(file) ? `${file}?v=${version}` : encodeURI(file)));
const sw = swSource
  .replace("__VERSION__", version)
  .replace('"__PRECACHE__"', JSON.stringify(precache, null, 2));
if (/__(VERSION|PRECACHE)__/.test(sw)) throw new Error("sw.js placeholders were not filled in");
fs.writeFileSync(path.join(OUT, "sw.js"), sw);

const bytes = files.reduce((sum, file) => sum + fs.statSync(path.join(OUT, file)).size, 0);
console.log(`[build] ${OUT}: version ${version}, ${(bytes / 1e6).toFixed(2)} MB without music`);
