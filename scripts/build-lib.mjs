// Shared by the deploy-time build scripts (scripts/build-*.mjs). No dependencies.
//
// Loads the same two data files the site loads (synced.js, then assets.js) and
// hands back only what may be published:
//   - products with `unlisted: true` are left out completely
//   - so is any copy of an unlisted product's files inside a listed product's
//     Dropbox folder (matched by file content, and by name; see hiddenFolder)
//   - so is anything carrying the internal "V3" name
// assertPublic() is the backstop: every generated text file goes through it, and
// it fails the deploy rather than publish one of those by mistake.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

export const ORIGIN = "https://assets.stundenglass.com";
export const PAGES_DIR = "assets-for";

// Collabs that already shipped. While a product is unlisted, a folder named after
// it is hidden everywhere except in the products listed here.
const RELEASED = { khalifa: ["Classic Gravity Infusers", "Modül"] };

const INTERNAL = /(^|[^a-z0-9])v3(?![a-z0-9])/i;
// Warranty terms and prices are not repeated in generated files (link to the source instead).
const TERMS = /\b\d+[\s-]*years?\b|warranty (?:on|of|is|covers)|backed by|MSRP|[$€£]\s?\d/i;

export function fail(msg) { console.error("::error::" + msg); process.exit(1); }

// MUST match slugify() in assets/js/app.js: these slugs link into the app's routes.
export function slugify(s) {
  return String(s).toLowerCase().replace(/ü/g, "u").replace(/\+/g, " plus ")
    .replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
}
export const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
export const fullName = (p) => p.title || (/^Stündenglass/.test(p.name) ? p.name : "Stündenglass " + p.name);
export const clean = (s) => !!s && !INTERNAL.test(s) && !TERMS.test(s);
// Drop whole sentences that state warranty terms or prices.
export const withoutTerms = (s) => String(s).split(/(?<=[.!?])\s+/).filter((x) => !TERMS.test(x)).join(" ");

const baseOf = (f) => (f.thumb ? path.posix.basename(f.thumb) : null);
const allFiles = (p) => Object.values(p.folders || {}).flat();

export function load(root) {
  const w = {}; w.window = w; vm.createContext(w);
  for (const f of ["synced.js", "assets.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, "assets/data", f), "utf8"), w, { filename: f });
  }
  const all = w.PORTAL_PRODUCTS || [];
  if (!all.length) fail("No products found in assets/data/assets.js");
  const unlisted = all.filter((p) => p.unlisted);
  const listed = all.filter((p) => !p.unlisted);
  const listedWords = new Set(listed.flatMap((p) => slugify(p.name).split("-")).flatMap((x) => [x, x + "s", x.replace(/s$/, "")]));
  // e.g. "Khalifa Gravity Infuser" -> ["khalifa"]
  const secretWords = [...new Set(unlisted.flatMap((p) => slugify(p.name).split("-")))].filter((x) => x.length > 2 && !listedWords.has(x));
  const secretThumbs = new Set(unlisted.flatMap(allFiles).map(baseOf).filter(Boolean));
  const secretDirs = new Set(unlisted.flatMap(allFiles).map((f) => f.thumb && f.thumb.split("/")[2]).filter(Boolean));
  const released = (word, p) => (RELEASED[word] || []).includes(p.name);
  // Long words match anywhere ("KhalifaCase"); short ones only whole, so a product
  // called "Modül Pro" does not trip over "product".
  const hasWord = (s, x) => new RegExp(x.length > 5 ? x : `(^|[^a-z0-9])${x}(?![a-z0-9])`).test(String(s).toLowerCase());
  const fullNames = unlisted.map((p) => p.name.toLowerCase());
  const namesSecret = (s, p) => fullNames.some((n) => String(s).toLowerCase().includes(n))
    || secretWords.some((x) => hasWord(s, x) && !(p && released(x, p)));
  const isSecretFile = (f) => secretThumbs.has(baseOf(f));

  const hiddenThumbs = new Set();   // "gravity-infusers/<file>.jpg", for build-thumbs.mjs
  const products = listed.map((p) => {
    const tops = {};
    for (const [k, v] of Object.entries(p.folders || {})) (tops[k.split(" / ")[0]] ||= []).push(...v);
    const hiddenFolder = (k) => {
      const top = k.split(" / ")[0], files = tops[top];
      return !clean(k)
        || namesSecret(k, p)
        || files.filter(isSecretFile).length * 2 > files.length;
    };
    const folders = {};
    for (const [k, v] of Object.entries(p.folders || {})) {
      const hide = hiddenFolder(k);
      const keep = hide ? [] : v.filter((f) => !isSecretFile(f) && !namesSecret(f.name, p));
      for (const f of v) if (f.thumb && !keep.includes(f)) hiddenThumbs.add(f.thumb.replace(/^assets\/synced\//, ""));
      if (keep.length) folders[k] = keep;
    }
    return { ...p, folders, slug: slugify(p.name) };
  });

  // Strings that identify an unlisted product and must never be published.
  const banned = [...new Set(unlisted.flatMap((p) => [
    p.name, p.title, slugify(p.name), (p.info || {}).sku, (p.info || {}).upc, (p.info || {}).fullName, p.dropbox,
  ]).filter(Boolean).concat([...secretDirs]))];

  function assertPublic(file, text, product) {
    const low = text.toLowerCase();
    for (const b of banned) if (low.includes(String(b).toLowerCase())) fail(`${file} mentions an unlisted product ("${b}")`);
    if (INTERNAL.test(text)) fail(`${file} contains the internal name "V3"`);
    if (TERMS.test(text)) fail(`${file} states a warranty term or price ("${text.match(TERMS)[0]}")`);
    if (product) for (const x of secretWords) {
      if (!released(x, product) && hasWord(text, x)) fail(`${file} mentions "${x}", which belongs to an unlisted product. If that name is already released for ${product.name}, add it to RELEASED in scripts/build-lib.mjs`);
    }
  }

  return {
    w, products, secretDirs, hiddenThumbs, assertPublic, unlistedCount: unlisted.length,
    config: w.PORTAL_CONFIG, brand: w.PORTAL_BRANDS.stundenglass, colorways: w.PORTAL_COLORWAYS || {},
    catalogs: (w.PORTAL_CATALOGS || []).filter((c) => c.file && clean(c.title) && !namesSecret(c.title)),
  };
}

export const updatedOn = (p) => String(p.updated || p.added || "").slice(0, 10);
export const appUrl = (p, folder) => `/#${p.brand}/${slugify(p.name)}` + (folder ? `?f=${encodeURIComponent(folder)}` : "");

// What a visitor can download, grouped the way the portal labels it.
const KINDS = [
  [/^product photos$/i, "Product photos"], [/^lifestyle photos$/i, "Lifestyle photos"], [/^group photos$/i, "Group photos"],
  [/^logos$/i, "Logos"], [/^social videos?$/i, "Social videos"], [/^tv screen videos?$/i, "TV screen videos"],
  [/^ugc( videos?)?$/i, "User-generated content"], [/^in-store marketing$/i, "In-store marketing"],
  [/^documents$/i, "Documents (one-sheets, manuals)"], [/^web banners$/i, "Web banners"],
];
const kindOf = (seg) => (KINDS.find(([re]) => re.test(seg)) || [])[1];
export function summary(p) {
  const n = new Map(KINDS.map(([, label]) => [label, 0]));
  for (const [k, files] of Object.entries(p.folders)) {
    const kind = k.split(" / ").map(kindOf).find(Boolean);
    for (const f of files) {
      const label = kind || (f.type === "video" ? "Other videos" : "Other photos and files");
      n.set(label, (n.get(label) || 0) + 1);
    }
  }
  return [...n].filter(([, c]) => c).map(([label, count]) => ({ label, count }));
}
// Top-level folders that are a color, collab or accessory rather than a file kind.
export function collections(p) {
  return [...new Set(Object.keys(p.folders).map((k) => k.split(" / ")[0]))].filter((t) => !kindOf(t)).sort((a, b) => a.localeCompare(b, "en"));
}
// [{ name, sku, upc }] for the product itself, then its accessories and parts.
export function skus(p, colorways) {
  const i = p.info || {};
  const main = (colorways[p.name] || []).map((c) => ({ name: c.name, sku: c.sku, upc: c.upc }));
  if (!main.length && i.sku) main.push({ name: i.fullName || fullName(p), sku: i.sku, upc: i.upc });
  const ok = (x) => x.sku && clean(x.name) && clean(x.sku);
  return { main: main.filter(ok), parts: (i.parts || []).map((x) => ({ name: x.name, sku: x.sku })).filter(ok) };
}
// Official product page. The current infuser's address carries the internal name,
// so link its collection instead.
export function storeUrl(p) {
  const u = (p.info || {}).productUrl;
  if (!u) return null;
  return clean(u) ? u : u.split("/products/")[0];
}
export function writer(out) {
  let n = 0;
  return {
    put(file, text) { const f = path.join(out, file); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); n++; },
    get count() { return n; },
  };
}
