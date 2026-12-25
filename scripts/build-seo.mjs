// node scripts/build-seo.mjs _site
// Writes sitemap.xml, llms.txt and llms-full.txt into the published copy, from the
// site's own data, so they can never go stale. (robots.txt, 404.html and
// apple-touch-icon.png are plain files in the repo root.) If build-pages.mjs ran
// first, products link to their static page; otherwise to the app route.
import fs from "node:fs";
import path from "node:path";
import { ORIGIN, PAGES_DIR, load, fail, fullName, clean, withoutTerms, updatedOn, appUrl, summary, collections, skus, storeUrl, writer } from "./build-lib.mjs";

const OUT = process.argv[2];
if (!OUT) fail("usage: build-seo.mjs <site dir>");
const D = load(OUT);
const { products, config: C, brand: B, catalogs, colorways } = D;
const site = writer(OUT);
const emit = (f, s) => { D.assertPublic(f, s); site.put(f, s); };

const hasPage = (p) => fs.existsSync(path.join(OUT, PAGES_DIR, p.slug, "index.html"));
const link = (p) => ORIGIN + (hasPage(p) ? `/${PAGES_DIR}/${p.slug}/` : appUrl(p));
const newest = products.map(updatedOn).sort().pop();
const text = (s) => withoutTerms(s);
const files = (n) => n + (n === 1 ? " file" : " files");

emit("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${[[`${ORIGIN}/`, newest], ...products.filter(hasPage).map((p) => [link(p), updatedOn(p)])]
    .map(([loc, d]) => `  <url><loc>${loc}</loc>${d ? `<lastmod>${d}</lastmod>` : ""}</url>`).join("\n")}
</urlset>
`);

const head = `# Stündenglass Brand Assets Portal

> Official Stündenglass brand and product assets for retailers, distributors and press: product photography, lifestyle images, logos, video, catalogs and sales documents. No login is needed. This is not a store; to shop, go to https://stundenglass.com/.

${C.usageNote}
`;
const catalogList = catalogs.map((c) => `- [${c.title} (${c.region}), PDF](${ORIGIN}/${c.file})`).join("\n");
const contact = `## Contact

- Asset, press and marketing-material requests: ${C.requestEmail}
- Product support: ${C.support.email}, ${C.support.phone} (${C.support.hours})
- [FAQ](${B.faqUrl})
- [Warranty information](${B.warrantyUrl})
`;

emit("llms.txt", `${head}
## Assets by product

${products.map((p) => {
    const d = (p.info || {}).description;
    return `- [${fullName(p)}](${link(p)}): ${d ? text(d) : p.isLogo ? "Official logo files." : "Photos, videos and documents for " + collections(p).join(", ") + "."}`;
  }).join("\n")}

## Catalogs

${catalogList}

${contact}
## Optional

- [Full reference](${ORIGIN}/llms-full.txt): SKUs, specs, box contents and downloads for every product
`);

const table = (rows, upc) => rows.map((r) => `- ${r.name}: SKU ${r.sku}${upc && r.upc ? `, UPC ${r.upc}` : ""}`).join("\n");
const block = (title, body) => (body ? `\n### ${title}\n\n${body}\n` : "");
const list = (a) => a.map((x) => `- ${x}`).join("\n");

emit("llms-full.txt", `${head}
Last asset update: ${newest}. This file covers every product on the portal. The short version is ${ORIGIN}/llms.txt.

${products.map((p) => {
    const i = p.info || {}, s = skus(p, colorways), store = storeUrl(p), cols = collections(p);
    const specs = [["Dimensions", i.dimensions], ["Unit weight", i.unitWeight], ["Units per case", i.caseUnits], ["Case weight", i.caseWeight],
      ["Case dimensions", i.caseDimensions], ["Units per pallet", i.palletUnits], ["Pallet weight", i.palletWeight], ["HTS code", i.htsCode]]
      .filter(([, v]) => v && v !== "N/A").map(([k, v]) => `${k}: ${v}`);
    const vids = (p.videos || []).filter((v) => v.youtube && clean(v.title)).map((v) => `[${v.title}](${v.youtube})`);
    return `## ${fullName(p)}

- Assets: ${link(p)}${store ? `\n- On stundenglass.com: ${store}` : ""}
${updatedOn(p) ? `- Last updated: ${updatedOn(p)}\n` : ""}${(i.fullDescription || [i.description]).filter(Boolean).map(text).filter(Boolean).map((x) => `\n${x}\n`).join("")}`
      + block("Highlights", list((i.highlights || []).filter((h) => clean(h) && text(h) === h)))
      + block("Downloads", list(summary(p).map((x) => `${x.label}: ${files(x.count)}`)))
      + block(p.isCategory ? "Asset folders" : "Colors and collections with their own folder", list(cols))
      + block("SKUs", table(s.main, true))
      + block(p.isCategory ? "Accessory and part SKUs" : "Accessories and parts", table(s.parts))
      + block("Specs", list(specs))
      + block("In the box", list(((i.box || {}).contents || []).filter(clean)))
      + block("How-to videos", list(vids));
  }).join("\n")}
## Catalogs

${catalogList}

## Brand basics

- Colors: ${B.colors.map((c) => `${c.name} ${c.hex}`).join(", ")}
- Fonts: ${B.fonts.map((f) => `${f.name} (${f.role})`).join(", ")}
- Official accounts: ${B.social.map((s) => `[${s.network}](${s.url})`).join(", ")}

${contact}`);

console.log(`SEO files: ${site.count} written, ${products.length} products, ${D.unlistedCount} unlisted product(s) left out`);
