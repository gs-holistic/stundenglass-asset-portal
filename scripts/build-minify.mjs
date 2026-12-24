// BUILD_TOOLS=<dir with node_modules> node scripts/build-minify.mjs _site
// Minifies the PUBLISHED copy of the CSS and JS (the repo files stay readable) and
// drops the sync's private link caches. Never blocks a deploy: if esbuild is missing,
// or a result fails its check, the readable file is published instead.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { fail } from "./build-lib.mjs";

const OUT = process.argv[2];
if (!OUT) fail("usage: build-minify.mjs <site dir>");
const warn = (m) => console.log("::warning::" + m);

// Used by scripts/dropbox-sync.mjs only; they list removed files' names and links.
const synced = path.join(OUT, "assets/synced");
for (const d of fs.readdirSync(synced)) fs.rmSync(path.join(synced, d, "_links.json"), { force: true });

let esbuild = null;
try { esbuild = createRequire(path.join(path.resolve(process.env.BUILD_TOOLS || "."), "x.js"))("esbuild"); } catch {}
if (!esbuild) { warn("esbuild is not available: publishing the CSS and JS unminified."); process.exit(0); }

const DATA = ["assets/data/synced.js", "assets/data/assets.js"];
const FILES = ["assets/css/styles.css", ...DATA, "assets/js/app.js"];
// Targets keep esbuild from introducing syntax newer than the source already uses.
const OPT = {
  js: { loader: "js", target: "es2017" },
  css: { loader: "css", target: ["chrome80", "safari13", "firefox75"] },
};
const before = new Map(), after = new Map();
for (const f of FILES) {
  const src = fs.readFileSync(path.join(OUT, f), "utf8");
  before.set(f, src);
  try {
    const r = await esbuild.transform(src, { ...OPT[f.endsWith(".css") ? "css" : "js"], minify: true, charset: "utf8", legalComments: "none" });
    if (f.endsWith(".js")) new vm.Script(r.code);
    if (r.code.length < 1000) throw new Error("result is suspiciously small");
    after.set(f, r.code);
  } catch (e) { warn(`${f} left unminified: ${e.message}`); }
}
// The data files must still produce exactly the same data.
const evaluate = (texts) => { const w = {}; w.window = w; vm.createContext(w); for (const t of texts) vm.runInContext(t, w); delete w.window; return JSON.stringify(w); };
if (evaluate(DATA.map((f) => before.get(f))) !== evaluate(DATA.map((f) => after.get(f) || before.get(f)))) {
  warn("minified data files did not match the originals: publishing them unminified.");
  for (const f of DATA) after.delete(f);
}
for (const [f, code] of after) {
  fs.writeFileSync(path.join(OUT, f), code);
  console.log(`  ${f}: ${(before.get(f).length / 1024).toFixed(0)} -> ${(code.length / 1024).toFixed(0)} KB`);
}
