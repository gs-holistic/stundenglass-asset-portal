/* Runs the real sync against a fake Dropbox and a throwaway git remote.
     node --test scripts/test/dropbox-sync.test.mjs
   Never contacts Dropbox or GitHub. To compare another version of the sync, set
   SYNC_SCRIPT and SYNC_WORKFLOW to its files. */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, cpSync, copyFileSync, writeFileSync, readFileSync, existsSync, readdirSync, rmSync, statSync, chmodSync, truncateSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const SCRIPT = process.env.SYNC_SCRIPT || join(ROOT, "scripts/dropbox-sync.mjs");
const WORKFLOW = process.env.SYNC_WORKFLOW || join(ROOT, ".github/workflows/dropbox-sync.yml");
const src = readFileSync(SCRIPT, "utf8");
const linkOf = (slug) => new RegExp(`slug: "${slug}"[^\\n]*?link: "([^"]+)"`).exec(src)[1];
const GRAVITY = linkOf("gravity-infusers"), KHALIFA = linkOf("khalifa-gravity-infuser"), MODUL = linkOf("modul");
const CATALOGS = [...src.matchAll(/\{ link: "([^"]+scl\/fi[^"]+)" \}/g)].map((m) => m[1]);

// The job's last step, exactly as the workflow has it.
const lastStep = readFileSync(WORKFLOW, "utf8").split("        run: |\n").pop().replace(/^ {10}/gm, "");

const parse = (text) => JSON.parse(text.replace(/^\s*window\.PORTAL_SYNCED\s*=\s*/, "").replace(/;\s*$/, ""));
const count = (synced, name) => Object.fromEntries(Object.entries(synced[name].folders).map(([k, v]) => [k, v.length]));

function sandbox(t) {
  const dir = mkdtempSync(join(process.env.TEST_TMP || tmpdir(), "sync-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "repo"), remote = join(dir, "remote.git"), stateFile = join(dir, "state.json");
  const git = (...a) => execFileSync("git", ["-C", repo, ...a], { stdio: "pipe", maxBuffer: 1e9 }).toString().trim();
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  mkdirSync(join(repo, "scripts"), { recursive: true });
  mkdirSync(join(repo, "assets/data"), { recursive: true });
  mkdirSync(join(repo, "assets/synced"), { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "user.name", "t"); git("config", "user.email", "t@example.com");
  git("remote", "add", "origin", "file://" + remote);
  copyFileSync(SCRIPT, join(repo, "scripts/dropbox-sync.mjs"));
  writeFileSync(join(repo, "assets/data/synced.js"), "window.PORTAL_SYNCED = {};\n");
  writeFileSync(join(repo, "app.js"), "v1\n");
  const publish = () => { git("add", "-A"); git("commit", "-qm", "seed"); git("push", "-q", "-u", "origin", "main"); };
  function job(state) {   // the sync, then the workflow's last step if the sync passed
    writeFileSync(stateFile, JSON.stringify(state));
    rmSync(stateFile + ".log", { force: true });
    const env = { ...process.env, MOCK_STATE: stateFile, GITHUB_REF_NAME: "main", ALLOW_SHRINK: state.allowShrink || "",
      DROPBOX_APP_KEY: "k", DROPBOX_APP_SECRET: "s", DROPBOX_REFRESH_TOKEN: "r" };
    const a = spawnSync(process.execPath, ["--import", join(ROOT, "scripts/test/mock-dropbox.mjs"), "scripts/dropbox-sync.mjs"], { cwd: repo, env });
    const b = a.status ? null : spawnSync("bash", ["-e", "-c", lastStep], { cwd: repo, env });
    return { code: a.status || b.status, log: [a.stdout, a.stderr, b && b.stdout, b && b.stderr].join(""), calls: readFileSync(stateFile + ".log", "utf8") };
  }
  const live = () => parse(git("--git-dir", remote, "show", "main:assets/data/synced.js"));
  const inRemote = (p) => spawnSync("git", ["--git-dir", remote, "cat-file", "-e", "main:" + p]).status === 0;
  return { dir, repo, remote, git, publish, job, live, inRemote };
}

const photos = (path, n, tag = path) => Array.from({ length: n }, (_, i) =>
  ({ path, name: `${tag.replace(/\W/g, "")}_${i}.jpg`, id: `id:${tag}${i}`, hash: `h${tag.replace(/\W/g, "")}${i}`, size: 1, modified: "2026-01-02T00:00:00Z" }));
const dirs = (...paths) => paths.map((path) => ({ path, id: "id:folder" + path }));

const base = () => ({
  products: {
    [GRAVITY]: { folders: dirs("/Black", "/Black/Product Photos", "/Black/Videos", "/Gold", "/Red"),
      files: [...photos("/Black/Product Photos", 6), ...photos("/Black/Videos", 3), ...photos("/Gold", 20), ...photos("/Red", 5)] },
    [KHALIFA]: { folders: dirs("/Product Photos"), files: photos("/Product Photos", 4, "/K") },
    [MODUL]: { folders: dirs("/Clear"), files: photos("/Clear", 3) },
  },
  catalogs: Object.fromEntries(CATALOGS.map((l, i) => [l, { name: `Catalog-${i}.pdf`, rev: `rev${i}`, size: 1000 + i }])),
});
function seeded(t) {
  const s = sandbox(t);
  s.publish();
  const r = s.job(base());
  assert.equal(r.code, 0, r.log);
  return s;
}
const G = "Gravity Infusers";

test("a run with no Dropbox changes makes no commit", (t) => {
  const s = seeded(t), before = s.git("rev-parse", "HEAD");
  const r = s.job(base());
  assert.equal(r.code, 0, r.log);
  assert.equal(s.git("rev-parse", "HEAD"), before);
  assert.equal(s.git("status", "--porcelain"), "");
  assert.doesNotMatch(r.calls, /create_shared_link/);   // links come from the cache
});

test("rejected pushes end red, and the next run publishes the work", (t) => {
  const s = seeded(t), st = base(), hook = join(s.remote, "hooks/pre-receive");
  st.products[GRAVITY].files.push(...photos("/Red", 2, "/New"));
  writeFileSync(hook, "#!/bin/sh\nexit 1\n"); chmodSync(hook, 0o755);
  const r = s.job(st);
  assert.notEqual(r.code, 0, "job was green with unpublished commits");
  rmSync(hook);
  s.git("reset", "-q", "--hard", "origin/main");   // each Actions run starts from a fresh checkout
  assert.equal(s.job(st).code, 0);
  assert.equal(count(s.live(), G).Red, 7);
});

test("a push that is rejected at first still gets through", (t) => {
  const s = seeded(t), st = base(), hook = join(s.remote, "hooks/pre-receive");
  st.products[GRAVITY].files.push(...photos("/Red", 2, "/New"));
  writeFileSync(hook, `#!/bin/sh\necho x >> "${s.dir}/n"\n[ $(wc -l < "${s.dir}/n") -gt 5 ]\n`); chmodSync(hook, 0o755);
  const r = s.job(st);
  assert.equal(r.code, 0, r.log);
  assert.equal(count(s.live(), G).Red, 7);
});

for (const clash of [false, true]) {
  test(`someone pushes mid-run${clash ? " and touches synced.js too" : ""}: both survive`, (t) => {
    const s = seeded(t), st = base(), other = join(s.dir, "other");
    s.git("fetch", "-q", "--depth", "1", "origin", "main");   // Actions checks out one commit
    assert.equal(s.git("rev-parse", "--is-shallow-repository"), "true");
    st.products[GRAVITY].files.push(...photos("/Red", 2, "/New"));
    const edit = clash ? `&& sed -i.bak 's/Red_/CLASH_/' assets/data/synced.js && rm assets/data/synced.js.bak` : "";
    st.onList = { path: "/Gold", cmd: `git clone -q "${s.remote}" "${other}" && cd "${other}" && echo v2 > app.js ${edit} && git add -A && git -c user.name=o -c user.email=o@example.com commit -qm code && git push -q` };
    const r = s.job(st);
    assert.equal(r.code, 0, r.log);
    assert.equal(s.git("--git-dir", s.remote, "show", "main:app.js"), "v2");
    assert.match(s.git("--git-dir", s.remote, "log", "--format=%s", "main"), /^code$/m);
    assert.equal(count(s.live(), G).Red, 7);
    assert.ok(!JSON.stringify(s.live()).includes("CLASH_"));
  });
}

for (const [label, err] of [["is unreadable", "path/no_permission"], ["keeps returning 500", 500]]) {
  test(`a folder that ${label} keeps its files, the rest is published, and the run is red`, (t) => {
    const s = seeded(t), st = base(), before = s.live();
    st.fail = { [GRAVITY + "|/Black"]: err };
    st.products[MODUL].files.push(...photos("/Clear", 1, "/New"));
    const r = s.job(st);
    assert.notEqual(r.code, 0, "skipped folder left the job green");
    assert.match(r.log, /Gravity Infusers \/ Black/);
    assert.deepEqual(s.live()[G], before[G]);                                     // identical, same order
    assert.equal(JSON.stringify(s.live()[G]), JSON.stringify(before[G]));
    for (const f of before[G].folders["Black / Product Photos"]) assert.ok(s.inRemote(f.thumb), f.thumb);
    assert.equal(count(s.live(), "Modül").Clear, 4);                              // later product still published
    const again = s.job(base());                                                  // healthy again
    assert.equal(again.code, 0, again.log);
  });
}

test("a dead product link keeps the product, publishes the rest, and the run is red", (t) => {
  const s = seeded(t), st = base(), before = s.live();
  st.fail = { [GRAVITY + "|"]: "shared_link_not_found" };
  st.products[MODUL].files.push(...photos("/Clear", 1, "/New"));
  const r = s.job(st);
  assert.notEqual(r.code, 0);
  assert.deepEqual(s.live()[G], before[G]);
  assert.equal(count(s.live(), "Modül").Clear, 4);
});

test("a dead catalog link keeps the catalog and its PDF, and the run is red", (t) => {
  const s = seeded(t), st = base(), before = s.live();
  st.fail = { [CATALOGS[1] + "|"]: "shared_link_not_found" };
  const r = s.job(st);
  assert.notEqual(r.code, 0);
  assert.deepEqual(s.live().Catalogs, before.Catalogs);
  assert.ok(s.inRemote("assets/synced/catalogs/files/rev1.pdf"));
});

test("deleted and renamed folders still disappear, on a green run", (t) => {
  const s = seeded(t), st = base(), p = st.products[GRAVITY];
  const gone = s.live()[G].folders.Red[0].thumb;
  p.folders = p.folders.filter((f) => f.path !== "/Red").map((f) => ({ ...f, path: f.path.replace("/Gold", "/Rose Gold") }));
  p.files = p.files.filter((f) => f.path !== "/Red").map((f) => ({ ...f, path: f.path.replace("/Gold", "/Rose Gold") }));
  const urls = s.live()[G].folders.Gold.map((f) => f.url);
  const r = s.job(st);
  assert.equal(r.code, 0, r.log);
  assert.deepEqual(Object.keys(count(s.live(), G)).sort(), ["Black / Product Photos", "Black / Social Videos", "Rose Gold"]);
  assert.deepEqual(s.live()[G].folders["Rose Gold"].map((f) => f.url), urls);     // same links after a rename
  assert.ok(!s.inRemote(gone));
});

test("a folder deleted in the same run as another is unreadable still disappears", (t) => {
  const s = seeded(t), st = base(), p = st.products[GRAVITY];
  p.folders = p.folders.filter((f) => f.path !== "/Red");
  st.fail = { [GRAVITY + "|/Black"]: "path/no_permission" };
  assert.notEqual(s.job(st).code, 0);
  assert.deepEqual(Object.keys(count(s.live(), G)), ["Black / Product Photos", "Black / Social Videos", "Gold"]);
});

test("a Dropbox outage keeps everything and gives up quickly", (t) => {
  const s = seeded(t), st = base(), before = s.live();
  st.fail = Object.fromEntries([...src.matchAll(/link: "([^"]+)"/g)].map((m) => [m[1] + "|", 500]));
  const r = s.job(st);
  assert.notEqual(r.code, 0);
  assert.deepEqual(s.live(), before);
  assert.ok(r.calls.split("\n").length < 30, r.calls);
});

for (const cut of ["drop", "short"]) {
  test(`a catalog download that ends early (${cut}) is not published, and the next run repairs it`, (t) => {
    const s = seeded(t), st = base(), before = s.live().Catalogs;
    st.catalogs[CATALOGS[0]] = { name: "Catalog-0.pdf", rev: "rev0b", size: 2000 };
    st.cut = cut;
    const r = s.job(st);
    assert.notEqual(r.code, 0, "broken download left the job green");
    assert.deepEqual(s.live().Catalogs, before);
    assert.deepEqual(readdirSync(join(s.repo, "assets/synced/catalogs/files")).sort(), ["rev0.pdf", "rev1.pdf", "rev2.pdf", "rev3.pdf"]);
    delete st.cut;
    assert.equal(s.job(st).code, 0);
    assert.match(s.live().Catalogs.folders.Catalogs[0].file, /rev0b\.pdf$/);
    assert.equal(statSync(join(s.repo, "assets/synced/catalogs/files/rev0b.pdf")).size, 2000);
    assert.ok(!s.inRemote("assets/synced/catalogs/files/rev0.pdf"));
  });
}

test("a partial catalog PDF committed by an older sync is repaired", (t) => {
  const s = seeded(t), f = join(s.repo, "assets/synced/catalogs/files/rev2.pdf");
  truncateSync(f, 16); s.publish();
  assert.equal(s.job(base()).code, 0);
  assert.equal(statSync(f).size, 1002);
});

test("link caches drop deleted ids, but only on a complete run", (t) => {
  const s = seeded(t), st = base(), p = st.products[GRAVITY];
  const cache = () => Object.keys(JSON.parse(readFileSync(join(s.repo, "assets/synced/gravity-infusers/_links.json"), "utf8")));
  p.files = p.files.filter((f) => f.path !== "/Red"); p.folders = p.folders.filter((f) => f.path !== "/Red");
  st.fail = { [MODUL + "|/Clear"]: "path/no_permission" };
  assert.notEqual(s.job(st).code, 0);
  assert.ok(cache().includes("id:/Red0"));
  delete st.fail;
  assert.equal(s.job(st).code, 0);
  assert.ok(!cache().some((id) => id.includes("/Red")));
  assert.equal(cache().length, 29 + 4);
});

test("the shrink guard still refuses a short listing, and prunes nothing", (t) => {
  const s = seeded(t), st = base(), before = s.live();
  st.products[GRAVITY].files = photos("/Red", 5);
  const r = s.job(st);
  assert.notEqual(r.code, 0);
  assert.match(r.log, /REFUSING/);
  assert.deepEqual(s.live()[G], before[G]);
  assert.match(readFileSync(join(s.repo, "assets/synced/gravity-infusers/_links.json"), "utf8"), /id:\/Gold0/);
});

test("a hidden folder leaves the listed page only, without tripping the shrink guard", (t) => {
  const s = sandbox(t), st = base(), p = st.products[GRAVITY];
  p.folders.push(...dirs("/Khalifa V3", "/Khalifa V3/Product Photos"));
  p.files.push(...photos("/Khalifa V3/Product Photos", 60, "/KV"));       // most of the product
  // Already published, as on the live site: seed with the option switched off.
  const script = join(s.repo, "scripts/dropbox-sync.mjs");
  writeFileSync(script, src.replace(/hiddenFolders: \[[^\]]*\], /, "")); s.publish();
  assert.equal(s.job(st).code, 0);
  const shown = s.live()[G];
  assert.equal(shown.folders["Khalifa V3 / Product Photos"].length, 60);
  copyFileSync(SCRIPT, script); s.git("add", "-A"); s.git("commit", "-q", "--allow-empty", "-m", "hide"); s.git("push", "-q");

  // Even if Gravity can't be read at all, the hidden folder goes.
  assert.notEqual(s.job({ ...st, fail: { [GRAVITY + "|"]: "shared_link_not_found" } }).code, 0);
  assert.doesNotMatch(JSON.stringify(s.live()[G]), /Khalifa/);
  const r = s.job(st);
  assert.equal(r.code, 0, r.log);
  assert.doesNotMatch(r.log, /REFUSING/);
  assert.doesNotMatch(JSON.stringify(s.live()[G]), /Khalifa|\/KV/);
  assert.equal(count(s.live(), G).Gold, 20);
  assert.equal(count(s.live(), "Khalifa Gravity Infuser")["Product Photos"], 4);
  assert.ok(!s.inRemote(shown.folders["Khalifa V3 / Product Photos"][0].thumb));
  assert.doesNotMatch(readFileSync(join(s.repo, "assets/synced/gravity-infusers/_links.json"), "utf8"), /Khalifa|KV/);

  // Launch: removing the option brings it back with the same links.
  writeFileSync(script, src.replace(/hiddenFolders: \[[^\]]*\], /, "")); s.git("commit", "-qam", "launch"); s.git("push", "-q");
  assert.equal(s.job(st).code, 0);
  assert.deepEqual(s.live()[G], shown);
});

// Rebuild Dropbox from what this repo has published, so the sync should agree with
// every byte of it. The only expected changes are the hidden folder and stale links.
test("the real published data survives a no-change run byte for byte", (t) => {
  const s = sandbox(t);
  cpSync(join(ROOT, "assets/synced"), join(s.repo, "assets/synced"), { recursive: true });
  copyFileSync(join(ROOT, "assets/data/synced.js"), join(s.repo, "assets/data/synced.js"));
  s.publish();
  const text = readFileSync(join(ROOT, "assets/data/synced.js"), "utf8"), data = parse(text);
  const st = { products: {}, catalogs: {} };
  for (const [, name, slug, link] of src.matchAll(/name: "([^"]+)",\s*slug: "([^"]+)",[\s\S]*?link: "([^"]*)"/g)) {
    const d = data[name], ids = {};
    if (!d || !d.folderLinks) continue;
    const cache = JSON.parse(readFileSync(join(ROOT, `assets/synced/${slug}/_links.json`), "utf8"));
    for (const [id, url] of Object.entries(cache)) (ids[url] ||= []).push(id);
    const idFor = (url) => (ids[url] || ids[url.replace(/dl=1/, "dl=0")] || [])[0];
    const at = (label) => "/" + label.split(" / ").join("/"), flat = Object.keys(d.folders).length === 1 && d.folderLinks[Object.keys(d.folders)[0]] === d.dropbox;
    st.products[link] = {
      folders: flat ? [] : Object.entries(d.folderLinks).map(([k, url]) => ({ path: at(k), id: idFor(url) })),
      files: Object.entries(d.folders).flatMap(([k, files]) => files.map((f) => ({
        path: flat ? "" : at(k), name: `${f.name}.${f.format.toLowerCase()}`, id: idFor(f.url), size: 1, modified: d.updated,
        hash: f.thumb ? f.thumb.split("/").pop().replace(/(-lt2|-svg|-tr)?\.\w+$/, "") : "none" }))),
    };
    for (const x of [...st.products[link].folders, ...st.products[link].files]) assert.ok(x.id, `${name}: no cached id for ${x.path}/${x.name}`);
  }
  const cat = data.Catalogs.folders.Catalogs;
  for (const c of cat) {
    const link = CATALOGS.find((l) => l.replace("dl=0", "dl=1") === c.url), rev = c.file.split("/").pop().replace(".pdf", "");
    st.catalogs[link] = { name: c.name + ".pdf", rev, size: statSync(join(ROOT, c.file)).size };
  }
  const r = s.job(st);
  assert.equal(r.code, 0, r.log);
  const want = parse(text), g = want[G];
  for (const map of [g.folders, g.folderLinks]) for (const k of Object.keys(map)) if (/^Khalifa V3( \/|$)/.test(k)) delete map[k];
  const lines = (x) => x.split("\n"), got = lines(readFileSync(join(s.repo, "assets/data/synced.js"), "utf8"));
  const exp = lines("window.PORTAL_SYNCED = " + JSON.stringify(want, null, 2) + ";\n"), diff = exp.flatMap((l, i) => l === got[i] ? [] : [`${i + 1}: ${l} -> ${got[i]}`]);
  assert.ok(!diff.length && got.length === exp.length, `synced.js differs on ${diff.length} line(s):\n` + diff.slice(0, 20).join("\n"));
  const kept = new Set(JSON.stringify(want).match(/assets\/synced\/[^"]+/g));
  for (const line of s.git("diff", "--name-status", "origin/main~" + (s.git("rev-list", "--count", "HEAD") - 1), "HEAD").split("\n").filter(Boolean)) {   // no lines when the data was already in sync
    const [how, file] = line.split("\t");
    if (file === "assets/data/synced.js" || file.endsWith("_links.json")) assert.equal(how, "M", line);
    else assert.ok(how === "D" && !kept.has(file), "unexpected change: " + line);
  }
  t.diagnostic(r.log.split("\n").filter((l) => /stale|removed/.test(l)).join("\n"));
  const head = s.git("rev-parse", "HEAD");
  assert.equal(s.job(st).code, 0);
  assert.equal(s.git("rev-parse", "HEAD"), head);   // and the run after that changes nothing
});
