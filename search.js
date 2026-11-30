// Client-side static search: postings shards + paragraph meta + morphology maps.
const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E8\u06EA-\u06ED]/g;
function normalizeArabic(s) {
  return String(s || "").replace(TASHKEEL, "").replace(/\u0640/g, "")
    .replace(/[\u0622\u0623\u0625\u0671]/g, "\u0627")
    .replace(/\u0649/g, "\u064A").replace(/\u0629/g, "\u0647")
    .replace(/\u0624/g, "\u0648").replace(/\u0626/g, "\u064A")
    .replace(/[\u200C-\u200F\u202A-\u202E]/g, "")
    .replace(/\s+/g, " ").trim();
}
function hexPrefix(token) {
  const cps = [...token];
  if (cps.length < 2) return "misc";
  return cps.slice(0, 2).map((c) => c.codePointAt(0).toString(16).padStart(4, "0")).join("");
}
async function gunzip(buf) {
  const ds = new DecompressionStream("gzip");
  return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer());
}
async function fetchBuffer(url) {
  const res = await fetch(url + ".gz");
  if (!res.ok) return null;
  return await gunzip(await res.arrayBuffer());
}
function readVarint(buf, state) {
  let n = 0, shift = 0;
  while (true) {
    const b = buf[state.i++];
    n |= (b & 0x7f) << shift;
    if (b < 0x80) return n;
    shift += 7;
  }
}
const postingsCache = new Map();
async function loadPostings(prefixName) {
  if (postingsCache.has(prefixName)) return postingsCache.get(prefixName);
  const buf = await fetchBuffer(`index/postings2/${prefixName}.bin`);
  const map = new Map();
  if (buf) {
    const state = { i: 0 };
    while (state.i < buf.length) {
      const tl = readVarint(buf, state);
      const token = new TextDecoder().decode(buf.subarray(state.i, state.i + tl));
      state.i += tl;
      const n = readVarint(buf, state);
      const ids = new Int32Array(n);
      let prev = 0;
      for (let k = 0; k < n; k++) { prev += readVarint(buf, state); ids[k] = prev; }
      map.set(token, ids);
    }
  }
  postingsCache.set(prefixName, map);
  return map;
}
const rootPostingsCache = new Map();
async function loadRootPostings(prefixName) {
  if (rootPostingsCache.has(prefixName)) return rootPostingsCache.get(prefixName);
  const buf = await fetchBuffer(`index/rootpostings/${prefixName}.bin`);
  const map = new Map();
  if (buf) {
    const state = { i: 0 };
    while (state.i < buf.length) {
      const rl = readVarint(buf, state);
      const root = new TextDecoder().decode(buf.subarray(state.i, state.i + rl));
      state.i += rl;
      const n = readVarint(buf, state);
      const ids = new Int32Array(n);
      let prev = 0;
      for (let k = 0; k < n; k++) { prev += readVarint(buf, state); ids[k] = prev; }
      map.set(root, ids);
    }
  }
  rootPostingsCache.set(prefixName, map);
  return map;
}
function unionInto(acc, ids) { for (const id of ids) acc.add(id); }
async function postingsForToken(token) {
  const shard = await loadPostings(hexPrefix(token));
  const exact = shard.get(token);
  if (exact) return { ids: exact, via: "exact" };
  // prefix expansion (Arabic morphology approximation): tokens starting with the query token
  const out = new Set();
  for (const [t, ids] of shard) if (t.startsWith(token) || token.startsWith(t)) unionInto(out, ids);
  return { ids: [...out].sort((a, b) => a - b), via: out.size ? "prefix" : "none" };
}
const morphCache = new Map();
async function loadJsonBr(url) {
  if (morphCache.has(url)) return morphCache.get(url);
  const buf = await fetchBuffer(url);
  let obj = null;
  if (buf) obj = JSON.parse(new TextDecoder().decode(buf));
  morphCache.set(url, obj);
  return obj;
}
async function rootsForToken(token) {
  const map = await loadJsonBr(`index/morph/token2root/${hexPrefix(token)}.json`);
  return map?.[token] || [];
}
async function tokensForRoot(root) {
  const map = await loadJsonBr(`index/morph/root2token/${hexPrefix(root)}.json`);
  return map?.[root] || [];
}
async function expandTerm(term, mode) {
  const ids = new Set();
  if (mode === "root") {
    const roots = await rootsForToken(term);
    for (const r of roots) {
      const map = await loadRootPostings(hexPrefix(r));
      const ids2 = map.get(r);
      if (ids2) unionInto(ids, ids2);
    }
    return { ids: [...ids].sort((a, b) => a - b), via: "root" };
  }
  const p = await postingsForToken(term);
  return { ids: p.ids, via: p.via };
}
function intersect(a, b) {
  const set = new Set(a);
  return b.filter((x) => set.has(x));
}
const metaCache = new Map();
async function loadMetaBlock(block) {
  if (metaCache.has(block)) return metaCache.get(block);
  const buf = await fetchBuffer(`index/meta/block-${block}.bin`);
  const map = new Map();
  if (buf) {
    const state = { i: 0 };
    while (state.i < buf.length) {
      const pid = readVarint(buf, state), bid = readVarint(buf, state), part = readVarint(buf, state), page = readVarint(buf, state);
      const sl = readVarint(buf, state);
      const snip = new TextDecoder().decode(buf.subarray(state.i, state.i + sl));
      state.i += sl;
      map.set(pid, { pid, bid, part, page, snip });
    }
  }
  metaCache.set(block, map);
  return map;
}
async function hydrate(ids, limit) {
  const out = [];
  const seenIds = new Set();
  for (const pid of ids.slice(0, limit)) {
    const block = Math.floor(pid / 8192);
    const map = await loadMetaBlock(block);
    const rec = map.get(pid);
    if (rec && !seenIds.has(pid)) { seenIds.add(pid); out.push(rec); }
  }
  return out;
}
async function metaFor(pid) { const block = Math.floor(pid / 8192); const map = await loadMetaBlock(block); return map.get(pid) || null; }
window.staticSearch = { normalizeArabic, loadPostings, loadRootPostings, postingsForToken, expandTerm, intersect, hydrate, hexPrefix, metaFor };
