// node scripts/build-pages.mjs _site
// Writes one small static page per LISTED product at /assets-for/<slug>/. The app
// itself lives behind "#" routes that search engines and link previews cannot see;
// these pages say which photos, videos, documents and SKUs exist and link into the
// app. They are titled as asset downloads, with no Product or price markup, so they
// do not compete with the product pages on stundenglass.com.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { ORIGIN, PAGES_DIR, load, fail, esc, fullName, clean, withoutTerms, updatedOn, appUrl, summary, collections, skus, storeUrl, writer } from "./build-lib.mjs";

const OUT = process.argv[2];
if (!OUT) fail("usage: build-pages.mjs <site dir>");
const D = load(OUT);
const { products, config: C, brand: B, colorways } = D;
const site = writer(OUT);

// Share image: the product cover centered on a white 1200 x 630 card. The covers have
// a transparent background, which chat apps may paint black behind a black product.
function shareImage(p) {
  const src = path.join(OUT, String(p.cover || "").replace(/(-480)?\.webp$/, "-480.png"));
  if (/^assets\/img\/covers\//.test(p.cover || "") && fs.existsSync(src)) {
    try {
      const file = `${PAGES_DIR}/${p.slug}/share.png`;
      site.put(file, onWhite(fs.readFileSync(src), 1200, 630));
      return { url: `${ORIGIN}/${file}`, w: 1200, h: 630, alt: fullName(p) };
    } catch (e) { console.log(`::warning::${p.name}: using the general share image (${e.message})`); }
  }
  return { url: `${ORIGIN}/assets/og-card.png`, w: 2400, h: 1260, alt: C.title };
}
// Minimal PNG reader/writer (8-bit RGBA, not interlaced), so no image library is needed.
function onWhite(png, W, H) {
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  if (png[24] !== 8 || png[25] !== 6 || png[28] !== 0) throw new Error("cover is not a plain RGBA PNG");
  if (w > W || h > H) throw new Error("cover is larger than the share image");
  const parts = [];
  for (let o = 8; o < png.length;) {
    const len = png.readUInt32BE(o);
    if (png.toString("latin1", o + 4, o + 8) === "IDAT") parts.push(png.subarray(o + 8, o + 8 + len));
    o += len + 12;
  }
  const raw = zlib.inflateSync(Buffer.concat(parts)), n = w * 4, px = Buffer.alloc(n * h);
  const paeth = (a, b, c) => { const q = a + b - c, x = Math.abs(q - a), y = Math.abs(q - b), z = Math.abs(q - c); return x <= y && x <= z ? a : y <= z ? b : c; };
  for (let y = 0; y < h; y++) {
    const t = raw[y * (n + 1)];
    for (let x = 0; x < n; x++) {
      const a = x > 3 ? px[y * n + x - 4] : 0, b = y ? px[(y - 1) * n + x] : 0, c = x > 3 && y ? px[(y - 1) * n + x - 4] : 0;
      px[y * n + x] = raw[y * (n + 1) + 1 + x] + (t === 1 ? a : t === 2 ? b : t === 3 ? (a + b) >> 1 : t === 4 ? paeth(a, b, c) : 0);
    }
  }
  const row = W * 3, rgb = Buffer.alloc(row * H, 255), left = (W - w) >> 1, top = (H - h) >> 1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) {
    const i = (y * w + x) * 4, alpha = px[i + 3] / 255;
    rgb[(y + top) * row + (x + left) * 3 + k] = Math.round(px[i + k] * alpha + 255 * (1 - alpha));
  }
  const out = Buffer.alloc((row + 1) * H);
  for (let y = 0; y < H; y++) {
    out[y * (row + 1)] = 4;
    for (let x = 0; x < row; x++) {
      const a = x > 2 ? rgb[y * row + x - 3] : 0, b = y ? rgb[(y - 1) * row + x] : 0, c = x > 2 && y ? rgb[(y - 1) * row + x - 3] : 0;
      out[y * (row + 1) + 1 + x] = rgb[y * row + x] - paeth(a, b, c);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]), b = Buffer.alloc(body.length + 8);
    b.writeUInt32BE(data.length, 0); body.copy(b, 4); b.writeUInt32BE(crc(body), body.length + 4);
    return b;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([png.subarray(0, 8), chunk("IHDR", head), chunk("IDAT", zlib.deflateSync(out, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}
function crc(buf) {
  let c = ~0;
  for (const x of buf) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0); }
  return ~c >>> 0;
}
const longDate = (d) => new Date(d + "T00:00:00Z").toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" });
const li = (a) => `<ul>\n${a.map((x) => `<li>${x}</li>`).join("\n")}\n</ul>`;
const section = (h, body) => (body ? `<h2>${h}</h2>\n${body}\n` : "");
const table = (rows, upc) => rows.length ? `<div class="scroll"><table>
<thead><tr><th scope="col">Name</th><th scope="col">SKU</th>${upc ? '<th scope="col">UPC</th>' : ""}</tr></thead>
<tbody>
${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.sku)}</td>${upc ? `<td>${esc(r.upc || "")}</td>` : ""}</tr>`).join("\n")}
</tbody>
</table></div>` : "";

const CSS = `*{box-sizing:border-box}body{margin:0;font:16px/1.6 Inter,-apple-system,"Segoe UI",sans-serif;color:#0f0f0f;background:#fff}
header{border-bottom:1px solid #e8e8e1}header a{display:inline-block;padding:16px 0;font-weight:600;text-decoration:none}
header>div,main{max-width:760px;margin:0 auto;padding:0 20px}main{padding-bottom:64px}
h1{font-size:30px;line-height:1.2;margin:32px 0 8px}h2{font-size:19px;margin:36px 0 8px}
a{color:inherit}ul{padding-left:20px;margin:8px 0}li{padding:1px 0}li a{display:inline-block;min-height:24px;padding:2px 0}.meta{color:#5c5c57;margin:0 0 20px}
img{display:block;width:100%;max-width:320px;height:auto;margin:0 0 20px}
.btn{display:inline-block;background:#000;color:#fff;padding:13px 24px;border-radius:999px;text-decoration:none;font-weight:600}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:8px 12px 8px 0;border-bottom:1px solid #e8e8e1;vertical-align:top}td+td{white-space:nowrap}`;

let pages = 0;
for (const p of products) {
  const i = p.info || {}, name = fullName(p), url = `${ORIGIN}/${PAGES_DIR}/${p.slug}/`, img = shareImage(p);
  const title = p.isLogo ? "Stündenglass Logo Files: Official Downloads" : `${name} Brand Assets: Photos, Videos & Documents`;
  const desc = p.isLogo
    ? "Download official Stündenglass logo files, with brand colors and fonts, for retail, partner and press use."
    : `Download official ${name} photos, videos and sales documents, and look up SKUs. For retailers, distributors and press.`;
  const h1 = p.isLogo ? "Stündenglass logo files" : `${name} brand assets`;
  const s = skus(p, colorways), cols = collections(p), store = storeUrl(p), date = updatedOn(p);
  const logos = p.isLogo ? Object.values(p.folders).flat().filter((f) => clean(f.name)).map((f) => esc(`${f.name} (${f.format})`)) : [];
  const ld = {
    "@context": "https://schema.org", "@type": "CollectionPage", name: title, description: desc, url,
    dateModified: date || undefined, inLanguage: "en-US", primaryImageOfPage: img.url,
    isPartOf: { "@type": "WebSite", "@id": `${ORIGIN}/#website`, name: C.title, url: `${ORIGIN}/` },
  };
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}" />
<link rel="canonical" href="${url}" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="${esc(C.title)}" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(desc)}" />
<meta property="og:url" content="${url}" />
<meta property="og:image" content="${esc(img.url)}" />
<meta property="og:image:width" content="${img.w}" />
<meta property="og:image:height" content="${img.h}" />
<meta property="og:image:alt" content="${esc(img.alt)}" />
<meta name="twitter:card" content="summary_large_image" />
<link rel="icon" type="image/svg+xml" href="/assets/favicon.svg?v=2" />
<link rel="apple-touch-icon" href="/apple-touch-icon.png" />
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>
<style>
${CSS}
</style>
</head>
<body>
<header><div><a href="/">${esc(C.title)}</a></div></header>
<main>
<h1>${esc(h1)}</h1>
${date ? `<p class="meta">Updated ${longDate(date)}</p>\n` : ""}${/^assets\/img\/covers\//.test(p.cover || "") ? `<img src="/${esc(p.cover)}" alt="${esc(name)}" width="320" height="320" />\n` : ""}<p>${esc(i.description ? withoutTerms(i.description) : desc)}</p>
<p><a class="btn" href="${esc(appUrl(p))}">View and download assets</a></p>
${section("What you can download", li(logos.length ? logos : summary(p).map((x) => `${esc(x.label)}: ${x.count} ${x.count === 1 ? "file" : "files"}`)))}${
    section(p.isCategory ? "Accessories" : "Colors and collections", cols.length ? li(cols.map((c) => `<a href="${esc(appUrl(p, c))}">${esc(c)}</a>`)) : "")}${
    section("SKUs", table(s.main, true))}${
    section(p.isCategory ? "Accessory and part SKUs" : "Accessories and parts", table(s.parts))}${
    p.isLogo ? section("Brand colors and fonts", li([...B.colors.map((c) => esc(`${c.name}: ${c.hex}`)), ...B.fonts.map((f) => esc(`${f.name}: ${f.role}`))])) : ""}${
    section("Using these assets", `<p>${esc(C.usageNote)}</p>\n<p>Requests: <a href="mailto:${esc(C.requestEmail)}">${esc(C.requestEmail)}</a>${store ? `. Shopping for yourself? Go to <a href="${esc(store)}">stundenglass.com</a>.` : ""}</p>`)}${
    section("More Stündenglass assets", li(products.filter((q) => q !== p).map((q) => `<a href="/${PAGES_DIR}/${q.slug}/">${esc(q.isLogo ? "Stündenglass logo files" : fullName(q))}</a>`)))}</main>
</body>
</html>
`;
  const file = `${PAGES_DIR}/${p.slug}/index.html`;
  D.assertPublic(file, html, p);
  site.put(file, html);
  pages++;
}
console.log(`Asset pages: ${pages} written, ${D.unlistedCount} unlisted product(s) left out`);
