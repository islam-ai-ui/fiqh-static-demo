const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const S = () => window.staticSearch;

async function gunzip(buf) {
  const ds = new DecompressionStream("gzip");
  return new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(ds)).arrayBuffer());
}
async function fetchJson(url) {
  const res = await fetch(url + ".json.gz");
  if (!res.ok) throw new Error("load failed " + url + " " + res.status);
  return JSON.parse(new TextDecoder().decode(await gunzip(await res.arrayBuffer())));
}
async function fetchJsonOpt(url) {
  try { return await fetchJson(url); } catch { return null; }
}

let catalog = null;
let current = { book: null, part: 1, parts: 1 };
const bookTitle = new Map();

async function boot() {
  catalog = await fetchJson("data/catalog");
  for (const b of catalog.books) bookTitle.set(b.id, b.title);
  $("#bust").textContent = "بني " + (catalog.builtAt || "").slice(0, 16).replace("T", " ");
  $("#books").innerHTML = catalog.books.map((b) =>
    `<a href="#" data-book="${b.id}">${esc(b.title)}<small>${esc(b.author || "")} · ${b.parts} أجزاء</small></a>`).join("");
  $("#books").addEventListener("click", (e) => {
    const a = e.target.closest("a[data-book]");
    if (!a) return;
    e.preventDefault();
    openBook(+a.dataset.book, 1);
  });
  $("#searchForm").addEventListener("submit", (e) => { e.preventDefault(); runSearch($("#q").value.trim(), $("#mode").value); });
  wireTabs();
  const hash = location.hash;
  const m = /#b=(\d+)&part=(\d+)(?:&pid=(\d+))?/.exec(hash);
  if (m) openBook(+m[1], +m[2], m[3] ? +m[3] : null);
}

function pageHtml(pg, ann) {
  const links = ann?.links || {};
  const seealso = ann?.seealso || {};
  const paras = (pg.p || []).map((p) => {
    const cls = p.k === 1 ? "para k1" : "para";
    const marg = (p.m || []).length
      ? `<div class="margins">${(p.m || []).map((m) => `<div class="margin">${esc(m.t)}</div>`).join("")}</div>`
      : "";
    const chips = (links[p.i] || []).map((c) => `<span class="chip" title="${esc(c[2] || "")}">${esc(c[2] || "•")}</span>`).join("");
    const sa = (seealso[p.i] || []).length;
    const annHtml = chips ? `<div class="chips">${chips}${sa ? `<span class="chip sa">انظر أيضا ${sa.toLocaleString("ar-EG")}</span>` : ""}</div>` : "";
    return `<div class="${cls}" id="p-${p.i}" data-pid="${p.i}">${esc(p.t)}</div>${annHtml}${marg}`;
  }).join("");
  return `<div class="page" id="page-${pg.n}"><div class="pageno">صفحة ${pg.n}</div>${paras}</div>`;
}

async function openBook(bookId, part, pid) {
  const st = $("#status"); if (st) st.textContent = "…تحميل الجزء";
  try {
    const [d, links, seealso] = await Promise.all([
      fetchJson("data/books/" + bookId + "/part-" + part),
      fetchJsonOpt("data/ann/links/" + bookId + "/part-" + part),
      fetchJsonOpt("data/ann/seealso/" + bookId + "/part-" + part),
    ]);
    current = { book: bookId, part, parts: d.book.parts || 1 };
    const ann = { links: links || {}, seealso: seealso || {} };
    const pages = d.pages.map((pg) => pageHtml(pg, ann)).join("");
    $("#reader").innerHTML = `
      <div class="bookhead"><div class="t">${esc(d.book.t)}</div>
        <div class="s">${esc(d.book.a || "")}${d.book.pub ? " · " + esc(d.book.pub) : ""}</div></div>
      <div class="parthead">الجزء ${part}</div>
      ${pages}
      <div class="nav">
        <button id="prev" ${part <= 1 ? "disabled" : ""}>الجزء السابق</button>
        <button id="next" ${part >= current.parts ? "disabled" : ""}>الجزء التالي</button>
      </div>`;
    $("#prev").onclick = () => current.part > 1 && openBook(bookId, part - 1);
    $("#next").onclick = () => current.part < current.parts && openBook(bookId, part + 1);
    history.replaceState(null, "", `#b=${bookId}&part=${part}${pid ? "&pid=" + pid : ""}`);
    if (pid) {
      const el = document.getElementById("p-" + pid);
      if (el) { el.scrollIntoView({ block: "center" }); el.classList.add("hit"); }
      else { $("#reader").scrollTop = 0; }
    } else {
      $("#reader").scrollTop = 0;
    }
    document.title = d.book.t + " — جامع الفقه";
  } catch (err) {
    const st2 = $("#status");
    if (st2) st2.textContent = "تعذر التحميل: " + err.message;
    else { $("#reader").insertAdjacentText("afterbegin", "تعذر التحميل: " + err.message); }
    console.error(err);
  }
}

async function runSearch(query, mode) {
  if (!query) return;
  $("#status").textContent = "…بحث";
  const terms = S().normalizeArabic(query).split(" ").filter((t) => t.length > 1);
  if (!terms.length) { $("#search").textContent = "أدخل كلمة"; return; }
  const t0 = performance.now();
  const perTerm = [];
  for (const t of terms) perTerm.push((await S().expandTerm(t, mode === "root" ? "root" : mode)).ids);
  let ids = perTerm[0] || [];
  if (mode === "any") { const set = new Set(); for (const a of perTerm) for (const x of a) set.add(x); ids = [...set].sort((a, b) => a - b); }
  else for (let k = 1; k < perTerm.length; k++) ids = S().intersect(ids, perTerm[k]);
  const taken = ids.slice(0, 40);
  const records = await S().hydrate(taken, 40);
  const ms = Math.round(performance.now() - t0);
  const total = ids.length;
  const rows = records.map((r) => `
    <div class="result" data-book="${r.bid}" data-part="${r.part}" data-pid="${r.pid}">
      <div class="rt">${esc(bookTitle.get(r.bid) || "كتاب " + r.bid)} <span class="rp">· جزء ${r.part} · صفحة ${r.page}</span></div>
      <div class="rs">${highlight(esc(r.snip), terms)}</div>
    </div>`).join("");
  $("#reader").innerHTML = `<div class="searchhead">نتائج «${esc(query)}» — ${total.toLocaleString("ar-EG")} موضع · ${ms}ms ${total > taken.length ? "(أول " + records.length + ")" : ""}</div>${rows || '<div class="status">لا نتائج</div>'}`;
  $("#reader").scrollTop = 0;
  $("#reader").querySelectorAll(".result").forEach((el) => el.addEventListener("click", () => openBook(+el.dataset.book, +el.dataset.part, +el.dataset.pid)));
}

function highlight(html, terms) {
  let out = html;
  for (const t of terms) {
    if (t.length < 2) continue;
    out = out.replace(new RegExp("(" + t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ")", "g"), '<mark>$1</mark>');
  }
  return out;
}

boot().catch((e) => { $("#status").textContent = "خطأ في التحميل: " + e.message; console.error(e); });


// ---------------- sidebar tabs: books / topics / stats ----------------
let topicsState = null;
let statsLoaded = false;

function wireTabs() {
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
      const tab = btn.dataset.tab;
      for (const p of document.querySelectorAll(".pane")) p.hidden = true;
      const pane = document.getElementById(tab === "books" ? "books" : tab === "topics" ? "topicsPane" : "statsPane");
      if (pane) pane.hidden = false;
      if (tab === "topics") loadTopics();
      if (tab === "stats") loadStats();
    });
  });
}

async function loadTopics() {
  if (topicsState) return;
  $("#topicsPane").innerHTML = '<div class="status">…تحميل الفهرس</div>';
  const data = await fetchJson("data/topics");
  const children = new Map();
  const byId = new Map();
  for (const n of data.nodes) { byId.set(n.i, n); if (!children.has(n.p)) children.set(n.p, []); children.get(n.p).push(n); }
  for (const arr of children.values()) arr.sort((a, b) => a.i - b.i);
  topicsState = { children, byId };
  const roots = children.get(0) || children.get(null) || [];
  const pane = $("#topicsPane");
  pane.innerHTML = "";
  for (const n of roots) pane.appendChild(topicNode(n, 1));
}

function topicNode(node, depth) {
  const kids = topicsState.children.get(node.i) || [];
  const row = document.createElement("div");
  row.className = "tnode";
  const btn = document.createElement("button");
  btn.innerHTML = (kids.length ? '<span aria-hidden="true">▸ </span>' : '<span aria-hidden="true">· </span>') + esc(node.t || "");
  row.appendChild(btn);
  if (node.d) {
    const jump = document.createElement("button");
    jump.textContent = "↗";
    jump.title = "افتح الموضع في القارئ";
    jump.style.cssText = "float:inline-end;color:#7a2e1e;width:auto";
    jump.addEventListener("click", async (e) => {
      e.stopPropagation();
      const rec = await S().metaFor(node.d);
      if (rec) openBook(rec.bid, rec.part, rec.pid);
    });
    btn.style.width = "calc(100% - 28px)";
    row.appendChild(jump);
  }
  const wrap = document.createElement("div");
  wrap.className = "kids";
  row.appendChild(wrap);
  let built = false;
  btn.addEventListener("click", () => {
    if (kids.length) {
      if (!built) { for (const k of kids) wrap.appendChild(topicNode(k, depth + 1)); built = true; }
      row.classList.toggle("open");
      btn.querySelector("span").textContent = row.classList.contains("open") ? "▾ " : "▸ ";
    } else if (node.d) {
      btn.dispatchEvent(new MouseEvent("click"));
      S().metaFor(node.d).then((rec) => rec && openBook(rec.bid, rec.part, rec.pid));
    }
  });
  return row;
}

async function loadStats() {
  if (statsLoaded) return;
  const st = await fetchJson("data/stats");
  const cards = [
    ["الكتب", st.books], ["المؤلفون", st.authors], ["الأجزاء/الصفحات", st.pages],
    ["الفقرات", st.paragraphs], ["موضوعات الفهرس", st.topics], ["الهوامش", st.margins],
    ["الوسوم", st.tags], ["إحالات الفهرس", st.tagLinks], ["مواضع الاستشهاد", st.citationSpans],
    ["انظر أيضا", st.seeAlso], ["صفحات المجلات", st.journalPages], ["تراجم", st.biographies],
  ];
  $("#statsPane").innerHTML = '<div class="statgrid">' + cards.map(([k, v]) =>
    `<div class="statcard"><b>${Number(v).toLocaleString("ar-EG")}</b><span>${esc(k)}</span></div>`).join("") + "</div>";
  statsLoaded = true;
}
