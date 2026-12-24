// BUILD_TOOLS=<dir with node_modules> node scripts/build-thumbs.mjs _site <cache dir>
// Makes a small WebP twin of every synced thumbnail, for the gallery grid:
//   assets/synced/<slug>/<name>.jpg|png  ->  assets/synced-sm/<slug>/<name>.webp
// (short side 320 px, so it stays sharp in a square cell on a 2x screen).
// The covered <slug>s are appended to the published assets.js as
// window.PORTAL_SMALL_THUMBS, so app.js never asks for one that was not made.
// Thumbnail names are content hashes, so a finished one never goes stale: results are
// kept in <cache dir> between deploys and only new photos cost time. Never blocks a
// deploy: without sharp, or past the time budget, the site simply uses the originals.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { load, fail } from "./build-lib.mjs";

const [OUT, CACHE] = process.argv.slice(2);
if (!OUT || !CACHE) fail("usage: build-thumbs.mjs <site dir> <cache dir>");
const BUDGET_MS = 100e3;
const skip = (why) => { console.log(`::warning::small thumbnails skipped: ${why}`); process.exit(0); };

let sharp = null;
try { sharp = createRequire(path.join(path.resolve(process.env.BUILD_TOOLS || "."), "x.js"))("sharp"); } catch {}
if (!sharp) skip("sharp is not available.");
sharp.concurrency(1);   // one thread per image, many images at once

const { secretDirs, hiddenThumbs } = load(OUT);
const SRC = path.join(OUT, "assets/synced"), DST = path.join(OUT, "assets/synced-sm");
const jobs = [];
for (const slug of fs.readdirSync(SRC)) {
  if (secretDirs.has(slug) || !fs.statSync(path.join(SRC, slug)).isDirectory()) continue;
  for (const f of fs.readdirSync(path.join(SRC, slug))) {
    if (/\.(jpe?g|png)$/i.test(f) && !hiddenThumbs.has(`${slug}/${f}`)) jobs.push({ slug, f, out: path.join(slug, f.replace(/\.[^.]+$/, ".webp")) });
  }
}

const started = Date.now(), queue = jobs.filter((j) => !fs.existsSync(path.join(CACHE, j.out)));
const todo = queue.length;
let made = 0, bad = 0;
async function worker() {
  for (let j; (j = queue.shift());) {
    if (Date.now() - started > BUDGET_MS) { queue.push(j); return; }
    const to = path.join(CACHE, j.out);
    try {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      await sharp(path.join(SRC, j.slug, j.f)).resize({ width: 320, height: 320, fit: "outside", withoutEnlargement: true }).webp({ quality: 75 }).toFile(to + ".tmp");
      fs.renameSync(to + ".tmp", to);
      made++;
    } catch (e) { fs.rmSync(to + ".tmp", { force: true }); bad++; console.log(`  could not shrink ${j.slug}/${j.f}: ${e.message}`); }
  }
}
await Promise.all(Array.from({ length: Math.max(2, os.availableParallelism()) }, worker));

// Forget thumbnails whose photo is gone (or no longer public).
const wanted = new Set(jobs.map((j) => j.out));
if (fs.existsSync(CACHE)) for (const slug of fs.readdirSync(CACHE)) for (const f of fs.readdirSync(path.join(CACHE, slug))) {
  if (!wanted.has(path.join(slug, f))) fs.rmSync(path.join(CACHE, slug, f));
}
if (queue.length) skip(`${queue.length} of ${jobs.length} still to do after ${BUDGET_MS / 1000} s.`);

let bytes = 0;
const slugs = new Set();
for (const j of jobs) {
  const from = path.join(CACHE, j.out), to = path.join(DST, j.out);
  if (!fs.existsSync(from)) continue;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to);
  bytes += fs.statSync(to).size; slugs.add(j.slug);
}
fs.appendFileSync(path.join(OUT, "assets/data/assets.js"), `\nwindow.PORTAL_SMALL_THUMBS=${JSON.stringify([...slugs].sort())};\n`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, "complete=true\n");
console.log(`Small thumbnails: ${jobs.length} (${made} new of ${todo}, ${bad} failed), ${(bytes / 1048576).toFixed(1)} MB, ${((Date.now() - started) / 1000).toFixed(1)} s`);
