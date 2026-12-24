/* Fake Dropbox for dropbox-sync.test.mjs. Loaded with `node --import`, so the real
   sync script runs unmodified. State comes from the JSON file in MOCK_STATE:
     products: { "<shared link>": { files: [{path,name,id,hash,size,modified}], folders: [{path,id}] } }
     catalogs: { "<shared link>": { name, rev, size } }
     fail:     { "<product or catalog link>|<path>": "<error tag>" | 500 }
     cut:      true  → downloads drop partway
     onList:   { path, cmd }  → run a shell command when that folder is listed */
import { readFileSync, appendFileSync } from "node:fs";
import { execSync } from "node:child_process";

const state = JSON.parse(readFileSync(process.env.MOCK_STATE, "utf8"));
const fail = state.fail || {};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status });
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...a) => realTimeout(fn, Math.min(ms, 5), ...a);   // no real backoff waits

function failure(key) {
  const f = fail[key];
  if (!f) return null;
  return typeof f === "number" ? json({ error_summary: "internal" }, f) : json({ error_summary: f + "/.." }, 409);
}

globalThis.fetch = async (url, opts) => {
  url = String(url);
  const body = typeof opts.body === "string" ? JSON.parse(opts.body) : {};
  const arg = JSON.parse((opts.headers || {})["Dropbox-API-Arg"] || "{}");
  appendFileSync(process.env.MOCK_STATE + ".log", url.split("/2/").pop() + " " + (body.path ?? arg.path ?? "") + "\n");
  if (url.includes("oauth2/token")) return json({ access_token: "mock" });
  if (url.includes("get_shared_link_metadata")) {
    const c = state.catalogs[body.url];
    return failure(body.url + "|") || json({ ".tag": "file", ...c });
  }
  if (url.includes("files/list_folder")) {
    const link = body.shared_link.url, at = body.path;
    if (state.onList && state.onList.path === at) { execSync(state.onList.cmd, { stdio: "pipe" }); delete state.onList; }
    const bad = failure(link + "|" + at);
    if (bad) return bad;
    const p = state.products[link] || { files: [], folders: [] };
    const parent = (x) => x.slice(0, x.lastIndexOf("/"));
    return json({ has_more: false, entries: [
      ...p.folders.filter((f) => parent(f.path) === at).map((f) => ({ ".tag": "folder", name: f.path.split("/").pop(), id: f.id })),
      ...p.files.filter((f) => f.path === at).map((f) => ({ ".tag": "file", name: f.name, id: f.id, content_hash: f.hash, size: f.size, server_modified: f.modified })),
    ] });
  }
  if (url.includes("create_shared_link")) return json({ url: `https://www.dropbox.com/scl/fi/${body.path.slice(3)}?rlkey=x&dl=0` });
  if (url.includes("get_thumbnail_v2")) return new Response("jpeg");
  if (url.includes("get_shared_link_file")) {
    const size = (state.catalogs[arg.url] || {}).size || 1;
    if (state.cut === "short") return new Response("x".repeat(size - 1));   // ends early, no error
    if (!state.cut) return new Response("x".repeat(size));
    return new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("%PDF")); realTimeout(() => c.error(new Error("ECONNRESET")), 10); } }));
  }
  throw new Error("unmocked " + url);
};
