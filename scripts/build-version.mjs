// Cache-busting for the published copy. Each file is stamped with a short hash of
// ITS OWN published contents, so a Dropbox sync (which only changes synced.js) no
// longer makes returning visitors download app.js, styles.css and assets.js again.
//   node scripts/build-version.mjs _site packs   language packs -> LANG_VER in app.js
//                                                (run BEFORE minifying: it looks for the name)
//   node scripts/build-version.mjs _site html    "?v=dev" in index.html
//                                                (run LAST, once the files are final)
// Both fail the deploy if there is nothing to stamp, so a rename cannot silently
// leave a fixed version live.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fail } from "./build-lib.mjs";

const [OUT, MODE] = process.argv.slice(2);
const at = (f) => path.join(OUT, f);
const hash = (files) => {
  const h = crypto.createHash("sha256");
  for (const f of files) h.update(fs.readFileSync(f));
  return h.digest("hex").slice(0, 12);
};

const packsVersion = () => {
  const dir = at("assets/data/i18n");
  return hash(fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort().map((f) => path.join(dir, f)));
};

if (MODE === "packs") {
  const app = at("assets/js/app.js"), v = packsVersion();
  const re = /\bLANG_VER\s*=\s*(["'])[^"']*\1/g, src = fs.readFileSync(app, "utf8");
  const n = (src.match(re) || []).length;
  if (n !== 1) fail(`Expected one LANG_VER = "..." in app.js, found ${n}: language pack cache-busting is broken.`);
  fs.writeFileSync(app, src.replace(re, `LANG_VER = "${v}"`));
  console.log(`Language packs: v=${v}`);
} else if (MODE === "html") {
  const page = at("index.html");
  let n = 0;
  let html = fs.readFileSync(page, "utf8").replace(/((?:src|href)=")([^"?]+)\?v=dev(?=")/g, (_, attr, url) => {
    if (!fs.existsSync(at(url))) fail(`index.html points at ${url}, which is not in the published copy.`);
    const v = hash([at(url)]);
    n++;
    console.log(`  ${url}?v=${v}`);
    return `${attr}${url}?v=${v}`;
  });
  // The early language-pack preload uses the version app.js was stamped with.
  const lang = packsVersion();
  if (!fs.readFileSync(at("assets/js/app.js"), "utf8").includes(lang)) fail("app.js does not carry the current language pack version.");
  if (!html.includes('packs = "dev"')) fail('No packs = "dev" in index.html: the language pack preload is broken.');
  html = html.replace('packs = "dev"', `packs = "${lang}"`);
  if (!n) fail("No '?v=dev' tokens found in index.html: cache-bust stamping is broken.");
  if (html.includes("?v=dev")) fail("A '?v=dev' token in index.html was not stamped.");
  fs.writeFileSync(page, html);
  console.log(`Stamped ${n} asset URL(s).`);
} else fail("usage: build-version.mjs <site dir> packs|html");
