"use strict";
/* The Ultimate Book of Shadows: single page app. Vanilla JS, no dependencies.
   All sourced content comes from the catalog API. Personal layer calls live
   under /api/me/ and are always rendered on a separate, labelled surface. */

/* ---------- small helpers ---------- */
function el(tag, cls, text) {
  var n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
function escId(id) { return encodeURIComponent(String(id)); }
function asArray(x, keys) {
  if (Array.isArray(x)) return x;
  if (!x || typeof x !== "object") return [];
  if (keys) { for (var i = 0; i < keys.length; i++) { if (Array.isArray(x[keys[i]])) return x[keys[i]]; } }
  for (var k in x) { if (Array.isArray(x[k])) return x[k]; }
  return [];
}
function parseMaybe(v, fallback) {
  if (v == null) return fallback;
  if (typeof v === "object") return v;
  if (typeof v === "string") { try { return JSON.parse(v); } catch (e) { return fallback; } }
  return fallback;
}
function titleCase(s) {
  return String(s || "").replace(/_/g, " ").replace(/\b\w/g, function (c) { return c.toUpperCase(); });
}
function toast(msg, opts) {
  opts = opts || {};
  var t = document.getElementById("toast");
  t.innerHTML = "";
  t.appendChild(el("span", null, msg));
  if (opts.actionLabel && opts.onAction) {
    var b = el("button", "toast-action", opts.actionLabel);
    b.type = "button";
    b.addEventListener("click", function () {
      window.clearTimeout(toast._h);
      t.hidden = true;
      opts.onAction();
    });
    t.appendChild(document.createTextNode(" "));
    t.appendChild(b);
  }
  t.hidden = false;
  window.clearTimeout(toast._h);
  toast._h = window.setTimeout(function () { t.hidden = true; }, opts.duration || 3400);
}
/* On failure the API's own error message rides on the thrown error as
   err.serverMessage (verbatim) with err.fromServer set, so surfaces can
   show the server's reason instead of a generic line (T-13). */
function api(path, opts) {
  opts = opts || {};
  var method = (opts.method || "GET").toUpperCase();
  /* Offline write-queue: a personal-layer write that cannot reach
     the server is not lost. It is queued on this device and replayed
     when the connection returns, and the call resolves with a
     { __queued: true } receipt so surfaces can show their local
     state (see the queue module below). A server rejection is an
     answer, not an outage: it is never queued and surfaces verbatim
     (T-13). The lens /use touch only maintains list order, so it is
     excluded: queueing it would report a save nobody made. */
  if (method !== "GET" && typeof path === "string" && path.indexOf("/api/me/") === 0
      && opts.queue !== false && !/\/use$/.test(path)) {
    if (!navigator.onLine) return Promise.resolve(wqEnqueue(path, method, opts));
    return apiRequest(path, opts).catch(function (err) {
      if (err && err.networkError) return wqEnqueue(path, method, opts);
      throw err;
    });
  }
  return apiRequest(path, opts);
}
function apiRequest(path, opts) {
  opts = opts || {};
  var init = { method: opts.method || "GET", headers: { "Accept": "application/json" } };
  if (opts.body != null) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(opts.body); }
  return fetch(path, init).then(function (res) {
    if (!res.ok) {
      return res.text().then(function (txt) {
        var msg = null;
        try { var parsed = JSON.parse(txt); msg = parsed && (parsed.error || parsed.message) || null; } catch (e) { /* not JSON */ }
        var err = new Error(msg || ("Request failed (" + res.status + ") for " + path));
        if (msg) { err.serverMessage = msg; err.fromServer = true; }
        throw err;
      });
    }
    if (res.status === 204) return null;
    var ct = res.headers.get("content-type") || "";
    if (ct.indexOf("json") < 0) return res.text();
    return res.json().then(function (data) {
      /* Write-through for the instant-paint snapshot layer below. */
      if (!opts.method || opts.method === "GET") snapStore(path, data);
      return data;
    });
  }, function () {
    /* The fetch itself rejected: no answer came back at all. The
       marker lets api() tell an outage from a server rejection. */
    var err = new Error("The request could not reach the server.");
    err.networkError = true;
    throw err;
  });
}
function toRoman(n) {
  var table = [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  var out = "";
  var x = parseInt(n, 10);
  if (!x || x < 1) return String(n);
  table.forEach(function (pair) { while (x >= pair[0]) { out += pair[1]; x -= pair[0]; } });
  return out;
}
function apiSoft(path) { return api(path).catch(function () { return null; }); }

/* ---------- instant paint: the client snapshot layer ----------
   The Compendium trick: views render IMMEDIATELY from the last-good
   JSON kept on this device, then swap in the fresh response when it
   lands. Snapshots cover catalog GETs only: /api/volumes, volume
   entry pages, single entries, /api/today (the path carries its
   date and geo, so each day keys separately), and /api/facets.
   Personal-layer routes are never snapshotted: they are
   user-specific and already network-first. Search results are not
   snapshotted either (query freshness matters), except the facets
   payload the filters use.
   Guards (the Compendium PR #1564 lesson): a background response
   that errors, comes back empty, or arrives in a degraded shape
   NEVER overwrites a good snapshot and never swaps a view. The
   store carries a version; on a mismatch it is dropped and rebuilt
   (the service worker version is bumped alongside). */
var SNAPSHOT_VERSION = 1;
var SNAP_PREFIX = "bos-snap-" + SNAPSHOT_VERSION + ":";
var SNAP_INDEX_KEY = SNAP_PREFIX + "__index";
var SNAP_MAX_ENTRIES = 40;
var SNAP_MAX_BYTES = 2621440; /* about 2.5 MB of JSON */
(function dropStaleSnapshots() {
  try {
    var doomed = [];
    for (var i = 0; i < localStorage.length; i++) {
      var k = localStorage.key(i);
      if (k && k.indexOf("bos-snap-") === 0 && k.indexOf(SNAP_PREFIX) !== 0) doomed.push(k);
    }
    doomed.forEach(function (k) { localStorage.removeItem(k); });
  } catch (e) { /* storage unavailable: snapshots simply never persist */ }
})();
function snapEligible(path) {
  if (typeof path !== "string" || path.indexOf("/api/") !== 0) return false;
  if (path.indexOf("/api/me/") === 0) return false;
  if (path === "/api/volumes" || path === "/api/facets") return true;
  if (path.indexOf("/api/volumes/") === 0) return true;
  if (path.indexOf("/api/today") === 0) return true;
  if (path.indexOf("/api/entries/") === 0 && path.indexOf("/graph") < 0) return true;
  return false;
}
/* The size of the payload's main content, for the degraded-shape
   guard: a list's length, an entry's presence, or a key count.
   -1 means the shape is not recognisable at all. */
function snapMeasure(path, data) {
  if (!data || typeof data !== "object") return -1;
  if (path === "/api/volumes") return asArray(data, ["volumes", "results"]).length;
  if (path.indexOf("/api/volumes/") === 0) {
    var items = asArray(data, ["entries", "items", "results"]);
    if (items.length) return items.length;
    return data.total ? 1 : 0;
  }
  if (path.indexOf("/api/entries/") === 0) {
    var e = data.entry && typeof data.entry === "object" ? data.entry : data;
    return e && e.name ? 1 : -1;
  }
  return Object.keys(data).length;
}
function snapOk(path, data, prev) {
  var m = snapMeasure(path, data);
  if (m <= 0) return false;
  if (prev && snapMeasure(path, prev) > 0 && m === 0) return false;
  return true;
}
function snapRead(path) {
  try {
    var raw = localStorage.getItem(SNAP_PREFIX + path);
    if (!raw) return null;
    var parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (e) { return null; }
}
function snapIndex() {
  try {
    var idx = JSON.parse(localStorage.getItem(SNAP_INDEX_KEY) || "[]");
    return Array.isArray(idx) ? idx : [];
  } catch (e) { return []; }
}
function snapStore(path, data) {
  if (!snapEligible(path)) return;
  try {
    if (!snapOk(path, data, snapRead(path))) return;
    var clean = data;
    if (path.indexOf("/api/entries/") === 0) {
      /* Entry payloads embed the caller's personal layer (my). The
         snapshot is a catalog cache, so the personal layer is
         stripped before anything is stored; the fresh fetch that
         follows a snapshot render carries the real thing. */
      clean = JSON.parse(JSON.stringify(data));
      delete clean.my;
      if (clean.entry && typeof clean.entry === "object") delete clean.entry.my;
    }
    var text = JSON.stringify(clean);
    localStorage.setItem(SNAP_PREFIX + path, text);
    var idx = snapIndex().filter(function (x) { return x && x.k !== path; });
    idx.push({ k: path, t: Date.now(), b: text.length });
    /* LRU eviction, oldest first, by entry count and total size. */
    idx.sort(function (a, b) { return a.t - b.t; });
    var total = 0;
    idx.forEach(function (x) { total += x.b || 0; });
    while (idx.length > SNAP_MAX_ENTRIES || (total > SNAP_MAX_BYTES && idx.length > 1)) {
      var old = idx.shift();
      total -= old.b || 0;
      try { localStorage.removeItem(SNAP_PREFIX + old.k); } catch (e) {}
    }
    localStorage.setItem(SNAP_INDEX_KEY, JSON.stringify(idx));
  } catch (e) { /* quota or private mode: skip silently */ }
}
/* Render from the snapshot now, then again from the network when it
   lands and actually differs. The callback receives (data, isSnap). */
function snapFirst(path, onData) {
  var snap = snapRead(path);
  if (snap) onData(snap, true);
  apiSoft(path).then(function (fresh) {
    if (!fresh) return;
    if (snap && JSON.stringify(fresh) === JSON.stringify(snap)) return;
    onData(fresh, false);
  });
  return snap;
}

/* ---------- offline write-queue ----------
   Personal-layer writes that cannot reach the server are kept on
   THIS device, in order, and replayed when the connection returns:
   on the online event, on app load, and when the reader taps the
   sync strip. Only /api/me/* writes issued through api() queue;
   catalog and read traffic never do. The queue is per-device by
   design (it holds this device's unsent writes) and is NOT part of
   the personal export.
   Per-surface behavior:
   - Notes: a queued new note shows at once, marked waiting, on the
     entry's My Layer and in My notes; a queued edit or delete marks
     the listed note with the waiting dot.
   - Journal: a queued new entry shows as a waiting card on the
     journal home once the list next loads; queued edits and
     check-back moves dot the entry's card.
   - Favorites: queued changes dot the entry in Favorites and in
     the Mine preview. A queued add for an entry not yet listed has
     nothing to dot; it appears when the flush lands it.
   - Read marks: queued silently (they are automatic, not saves the
     reader made) and deduped per entry, latest wins.
   - Lenses: the save sheet closes on the queued receipt; a queued
     change to an existing lens dots its Mine row.
   - Collections and everything else: queue + toast; the dot shows
     in the Mine collections preview.
   Held deletes (T-16a) stay their own mechanism: they fire through
   api(), so a held delete that fires while offline lands here
   exactly once as a queued DELETE instead of being lost, and the
   Undo window has already closed by then, so nothing double-sends.
   Waiting dots transport, never transact (T-12): a dot only says a
   change is waiting; tapping the sync strip is the sync attempt. */
var WQ_KEY = "bos-write-queue";
var WQ_VERSION = 1;
var wqFlushing = false;
function wqRead() {
  try {
    var raw = JSON.parse(localStorage.getItem(WQ_KEY) || "null");
    if (!raw || raw.v !== WQ_VERSION || !Array.isArray(raw.items)) return [];
    return raw.items.filter(function (it) { return it && it.path && it.method; });
  } catch (e) { return []; }
}
function wqStore(items) {
  try { localStorage.setItem(WQ_KEY, JSON.stringify({ v: WQ_VERSION, items: items })); } catch (e) { /* storage unavailable: the write stays in the toast's promise only */ }
  paintSyncStrip();
}
function wqCount() { return wqRead().length; }
function wqLabelFor(path, method, opts) {
  if (opts.label) return opts.label;
  if (path.indexOf("/api/me/notes") === 0) return "Note";
  if (path.indexOf("/api/me/journal") === 0) return "Journal entry";
  if (path.indexOf("/api/me/favorites") === 0) return "Favorite";
  if (path.indexOf("/api/me/lenses") === 0) return "Lens";
  if (path.indexOf("/api/me/collections") === 0) return "Collection";
  if (path.indexOf("/api/me/read") === 0) return "Reading mark";
  return "Change";
}
/* Dot targets name the listed thing a queued change belongs to:
   note:<id>, journal:<id>|new, fav:<entry id>, lens:<id>|new,
   read:<entry id>, collection:<id>, entry:<id> (a new note whose
   home entry should show it waiting). */
function wqTargetsFor(path, method, body) {
  var seg = path.split("/").filter(function (s) { return s.length; });
  var res = seg[2], id = seg[3] ? decodeURIComponent(seg[3]) : null;
  var out = [];
  if (res === "notes") {
    if (id) out.push("note:" + id);
    else if (body && body.entry_id) out.push("entry:" + body.entry_id);
  } else if (res === "journal") {
    out.push(id ? "journal:" + id : "journal:new");
  } else if (res === "favorites") {
    var fid = id || (body && body.entry_id);
    if (fid) out.push("fav:" + fid);
  } else if (res === "lenses") {
    out.push(id ? "lens:" + id : "lens:new");
  } else if (res === "read") {
    var rid = id || (body && body.entry_id);
    if (rid) out.push("read:" + rid);
  } else if (res === "collections") {
    if (id) out.push("collection:" + id);
  }
  return out;
}
function wqEnqueue(path, method, opts) {
  var items = wqRead();
  var body = opts.body != null ? opts.body : null;
  if (path === "/api/me/read" && body && body.entry_id) {
    items = items.filter(function (it) {
      return !(it.path === "/api/me/read" && it.body && it.body.entry_id === body.entry_id);
    });
  }
  var item = {
    id: "wq" + Date.now().toString(36) + Math.floor(Math.random() * 1679616).toString(36),
    ts: Date.now(),
    method: method,
    path: path,
    body: body,
    label: wqLabelFor(path, method, opts),
    targets: wqTargetsFor(path, method, body)
  };
  items.push(item);
  wqStore(items);
  if (!opts.silentQueue) {
    toast(item.label + (method === "DELETE" ? " removal" : "") + " saved on this device. It will sync when you are back online.", { duration: 4600 });
  }
  return { __queued: true, queue_id: item.id };
}
function wqHasTarget(target) {
  return wqRead().some(function (it) { return (it.targets || []).indexOf(target) >= 0; });
}
function syncDotEl() {
  var d = el("span", "sync-dot");
  d.setAttribute("role", "img");
  d.setAttribute("aria-label", "Waiting to sync");
  d.title = "Waiting to sync";
  return d;
}
function wqDot(target) { return wqHasTarget(target) ? syncDotEl() : null; }
/* Queued new notes for one entry, as note-shaped objects the My
   Layer and My notes renders can show before the server has them. */
function wqPendingNotes(entryId) {
  return wqRead().filter(function (it) {
    return it.method === "POST" && it.path === "/api/me/notes" && it.body && it.body.entry_id === entryId;
  }).map(function (it) {
    return { id: it.id, entry_id: entryId, body: it.body.body || "", created_at: new Date(it.ts).toISOString(), __pending: true };
  });
}
function wqPendingJournals() {
  return wqRead().filter(function (it) {
    return it.method === "POST" && it.path === "/api/me/journal";
  }).map(function (it) {
    var b = it.body || {};
    return { id: null, __pending: true, kind: b.kind || "practice", title: b.title || "", entry_date: b.entry_date || "", moon_phase: b.moon_phase || "", moon_sign: b.moon_sign || "", materials: b.materials || "", narrative: b.narrative || "", results: b.results || "", results_due: b.results_due || null, entry_links: [] };
  });
}
/* FIFO replay. A 4xx is an answer: the item is dropped and the
   server's reason is reported once for the whole batch (T-13).
   A network failure or a 5xx stops the flush where it stands and
   keeps the rest queued. */
function wqFlush() {
  if (wqFlushing) return;
  if (!wqRead().length || !navigator.onLine) { paintSyncStrip(); return; }
  wqFlushing = true;
  var dropped = [];
  var flushed = 0;
  function step() {
    var items = wqRead();
    if (!items.length) return finish();
    var item = items[0];
    var init = { method: item.method, headers: { "Accept": "application/json" } };
    if (item.body != null) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(item.body); }
    fetch(item.path, init).then(function (res) {
      if (res.ok || res.status === 204) {
        flushed++;
        wqStore(wqRead().filter(function (x) { return x.id !== item.id; }));
        step();
        return;
      }
      return res.text().then(function (txt) {
        var msg = null;
        try { var p = JSON.parse(txt); msg = p && (p.error || p.message) || null; } catch (e) { /* not JSON */ }
        if (res.status >= 400 && res.status < 500) {
          dropped.push(msg || ("Request failed (" + res.status + ")"));
          wqStore(wqRead().filter(function (x) { return x.id !== item.id; }));
          step();
        } else {
          finish();
        }
      });
    }).catch(function () { finish(); });
  }
  function finish() {
    wqFlushing = false;
    paintSyncStrip();
    if (dropped.length === 1) toast(dropped[0]);
    else if (dropped.length > 1) toast("One change could not be saved: " + dropped[0]);
    if (flushed > 0) repaintPersonalView();
  }
  step();
}
/* After a flush lands changes, the personal list on screen repaints
   so its waiting dots clear. Never under the reader's fingers: a
   focused field means they are mid-edit, and the dots will clear on
   the next navigation instead. */
function repaintPersonalView() {
  var a = document.activeElement;
  if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.tagName === "SELECT" || a.isContentEditable)) return;
  if (/\#\/(mine|notes|journal|favorites|collections|collection|reading)/.test(location.hash || "")) route();
}
/* The strip is the queue's public face: hidden at rest, the plain
   offline line when offline with nothing waiting, and a count when
   changes are waiting, offline or on. Tapping it attempts a flush. */
function paintSyncStrip() {
  var strip = document.getElementById("offlineStrip");
  if (!strip) return;
  var inner = strip.querySelector(".offline-strip-inner");
  var n = wqCount();
  if (n > 0) {
    strip.hidden = false;
    strip.classList.add("sync-strip-action");
    strip.title = "Tap to sync now";
    if (inner) {
      inner.textContent = navigator.onLine
        ? n + (n === 1 ? " change" : " changes") + " waiting to sync."
        : "Offline. " + n + (n === 1 ? " change" : " changes") + " waiting to sync.";
    }
  } else {
    strip.classList.remove("sync-strip-action");
    strip.removeAttribute("title");
    if (inner) inner.textContent = "Offline. Showing saved pages. Journal saves on this device and syncs later.";
    strip.hidden = navigator.onLine;
  }
}

/* ---------- skeleton loading states (exact layout, from first paint) ---------- */
function skelLine(cls) { return el("div", "skel skel-line" + (cls ? " " + cls : "")); }
function skeletonEntry() {
  var wrap = el("div");
  wrap.setAttribute("role", "status");
  wrap.appendChild(el("span", "visually-hidden", "Opening this entry..."));
  var title = el("div", "skel skel-title"); wrap.appendChild(title);
  var plate = el("div", "skel skel-plate"); wrap.appendChild(plate);
  wrap.appendChild(skelLine());
  wrap.appendChild(skelLine());
  wrap.appendChild(skelLine("mid"));
  wrap.appendChild(skelLine("short"));
  return wrap;
}
function skeletonCardList(count, listEl) {
  for (var i = 0; i < count; i++) {
    var li = el("li");
    var card = el("div", "card skel-card");
    var t = el("div", "skel skel-line mid"); card.appendChild(t);
    card.appendChild(skelLine());
    card.appendChild(skelLine("short"));
    li.appendChild(card);
    listEl.appendChild(li);
  }
}
function skeletonRowList(count, listEl) {
  for (var i = 0; i < count; i++) {
    var li = el("li");
    li.appendChild(el("div", "skel skel-row"));
    listEl.appendChild(li);
  }
}

/* ---------- settings: theme, font, size ---------- */
/* T-16b (diff-against-defaults): storage holds only the keys whose
   values differ from the defaults, merged over them on load, so a
   shipped improvement to a default still reaches readers who saved
   settings long ago. Older full objects keep working: they merge the
   same way, and the next save rewrites them sparse. */
var SETTINGS_DEFAULTS = { theme: "light", font: "serif", fontsize: "medium" };
var settings = Object.assign({}, SETTINGS_DEFAULTS);
try {
  var saved = JSON.parse(localStorage.getItem("bos-settings") || "null");
  if (saved) settings = Object.assign(settings, saved);
  else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) settings.theme = "dark";
} catch (e) { /* keep defaults */ }
function persistSettings() {
  var sparse = {};
  Object.keys(SETTINGS_DEFAULTS).forEach(function (k) {
    if (settings[k] !== SETTINGS_DEFAULTS[k]) sparse[k] = settings[k];
  });
  try { localStorage.setItem("bos-settings", JSON.stringify(sparse)); } catch (e) {}
}
function applySettings() {
  var h = document.documentElement;
  h.setAttribute("data-theme", settings.theme);
  h.setAttribute("data-font", settings.font);
  h.setAttribute("data-fontsize", settings.fontsize);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", settings.theme === "dark" ? "#171a16" : "#f7f1e3");
  persistSettings();
  ["theme", "font", "fontsize"].forEach(function (group) {
    document.querySelectorAll('input[name="' + group + '"]').forEach(function (r) {
      r.checked = (r.value === settings[group]);
    });
  });
}

/* ---------- data normalizers (defensive about API wrapper shapes) ---------- */
function normVolume(v) {
  return {
    number: v.number != null ? v.number : v.volume_number,
    title: v.title || v.name || ("Volume " + (v.number || "")),
    slug: v.slug || "",
    subtitle: v.subtitle || "",
    corpus: v.corpus || null,
    count: v.count != null ? v.count : (v.entry_count != null ? v.entry_count : v.total),
    built: v.built_count != null ? v.built_count : null,
    catalog: v.catalog_count != null ? v.catalog_count : null
  };
}
/* The ONE Other Sources predicate (scheme confirmed by the Gemini
   lane, 2026-12-11): every entry carries a corpus field, "core" for
   Volumes I-XVIII and "other_sources" for Volume 19, whose entries
   live apart from the Wiccan core. Until the refreshed export lands,
   payloads may lack corpus; volume_number 19 is the reserved
   fallback signal, and with neither present nothing is Other
   Sources and nothing extra renders. Accepts an entry, an edge
   target, a graph node, or a normalized volume. */
function isOtherSources(x) {
  if (!x) return false;
  if (x.corpus != null) return x.corpus === "other_sources";
  var n = x.volume_number != null ? x.volume_number : x.number;
  return Number(n) === 19;
}
/* The boundary tag for a connection between the entry being read
   (center) and one of its connection targets: crossing the corpus
   boundary is derived from the two endpoints, never stored on the
   edge. Returns the tag text, or null when both sit on one side. */
function boundaryTagFor(center, target) {
  var c = isOtherSources(center), t = isOtherSources(target);
  if (t && !c) return "Other sources";
  if (c && !t) return "In the core book";
  return null;
}
function normEntry(raw) {
  if (!raw) return null;
  var e = raw.entry && typeof raw.entry === "object" ? Object.assign({}, raw.entry) : Object.assign({}, raw);
  e.correspondences = parseMaybe(e.correspondences != null ? e.correspondences : e.correspondences_json, {});
  e.safety = parseMaybe(e.safety != null ? e.safety : e.safety_json, {});
  e.aliases = parseMaybe(e.aliases != null ? e.aliases : e.aliases_json, []);
  /* The export stores tradition as a stringified list
     ("['Norse_Germanic_Historical', 'Academic_Historiography']");
     readers were shown the raw brackets and underscores (QA
     2026-12-11). Unwrap it to a plain comma list with spaces. */
  if (typeof e.tradition === "string" && /^\[.*\]$/.test(e.tradition.trim())) {
    var tradItems = [];
    var tradRe = /'([^']+)'|"([^"]+)"/g, tradM;
    while ((tradM = tradRe.exec(e.tradition))) tradItems.push((tradM[1] || tradM[2]).replace(/_/g, " "));
    if (tradItems.length) e.tradition = tradItems.join(", ");
  }
  e.sections = parseMaybe(e.sections != null ? e.sections : e.sections_json, {});
  if (!Array.isArray(e.aliases)) e.aliases = e.aliases ? [String(e.aliases)] : [];
  e.images = raw.images || e.images || [];
  e.claims = raw.claims || e.claims || [];
  e.sources = raw.sources || e.sources || [];
  e.intentions = raw.intentions || e.intentions || [];
  e.my = raw.my || e.my || null;
  e.prev = raw.prev || e.prev || null;
  e.next = raw.next || e.next || null;
  e.volume_number = e.volume_number != null ? e.volume_number : e.volume;
  e.volume_title = e.volume_title || (raw.volume ? raw.volume.title : null);
  /* The API groups edges as { edges: { outgoing: {type: [...]},
     incoming: {type: [...]} } }; older shapes (edges_out / edges_in) are
     still accepted defensively. */
  var edgeGroups = (raw && raw.edges) || e.edges || {};
  e.edges_out = normEdges(raw.edges_out || e.edges_out || edgeGroups.outgoing, "out");
  e.edges_in = normEdges(raw.edges_in || e.edges_in || edgeGroups.incoming, "in");
  return e;
}
function normEdges(grouped, dir) {
  var out = [];
  function push(item, type) {
    if (!item) return;
    var other = item.entry || item.target || item.source || item.node || item;
    out.push({
      type: type || item.relationship_type || item.type || "see_also",
      context: item.context || "",
      qualifier: item.qualifier || "",
      id: other.id || other.entry_id || item.entry_id || item.target_entry_id || item.source_entry_id || "",
      name: other.name || other.title || item.target_entry_id || item.source_entry_id || "Entry",
      summary: other.summary || "",
      status: other.status || item.status || "",
      volume_number: other.volume_number != null ? other.volume_number : other.volume,
      corpus: other.corpus || item.corpus || null,
      safety_level: other.safety_level || null
    });
  }
  if (Array.isArray(grouped)) grouped.forEach(function (i) { push(i); });
  else if (grouped && typeof grouped === "object") {
    Object.keys(grouped).forEach(function (type) {
      asArray(grouped[type]).forEach(function (i) { push(i, type); });
    });
  }
  return out;
}
/* Safety strip data: ordered, keyed parts so the renderer can link
   lookalikes. The strip exists when the safety object has content, a
   safety level is set, or the entry documents a closed practice. */
var SAFETY_KEY_ORDER = ["toxicity", "lookalikes", "pets", "pregnancy", "allergies", "internal_use", "use", "water_safe", "sun_safe", "salt_safe", "handling", "notes"];
var SAFETY_LABELS = {
  toxicity: "Toxicity", lookalikes: "Lookalikes", pets: "Pets", pregnancy: "Pregnancy",
  allergies: "Allergies", internal_use: "Internal use", use: "Use",
  water_safe: "Water safe", sun_safe: "Sun safe", salt_safe: "Salt safe",
  handling: "Handling", notes: "Notes"
};
function safetyInfo(e) {
  var s = e.safety || {};
  var parts = [];
  var seen = {};
  /* Boolean flags are never rendered as parts (QA 2026-12-11): the
     export's flags are schema markers whose plain meaning lives in
     the notes text, and printing them raw misleads ("Internal use:
     true" sat beside a lethal-plant warning; "pets: true" appears on
     nearly every entry, including a god). The Safety level badge and
     the notes carry the strip; strings and lists still render. */
  function pushPart(k, v) {
    if (v == null || v === "" || typeof v === "boolean") return;
    parts.push({ key: k, label: SAFETY_LABELS[k] || titleCase(k), value: v });
  }
  SAFETY_KEY_ORDER.forEach(function (k) {
    seen[k] = true;
    pushPart(k, s[k]);
  });
  Object.keys(s).forEach(function (k) {
    if (seen[k]) return;
    pushPart(k, s[k]);
  });
  var level = e.safety_level || (parts.length ? "caution" : null);
  var closed = !!e.closed_practice;
  if (!parts.length && !closed && (!level || level === "none")) return null;
  var lv = String(level || "caution").toLowerCase();
  var danger = /toxic|restricted|high|poison/.test(lv);
  return { level: level || "caution", danger: danger, parts: parts, closed: closed };
}
function safetyBadge(level) {
  if (!level || level === "none") return "";
  if (level === "toxic" || level === "restricted") return "Safety: " + level;
  return "Safety note";
}
function corrPairs(e, limit) {
  var pairs = [];
  var c = e.correspondences || {};
  Object.keys(c).forEach(function (k) {
    var vals = Array.isArray(c[k]) ? c[k] : [c[k]];
    vals.forEach(function (v) { if (v != null && v !== "") pairs.push({ key: k, value: String(v) }); });
  });
  return limit ? pairs.slice(0, limit) : pairs;
}
function corrLink(pair, nameToId) {
  var a = el("a", "tag", pair.value);
  var direct = nameToId && nameToId[String(pair.value).toLowerCase()];
  if (direct) {
    a.href = "#/entry/" + escId(direct);
  } else {
    var facetKeys = { element: "element", planet: "planet", intention: "intention" };
    var q = {};
    if (facetKeys[pair.key]) q[facetKeys[pair.key]] = pair.value; else q.q = pair.value;
    a.href = "#/search?" + new URLSearchParams(q).toString();
  }
  a.title = titleCase(pair.key) + ": " + pair.value;
  return a;
}
/* Correspondence values are plain names, never ids. Build a name -> id
   map from this entry's own edges so a value that names a linked entry
   can go straight to that entry instead of a search. */
function edgeNameMap(e) {
  var map = {};
  (e.edges_out || []).concat(e.edges_in || []).forEach(function (x) {
    if (x.name && x.id) map[String(x.name).toLowerCase()] = x.id;
  });
  return map;
}
/* A correspondence value may carry a tradition qualifier in parentheses,
   e.g. "Mars (Hoodoo)". Split it so the qualifier is shown, with the
   varies-by-tradition marker, and never silently merged away. */
function splitQualifier(value) {
  var m = String(value).match(/^(.+?)\s*\(([^()]*)\)\s*$/);
  if (!m) return { value: String(value), qualifier: "" };
  return { value: m[1], qualifier: m[2] };
}
function corrValueNodes(pair, nameToId, asChip) {
  var sq = splitQualifier(pair.value);
  var link = corrLink({ key: pair.key, value: sq.value }, nameToId);
  if (asChip) link.className = "tag corr-chip";
  var nodes = [link];
  if (sq.qualifier) {
    nodes.push(el("span", "claim-note", " (" + sq.qualifier + ")"));
    var marker = el("span", "varies-marker", "Varies by tradition");
    nodes.push(marker);
  }
  return nodes;
}

/* ---------- shared UI pieces ---------- */
var appRoot = document.getElementById("app");
function setView(node, heading) {
  appRoot.innerHTML = "";
  appRoot.appendChild(node);
  window.scrollTo(0, 0);
  var main = document.getElementById("main");
  if (heading) { document.title = heading + " | The Ultimate Book of Shadows"; }
  else { document.title = "The Ultimate Book of Shadows"; }
  main.focus({ preventScroll: true });
}
function errorBox(title, err, retryHash) {
  var box = el("div", "error-box");
  box.setAttribute("role", "alert");
  box.appendChild(el("h2", null, title));
  box.appendChild(el("p", null, "Something went wrong while loading this page. If you are offline, pages you have already read are still saved on this device."));
  if (err) box.appendChild(el("p", "claim-note", String(err.message || err)));
  if (retryHash) { var a = el("a", "btn", "Try again"); a.href = retryHash; box.appendChild(a); }
  var home = el("a", "btn btn-quiet", "Back to the home doors"); home.href = "#/"; box.appendChild(home);
  return box;
}
function entryCard(raw, opts) {
  opts = opts || {};
  var e = normEntry(raw);
  var card = el("article", "card" + (opts.clampSummary ? " card-clamp" : "") + (opts.oneLine ? " card-oneline" : ""));
  var h = el("h3");
  var a = el("a", null, e.name);
  a.href = "#/entry/" + escId(e.id);
  a.setAttribute("data-preview", e.id);
  h.appendChild(a); card.appendChild(h);
  var meta = el("div", "meta-row");
  if (!opts.hideVolume && e.volume_number != null) meta.appendChild(el("span", null, "Volume " + e.volume_number + (e.volume_title ? ": " + e.volume_title : "")));
  /* G3: exact status wording on every card. The safety badge beside it is
     a plain span, decoration on the card's one target (S9), never a
     separate tap target of its own. */
  if (e.status === "built") meta.appendChild(el("span", "pill pill-built pill-small", "Full entry"));
  else if (e.status === "catalog") meta.appendChild(el("span", "pill pill-catalog pill-small", "Catalog entry"));
  if (e.category) meta.appendChild(el("span", null, e.category));
  if (e.latin_name) { var li = el("span", null, e.latin_name); li.style.fontStyle = "italic"; meta.appendChild(li); }
  var badge = safetyBadge(e.safety_level);
  if (badge) { var b = el("span", "safety-icon", badge); meta.appendChild(b); }
  if (meta.children.length) card.appendChild(meta);
  if (e.summary) { var csum = el("p", "summary"); mdInline(csum, e.summary); card.appendChild(csum); }
  var pairs = corrPairs(e, 3);
  if (pairs.length) {
    var row = el("p", "chip-row");
    pairs.forEach(function (p) { row.appendChild(corrLink(p)); row.appendChild(document.createTextNode(" ")); });
    card.appendChild(row);
  }
  var pv = el("button", "btn btn-small", "Preview"); pv.type = "button";
  pv.addEventListener("click", function () { openPreview(e.id, pv); });
  card.appendChild(el("p")).appendChild(pv);
  if (opts.extra) card.appendChild(opts.extra);
  return card;
}
function entryLinkBtn(item) {
  var b = el("button", "entry-link", item.name);
  b.type = "button";
  b.setAttribute("data-preview", item.id);
  return b;
}

/* Volumes list, fetched once and cached for title lookups. */
var volumesCachePromise = null;
function getVolumes() {
  if (!volumesCachePromise) {
    var snap = snapRead("/api/volumes");
    if (snap) {
      /* Instant paint: serve the snapshot now and refresh the
         cached promise in the background for later callers. */
      volumesCachePromise = Promise.resolve(snap);
      apiSoft("/api/volumes").then(function (d) { if (d) volumesCachePromise = Promise.resolve(d); });
    } else {
      volumesCachePromise = apiSoft("/api/volumes");
    }
  }
  return volumesCachePromise.then(function (data) {
    return asArray(data, ["volumes", "results"]).map(normVolume);
  });
}

/* Empty state for an index that is still being built: one sentence plus
   two ways onward, never a dead end. */
function indexBuildingBlock(sentence) {
  var box = el("div", "card");
  box.appendChild(el("p", null, sentence));
  var row = el("p", "empty-actions");
  var b1 = el("a", "btn btn-small", "Browse by volume"); b1.href = "#/#volumes";
  var b2 = el("a", "btn btn-small", "Search the book"); b2.href = "#/search";
  row.appendChild(b1); row.appendChild(document.createTextNode(" ")); row.appendChild(b2);
  box.appendChild(row);
  return box;
}

/* ---------- typed verb labels for connection groups ---------- */
/* Each type reads differently depending on which way the link points:
   outgoing from this entry ("out") or pointing back at it ("in"). */
var EDGE_VERBS = {
  corresponds_to: ["Corresponds to", "Corresponds to"],
  governs: ["Governs", "Ruled by"],
  used_in: ["Used in", "Uses"],
  ingredient_of: ["Ingredient of", "Made with"],
  pairs_with: ["Pairs with", "Pairs with"],
  serves_intention: ["Serves intention", "Served by"],
  timed_by: ["Timed by", "Times"],
  part_of: ["Part of", "Has part"],
  see_also: ["See also", "See also"]
};
function edgeVerb(type, dir) {
  var v = EDGE_VERBS[type];
  if (v) return dir === "in" ? v[1] : v[0];
  return titleCase(type || "see_also");
}
/* Fixed group order for connection lists, shared by the entry page
   and the connections map so the two groupings can never drift apart:
   Ruled by, Corresponds to, Used in, Ingredient of, Pairs with,
   Governed by, then the remaining types. */
function connGroupRank(type, dir) {
  if (type === "governs" && dir === "in") return 0;   /* Ruled by */
  if (type === "corresponds_to") return 1;
  if (type === "used_in") return 2;
  if (type === "ingredient_of") return 3;
  if (type === "pairs_with") return 4;
  if (type === "serves_intention") return 5;
  if (type === "timed_by") return 6;
  if (type === "part_of") return 7;
  if (type === "governs") return 8;                   /* Governs */
  if (type === "see_also") return 9;
  return 10;
}

/* ---------- session trail: where you have wandered ---------- */
var TRAIL_KEY = "bos-trail";
function trailRead() {
  try {
    var t = JSON.parse(sessionStorage.getItem(TRAIL_KEY) || "[]");
    return Array.isArray(t) ? t.filter(function (x) { return x && x.id != null; }) : [];
  } catch (e) { return []; }
}
function trailPush(id, name) {
  try {
    var t = trailRead();
    if (t.length && String(t[t.length - 1].id) === String(id)) return;
    t.push({ id: String(id), name: name || String(id) });
    while (t.length > 10) t.shift();
    sessionStorage.setItem(TRAIL_KEY, JSON.stringify(t));
  } catch (e) { /* trail is a nicety; never break the page for it */ }
}
function trailStrip() {
  var t = trailRead();
  if (t.length < 2) return null;
  var wrap = el("nav", "trail");
  wrap.setAttribute("aria-label", "Your path through the book");
  wrap.appendChild(el("span", "trail-label", "Your path"));
  t.forEach(function (x) {
    var a = el("a", "tag trail-chip", x.name);
    a.href = "#/entry/" + escId(x.id);
    a.setAttribute("data-nav-row", "");
    wrap.appendChild(a);
  });
  var clear = el("button", "btn btn-small btn-quiet", "Clear");
  clear.type = "button";
  clear.addEventListener("click", function () {
    try { sessionStorage.removeItem(TRAIL_KEY); } catch (e) {}
    wrap.remove();
  });
  wrap.appendChild(clear);
  return wrap;
}

/* ---------- preview card (non-destructive) ---------- */
var previewReturnFocus = null;
function closePreview() {
  var pc = document.getElementById("previewCard");
  pc.hidden = true;
  document.getElementById("previewBody").innerHTML = "";
  if (previewReturnFocus && previewReturnFocus.focus) previewReturnFocus.focus();
}
/* The richness rule: a preview must earn its tap. After the entry is
   fetched, the sheet opens only when it would carry something beyond
   the name and the Open button: a summary, correspondences, safety
   data, or connection context beyond the bare verb (a mentioning
   sentence from the caller's edge). When none of that exists, the
   original tap navigates straight to the entry instead. The
   Connections map is the one exception (Addendum 2 A3): its pills
   always open the sheet, because Centre on this lives there. */
function previewIsRich(e, opts) {
  if (!e) return false;
  if (e.summary && String(e.summary).trim()) return true;
  if (corrPairs(e, 1).length) return true;
  if (safetyInfo(e)) return true;
  if (opts && opts.context && String(opts.context).trim()) return true;
  return false;
}
function previewBodyContent(e, opts) {
  var frag = document.createDocumentFragment();
  /* Media first: the entry's lead image, or its monogram plate in
     the same spirit as the entry page's no-image treatment. */
  var imgSrc = "";
  asArray(e.images).forEach(function (im) {
    if (imgSrc) return;
    var key = im.url || im.r2_key || im.key || im.src || "";
    if (key) imgSrc = (String(key).indexOf("http") === 0 || String(key).charAt(0) === "/") ? key : "/api/img/" + key;
  });
  if (imgSrc) {
    var fig = el("figure", "preview-media");
    var img = el("img"); img.src = imgSrc; img.alt = ""; img.loading = "lazy";
    fig.appendChild(img); frag.appendChild(fig);
  } else {
    var plate = el("div", "monogram-plate preview-plate");
    plate.setAttribute("aria-hidden", "true");
    plate.appendChild(el("span", "monogram-initials", monogramInitials(e.name)));
    frag.appendChild(plate);
  }
  var h = el("h2", null, e.name); h.id = "previewTitle"; frag.appendChild(h);
  /* Status pill, type, and volume on one line. */
  var pills = el("div", "pill-row");
  if (e.status === "built") pills.appendChild(el("span", "pill pill-built", "Full entry"));
  else if (e.status === "catalog") pills.appendChild(el("span", "pill pill-catalog", "Catalog entry"));
  if (e.category) pills.appendChild(el("span", "pill", e.category));
  if (e.volume_number != null) pills.appendChild(el("span", "pill", "Volume " + e.volume_number + (e.volume_title ? " \u00B7 " + e.volume_title : "")));
  /* Part 4: an Other Sources entry says so in its own preview. */
  if (isOtherSources(e)) pills.appendChild(el("span", "pill pill-other", "Other sources"));
  if (pills.children.length) frag.appendChild(pills);
  /* The summary lead, held to three lines. */
  if (e.summary) { var psum = el("p", "preview-summary"); mdInline(psum, e.summary); frag.appendChild(psum); }
  /* Connection context: how this entry connects to the one the
     reader is standing on. The verb phrase names the relationship;
     for Mentioned in (incoming) edges the mentioning sentence rides
     along, truncated at 140 characters (E4). */
  if (opts.verb || opts.context) {
    var ctxBox = el("div", "preview-context");
    if (opts.verb) ctxBox.appendChild(el("span", "preview-verb", opts.verb));
    if (opts.context) {
      var ctx = String(opts.context);
      if (opts.dir === "in" && ctx.length > 140) ctxBox.appendChild(el("p", null, mdPlain(ctx.slice(0, 140).replace(/\s+$/, "")) + "\u2026"));
      else { var ctxP = el("p"); mdInline(ctxP, ctx.replace(/^\s*[-*]\s+/, "")); ctxBox.appendChild(ctxP); }
    }
    frag.appendChild(ctxBox);
  }
  /* Top correspondences as chips, at most three. */
  var pairs = corrPairs(e, 3);
  if (pairs.length) {
    var row = el("p", "chip-row");
    var nameToId = edgeNameMap(e);
    pairs.forEach(function (p) { row.appendChild(corrLink(p, nameToId)); row.appendChild(document.createTextNode(" ")); });
    row.querySelectorAll("a").forEach(function (a) { a.addEventListener("click", closePreview); });
    frag.appendChild(row);
  }
  /* Safety badge in the strip colors, when the entry carries
     safety data. */
  var info = safetyInfo(e);
  if (info) {
    var badgeLine = el("p");
    badgeLine.appendChild(el("span", "badge preview-safety " + (info.danger ? "safety-danger" : "safety-caution"), "Safety: " + info.level));
    frag.appendChild(badgeLine);
  }
  /* Actions. The map variant (Addendum 2 A3) also carries Centre on
     this, which re-seeds the map on the previewed entry. */
  var actions = el("div", "preview-actions");
  if (opts.cmap) {
    var centre = el("button", "btn", "Centre on this");
    centre.type = "button";
    centre.addEventListener("click", function () {
      closePreview();
      location.hash = "#/atlas/" + escId(e.id);
    });
    actions.appendChild(centre);
  }
  var open = el("a", "btn btn-primary", "Open entry");
  open.href = "#/entry/" + escId(e.id);
  open.addEventListener("click", closePreview);
  actions.appendChild(open);
  frag.appendChild(actions);
  return frag;
}
function openPreview(id, fromEl, opts) {
  opts = opts || {};
  previewReturnFocus = fromEl || document.activeElement;
  var pc = document.getElementById("previewCard");
  var body = document.getElementById("previewBody");
  var isAtlas = !!opts.cmap;
  var settled = false;
  var slowTimer = null;
  function showLoading() {
    body.innerHTML = "";
    body.appendChild(el("p", "loading", "Loading preview..."));
    pc.hidden = false;
  }
  if (isAtlas) showLoading();
  else {
    /* Non-map previews fetch first and open only if rich (see the
       richness rule above). A slow fetch still earns feedback: the
       loading sheet appears after a beat, then resolves into the
       preview or closes into the navigation. */
    slowTimer = window.setTimeout(function () { if (!settled) showLoading(); }, 350);
  }
  api("/api/entries/" + escId(id)).then(function (raw) {
    settled = true;
    if (slowTimer) window.clearTimeout(slowTimer);
    var e = normEntry(raw);
    if (!isAtlas && !previewIsRich(e, opts)) {
      pc.hidden = true;
      location.hash = "#/entry/" + escId(e.id);
      return;
    }
    body.innerHTML = "";
    body.appendChild(previewBodyContent(e, opts));
    pc.hidden = false;
    document.getElementById("previewClose").focus();
  }).catch(function () {
    settled = true;
    if (slowTimer) window.clearTimeout(slowTimer);
    body.innerHTML = "";
    body.appendChild(el("p", null, "This preview could not be loaded. You can still open the entry directly."));
    var open = el("a", "btn btn-primary", "Open entry");
    open.href = "#/entry/" + escId(id);
    open.addEventListener("click", closePreview);
    body.appendChild(open);
    pc.hidden = false;
  });
}
document.addEventListener("click", function (ev) {
  var t = ev.target.closest ? ev.target.closest("[data-preview]") : null;
  if (!t) return;
  /* A plain click on a link still navigates. The preview opens on a long
     press alternative: we intercept only buttons, and links with a
     modifier or the dedicated preview affordance. */
  if (t.tagName === "BUTTON") { ev.preventDefault(); openPreview(t.getAttribute("data-preview"), t); }
});
document.addEventListener("contextmenu", function (ev) {
  var t = ev.target.closest ? ev.target.closest("a[data-preview]") : null;
  if (!t) return;
  ev.preventDefault();
  openPreview(t.getAttribute("data-preview"), t);
});

/* ---------- image viewer (E6) ----------
   One tap opens a full-width viewer sheet: caption, arrows and swipe
   between the entry's images, and closing restores the exact scroll
   position the reader left. */
function openImageViewer(list, startIndex, opener) {
  if (!list.length) return;
  var savedY = window.scrollY;
  var idx = Math.min(Math.max(startIndex || 0, 0), list.length - 1);
  var sheet = el("div", "image-viewer");
  sheet.setAttribute("role", "dialog");
  sheet.setAttribute("aria-modal", "true");
  sheet.setAttribute("aria-label", "Image viewer");
  var bar = el("div", "viewer-bar");
  var counter = el("span", "viewer-count");
  var closeBtn = el("button", "btn btn-small", "Close");
  closeBtn.type = "button";
  bar.appendChild(counter);
  bar.appendChild(closeBtn);
  sheet.appendChild(bar);
  var img = el("img", "viewer-img");
  sheet.appendChild(img);
  var cap = el("p", "viewer-caption");
  sheet.appendChild(cap);
  var nav = el("div", "viewer-nav");
  var prevB = el("button", "btn", "\u2190 Previous");
  prevB.type = "button";
  var nextB = el("button", "btn", "Next \u2192");
  nextB.type = "button";
  nav.appendChild(prevB);
  nav.appendChild(nextB);
  sheet.appendChild(nav);
  function show() {
    img.src = list[idx].src;
    img.alt = list[idx].alt || "";
    cap.textContent = list[idx].caption || "";
    cap.hidden = !list[idx].caption;
    counter.textContent = (idx + 1) + " of " + list.length;
    prevB.disabled = list.length < 2;
    nextB.disabled = list.length < 2;
  }
  function step(d) { idx = (idx + d + list.length) % list.length; show(); }
  prevB.addEventListener("click", function () { step(-1); });
  nextB.addEventListener("click", function () { step(1); });
  var touchX = null;
  sheet.addEventListener("touchstart", function (ev) { touchX = ev.changedTouches[0].clientX; }, { passive: true });
  sheet.addEventListener("touchend", function (ev) {
    if (touchX == null) return;
    var dx = ev.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1);
  }, { passive: true });
  function onKey(ev) {
    if (ev.key === "Escape") close();
    else if (ev.key === "ArrowLeft") step(-1);
    else if (ev.key === "ArrowRight") step(1);
  }
  function close() {
    document.removeEventListener("keydown", onKey);
    sheet.remove();
    document.body.style.overflow = "";
    window.scrollTo(0, savedY);
    if (opener && opener.focus) opener.focus();
  }
  closeBtn.addEventListener("click", close);
  document.addEventListener("keydown", onKey);
  document.body.appendChild(sheet);
  document.body.style.overflow = "hidden";
  show();
  closeBtn.focus();
}

/* ---------- curated trails (P6-1) ----------
   Trails are editorial data, authored here in the client because the
   Worker is frozen: each trail is a short, deliberate path through
   real catalog entries, and every step carries a one-line "why this
   step" written for the trail, in the book's voice. The why-lines
   are data, never generated at runtime. Step names were checked
   against the catalog when the trails were authored. Steps prefer
   entries whose catalog rows carry a summary lead; the herb trail
   walks built Volume III entries whose rows do not carry summaries
   yet, so those step cards show the name and the why-line until the
   full text lands. Progress is remembered per trail in localStorage
   (bos-trail-progress): leaving and returning resumes the step, and
   nothing ever advances on its own. */
var TRAILS = [
  {
    slug: "first-steps-in-protection",
    title: "First Steps in Protection",
    intro: "A first path through the book's protective workings, from the threshold in.",
    closing: "The house is lined, washed, walled, charmed, and spoken for. Walk it again whenever the threshold feels thin.",
    steps: [
      { id: "V16-WRK-003", name: "Black Salt Threshold Line", why: "Begin at the boundary. A line at the door is the oldest protection there is, and the easiest to lay." },
      { id: "V16-WRK-020", name: "Salt Scrub & Floor Wash Cleansing", why: "Before anything is kept out, what is already inside gets cleared, from the back of the house to the front door." },
      { id: "V16-WRK-001", name: "Fiery Wall of Protection", why: "The classic candle working of the book: a wall of fire raised around a person or a home." },
      { id: "V16-WRK-007", name: "Salt & Iron Horseshoe Door Charm", why: "Salt for purity and iron for strength, fixed over the door so the protection stays when the candles are out." },
      { id: "V16-WRK-006", name: "Psalm 91 House Protection", why: "Words kept in the house. The psalm tradition closes the path by giving the home a text to stand behind." }
    ]
  },
  {
    slug: "meet-the-moon",
    title: "Meet the Moon",
    intro: "The moon is the book's first clock. Walk one whole cycle, phase by phase.",
    closing: "One full cycle, walked. The next new moon starts the path again.",
    steps: [
      { id: "V7-ADD-001", name: "The lunar cycle as a working calendar", why: "Start with the whole shape of the month, so each phase that follows has a place to sit." },
      { id: "V7-ADD-002", name: "New Moon (phase)", why: "The cycle opens in darkness: the hour for beginnings, seeds, and intentions set quietly." },
      { id: "V7-ADD-004", name: "First Quarter", why: "The light is half grown and pushing. Work here asks for momentum, and for decisions that hold." },
      { id: "V7-ADD-006", name: "Full Moon (phase)", why: "The height of the cycle: culmination, charging, and gratitude for what the month has carried." },
      { id: "V7-ADD-008", name: "Last Quarter", why: "The light turns down. What the full moon showed you, the last quarter asks you to release." },
      { id: "V7-ADD-010", name: "Dark Moon", why: "The cycle closes in rest, in the quiet the next new moon grows out of." }
    ]
  },
  {
    slug: "herbs-of-the-craft",
    title: "Herbs of the Craft",
    intro: "Six plants that carry half the book between them. Meet them one at a time.",
    closing: "Six herbs met. The rest of the garden waits in Volume III, in the book's own order.",
    steps: [
      { id: "V3-BOT-001", name: "Lavender", why: "Begin with the gentlest herb in the book: calm, cleanliness, and a quiet house." },
      { id: "V3-BOT-004", name: "Rosemary", why: "The herb of remembrance, carried for memory, protection, and clear thinking." },
      { id: "V3-BOT-006", name: "Chamomile", why: "A small sun in a cup: the soft end of the craft, in soothing, settling, and sleep." },
      { id: "V3-BOT-013", name: "Thyme", why: "The old strewing herb of courage, burned and scattered long before it was ever cooked with." },
      { id: "V3-BOT-016", name: "Bay Laurel", why: "Leaves for wishes and victory, written on and burned, and kept over doors since the ancient world." },
      { id: "V3-BOT-002", name: "Mugwort", why: "End with the dream herb, and read its safety notes twice. Mugwort opens doors that need care." }
    ]
  }
];
var TRAIL_PROGRESS_KEY = "bos-trail-progress";
function trailBySlug(slug) {
  for (var i = 0; i < TRAILS.length; i++) if (TRAILS[i].slug === slug) return TRAILS[i];
  return null;
}
function trailProgressAll() {
  try {
    var p = JSON.parse(localStorage.getItem(TRAIL_PROGRESS_KEY) || "{}");
    return p && typeof p === "object" ? p : {};
  } catch (e) { return {}; }
}
function trailState(slug) {
  var trail = trailBySlug(slug);
  var raw = trailProgressAll()[slug] || {};
  var step = parseInt(raw.step, 10);
  if (isNaN(step) || step < 0) step = 0;
  if (trail && step > trail.steps.length - 1) step = trail.steps.length - 1;
  return { step: step, done: !!raw.done };
}
function saveTrailState(slug, st) {
  var all = trailProgressAll();
  all[slug] = { step: st.step, done: !!st.done };
  try { localStorage.setItem(TRAIL_PROGRESS_KEY, JSON.stringify(all)); } catch (e) {}
}
function viewTrail(slug) {
  var trail = trailBySlug(slug);
  var root = el("div");
  if (!trail) {
    root.appendChild(el("h1", null, "That trail is not in this book"));
    root.appendChild(el("p", null, "The link may be old, or the trail may not be written yet."));
    var homeA = el("a", "btn btn-primary", "Back to the home doors"); homeA.href = "#/"; root.appendChild(homeA);
    setView(root, "Trail not found");
    return;
  }
  var back = el("a", "btn btn-quiet", "Back to the home doors"); back.href = "#/"; root.appendChild(back);
  root.appendChild(el("h1", null, trail.title));
  root.appendChild(el("p", "measure", trail.intro));
  var stage = el("div"); root.appendChild(stage);
  setView(root, trail.title);
  var entryCache = {};
  function entryFor(id) {
    if (entryCache[id]) return Promise.resolve(entryCache[id]);
    return apiSoft("/api/entries/" + escId(id)).then(function (raw) {
      var e = raw ? normEntry(raw) : null;
      if (e) entryCache[id] = e;
      return e;
    });
  }
  function renderDone() {
    stage.appendChild(el("h2", null, "Path complete"));
    stage.appendChild(el("p", "measure", trail.closing));
    var chips = el("div", "trail-chips");
    chips.setAttribute("aria-label", "Every step of this trail");
    trail.steps.forEach(function (s, si) {
      var a = el("a", "trail-chip", (si + 1) + ". " + s.name);
      a.href = "#/entry/" + escId(s.id);
      chips.appendChild(a);
    });
    stage.appendChild(chips);
    var row = el("div", "my-actions");
    var again = el("button", "btn btn-primary", "Walk it again"); again.type = "button";
    again.addEventListener("click", function () {
      saveTrailState(trail.slug, { step: 0, done: false });
      render();
      stage.scrollIntoView();
    });
    row.appendChild(again);
    stage.appendChild(row);
  }
  function render() {
    var st = trailState(trail.slug);
    stage.innerHTML = "";
    if (st.done) { renderDone(); return; }
    var i = st.step, step = trail.steps[i], total = trail.steps.length;
    stage.appendChild(el("p", "trail-progress", "Step " + (i + 1) + " of " + total));
    if (i > 0) {
      var chips = el("div", "trail-chips");
      chips.setAttribute("aria-label", "Steps walked so far");
      trail.steps.slice(0, i).forEach(function (s, si) {
        var b = el("button", "trail-chip", (si + 1) + ". " + s.name);
        b.type = "button";
        b.addEventListener("click", function () {
          saveTrailState(trail.slug, { step: si, done: false });
          render();
          stage.scrollIntoView();
        });
        chips.appendChild(b);
      });
      stage.appendChild(chips);
    }
    var card = el("article", "card trail-step");
    card.appendChild(el("h2", null, step.name));
    var sumBox = el("div");
    sumBox.appendChild(el("p", "loading", "Opening the entry..."));
    card.appendChild(sumBox);
    entryFor(step.id).then(function (e) {
      sumBox.innerHTML = "";
      if (e && e.summary) { var tsum = el("p", "summary"); mdInline(tsum, e.summary); sumBox.appendChild(tsum); }
      else if (!e) sumBox.appendChild(el("p", "empty-note", "This entry could not be loaded just now. You can still open it below."));
    });
    var why = el("div", "trail-why");
    why.appendChild(el("p", "trail-why-label", "Why this step"));
    why.appendChild(el("p", null, step.why));
    card.appendChild(why);
    var actions = el("div", "my-actions");
    var open = el("a", "btn", "Open the entry"); open.href = "#/entry/" + escId(step.id);
    actions.appendChild(open);
    var next = el("button", "btn btn-primary", i === total - 1 ? "Finish" : "Next step");
    next.type = "button";
    next.addEventListener("click", function () {
      if (i === total - 1) saveTrailState(trail.slug, { step: i, done: true });
      else saveTrailState(trail.slug, { step: i + 1, done: false });
      render();
      stage.scrollIntoView();
    });
    actions.appendChild(next);
    card.appendChild(actions);
    stage.appendChild(card);
  }
  render();
}

/* ---------- views: home ---------- */
/* ---------- today: almanac fetch, location, detail sheet ---------- */
var WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
var MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/* Planetary day rulers by weekday index (Sunday first). Mirrors the
   Worker's DAY_RULERS so the sheet can still name the day when the
   almanac fetch itself fails (T5). */
var DAY_RULER_BY_WEEKDAY = ["Sun", "Moon", "Mars", "Mercury", "Jupiter", "Venus", "Saturn"];

/* Location for planetary hours. Coordinates are stored on this device
   only, and only after the reader taps "Use my location" in the Today
   sheet: nothing is asked for uninvited (T-18), and without them the
   hours are honestly absent, never estimated from a default sky. */
var GEO_KEY = "bos-geo";
function storedGeo() {
  try {
    var g = JSON.parse(localStorage.getItem(GEO_KEY) || "null");
    if (g && isFinite(g.lat) && isFinite(g.lon)) return { lat: Number(g.lat), lon: Number(g.lon) };
  } catch (e) { /* no stored location */ }
  return null;
}
function saveGeo(lat, lon) {
  try { localStorage.setItem(GEO_KEY, JSON.stringify({ lat: lat, lon: lon })); } catch (e) {}
}
function localDateStr(d) {
  function p(n) { return (n < 10 ? "0" : "") + n; }
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate());
}
/* Every Today fetch (Home card and sheet) carries the client's local
   date, its UTC offset in minutes east, and the stored coordinates
   when they exist. */
function todayUrl(dateStr) {
  var p = new URLSearchParams();
  p.set("date", dateStr);
  p.set("tz", String(-new Date().getTimezoneOffset()));
  var g = storedGeo();
  if (g) { p.set("lat", String(g.lat)); p.set("lon", String(g.lon)); }
  return "/api/today?" + p.toString();
}
function fmtHourTime(iso) {
  /* The API returns offset ISO strings ("2026-06-21T05:17:00-04:00");
     the wall time is the string's own, so slice it rather than letting
     Date reinterpret the instant in another zone. */
  var m = String(iso || "").match(/T(\d{2}:\d{2})/);
  return m ? m[1] : String(iso || "");
}

/* The Today detail sheet (Addendum 4, T1-T6). Opens on TODAY every
   time (G5 reset); one step of day navigation, to tomorrow and back,
   is all v2 allows (T1, deliberate). */
function openTodaySheet(opener) {
  var backdrop = el("div", "sheet-backdrop today-backdrop");
  var sheet = el("div", "sheet today-sheet");
  sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-modal", "true"); sheet.setAttribute("aria-label", "Today in the almanac");
  sheet.appendChild(el("div", "sheet-handle"));
  var head = el("div", "sheet-head");
  var title = el("h2", null, "");
  head.appendChild(title);
  var swapBtn = el("button", "btn btn-quiet", "Tomorrow"); swapBtn.type = "button";
  head.appendChild(swapBtn);
  var closeBtn = el("button", "btn btn-quiet", "Close"); closeBtn.type = "button";
  head.appendChild(closeBtn);
  sheet.appendChild(head);
  var body = el("div");
  sheet.appendChild(body);
  document.body.appendChild(backdrop);
  document.body.appendChild(sheet);

  var viewDate = new Date(); viewDate.setHours(0, 0, 0, 0);
  var seq = 0;
  function isTodayView() { return localDateStr(viewDate) === localDateStr(new Date()); }
  function close() {
    backdrop.remove(); sheet.remove();
    document.removeEventListener("keydown", onKey, true);
    if (opener && opener.focus) opener.focus();
  }
  function onKey(ev) { if (ev.key === "Escape") { ev.stopPropagation(); close(); } }
  document.addEventListener("keydown", onKey, true);
  backdrop.addEventListener("click", close);
  closeBtn.addEventListener("click", close);
  swapBtn.addEventListener("click", function () {
    var d = new Date(); d.setHours(0, 0, 0, 0);
    if (isTodayView()) d.setDate(d.getDate() + 1);
    viewDate = d;
    render();
  });

  function render() {
    var mine = ++seq;
    var dateStr = localDateStr(viewDate);
    title.textContent = WEEKDAY_NAMES[viewDate.getDay()] + ", " + MONTH_NAMES[viewDate.getMonth()] + " " + viewDate.getDate();
    swapBtn.textContent = isTodayView() ? "Tomorrow" : "Back to today";
    body.innerHTML = "";
    body.appendChild(skelLine()); body.appendChild(skelLine("mid")); body.appendChild(skelLine("short"));
    api(todayUrl(dateStr)).then(function (t) {
      if (mine !== seq) return;
      paint(t, dateStr, mine);
    }).catch(function () {
      if (mine !== seq) return;
      /* T5: never a blank sheet. The date and the planetary day are
         computable on the client; the moon is honestly missing. */
      body.innerHTML = "";
      var sec = el("section", "today-sec");
      sec.appendChild(el("h3", null, "Planetary day"));
      sec.appendChild(el("p", null, DAY_RULER_BY_WEEKDAY[viewDate.getDay()] + " day"));
      body.appendChild(sec);
      body.appendChild(el("p", null, "Moon details could not be loaded."));
      var retry = el("button", "btn", "Retry"); retry.type = "button";
      retry.addEventListener("click", render);
      body.appendChild(retry);
    });
  }

  function paint(t, dateStr, token) {
    body.innerHTML = "";
    /* Moon (T2 first section). No rise/set fields exist in the API,
       so none are shown. */
    var moon = el("section", "today-sec");
    moon.appendChild(el("h3", null, "Moon"));
    if (t.moon_phase) moon.appendChild(el("p", null, t.moon_phase));
    if (typeof t.illumination === "number") moon.appendChild(el("p", null, "Illumination: " + Math.round(t.illumination * 100) + "%"));
    if (t.moon_sign) moon.appendChild(el("p", null, "Moon in " + t.moon_sign));
    body.appendChild(moon);

    /* Planetary day: the ruler and the day name as chips into a
       filtered search (T6, one tap). Domain chips would need domain
       data the API does not carry; the ruler itself is the honest
       chip set. */
    var day = el("section", "today-sec");
    day.appendChild(el("h3", null, "Planetary day"));
    if (t.planetary_day_ruler) {
      day.appendChild(el("p", null, t.planetary_day_ruler + " day"));
      var chips = el("p", "chip-row");
      [t.planetary_day_ruler, t.weekday || WEEKDAY_NAMES[viewDate.getDay()]].forEach(function (name) {
        if (!name) return;
        var a = el("a", "tag", name);
        a.href = "#/search?q=" + encodeURIComponent(name);
        a.addEventListener("click", close);
        chips.appendChild(a); chips.appendChild(document.createTextNode(" "));
      });
      day.appendChild(chips);
    }
    body.appendChild(day);

    /* Planetary hours (T3). NOTE for future editors: this is a table,
       not a collapsible list, so the G1 collapse law does not apply:
       all 12 day hours and all 12 night hours always show. */
    var hours = el("section", "today-sec");
    hours.appendChild(el("h3", null, "Planetary hours"));
    var ph = t.planetary_hours;
    if (ph && ph.day && ph.night) {
      [["day", "Day hours"], ["night", "Night hours"]].forEach(function (pair) {
        hours.appendChild(el("h4", "hour-group-label", pair[1]));
        var table = el("div", "hour-table");
        (ph[pair[0]] || []).forEach(function (h) {
          var row = el("div", "hour-row");
          /* The badge lights only when this row's own span holds
             the current moment. Before sunrise the API's current
             hour belongs to last night's table, which this sheet
             does not show, so no row here may wear the badge. */
          var isNow = isTodayView() && ph.current && ph.current.period === pair[0] && ph.current.n === h.n
            && Date.parse(h.start) <= Date.now() && Date.now() < Date.parse(h.end);
          if (isNow) row.classList.add("hour-now");
          row.appendChild(el("span", "hour-n", String(h.n)));
          row.appendChild(el("span", "hour-ruler", h.ruler));
          row.appendChild(el("span", "hour-span", fmtHourTime(h.start) + " to " + fmtHourTime(h.end)));
          if (isNow) row.appendChild(el("span", "badge badge-now", "Now"));
          table.appendChild(row);
        });
        hours.appendChild(table);
      });
      hours.appendChild(el("p", "hour-note", "Hours are unequal hours: daylight and night are each divided by 12, so an hour's length changes with the season."));
    } else if (storedGeo()) {
      hours.appendChild(el("p", null, "Planetary hours could not be counted for this date and place."));
    } else {
      hours.appendChild(el("p", null, "Planetary hours need your location, because they are counted from your sunrise."));
      var geoBtn = el("button", "btn", "Use my location"); geoBtn.type = "button";
      geoBtn.addEventListener("click", function () {
        if (!navigator.geolocation) { toast("This device cannot share a location."); return; }
        geoBtn.disabled = true;
        navigator.geolocation.getCurrentPosition(function (pos) {
          saveGeo(pos.coords.latitude, pos.coords.longitude);
          render();
        }, function () {
          geoBtn.disabled = false;
          toast("Location was not shared.");
        });
      });
      hours.appendChild(geoBtn);
    }
    body.appendChild(hours);

    /* Festivals & observances (T2) are omitted: the API carries no
       structured festival dates yet, and the section is never
       fabricated. It joins this sheet when the data exists. */

    /* On this day in my journal (T2 last section): personal styling,
       rendered only when entries from this month-day in earlier
       years (or earlier this year) exist; absent entirely otherwise. */
    apiSoft("/api/me/journal").then(function (data) {
      if (token !== seq) return;
      var md = dateStr.slice(5);
      var mineEntries = asArray(data, ["journal_entries", "entries", "results"]).filter(function (j) {
        return j.entry_date && String(j.entry_date).slice(5) === md && String(j.entry_date) < dateStr;
      });
      if (!mineEntries.length) return;
      var sec = el("section", "today-sec today-personal");
      sec.appendChild(el("p", "my-kicker", "My layer"));
      sec.appendChild(el("h3", null, "On this day in my journal"));
      mineEntries.forEach(function (j) {
        var card = el("div", "today-journal-card");
        var link = el("a", null, j.title || titleCase(j.kind || "practice"));
        link.href = "#/journal?edit=" + j.id;
        link.addEventListener("click", close);
        card.appendChild(link);
        card.appendChild(el("p", "claim-note", String(j.entry_date).slice(0, 10)));
        sec.appendChild(card);
      });
      body.appendChild(sec);
    });
  }

  render();
  closeBtn.focus();
}

function viewHome() {
  var root = el("div");
  /* T-9 (Homepage Feel Audit): the first screenful holds exactly the
     Today card, the search hero, and the top edge of the first door.
     The masthead is one compact line so nothing competes with them. */
  root.appendChild(el("h1", "home-title", "The Ultimate Book of Shadows"));
  root.appendChild(el("p", "home-subtitle", "Browse it in order, start from what you need, or start from what you have."));

  var today = el("section"); today.setAttribute("aria-label", "Today");
  var strip = el("div", "today-strip framed"); strip.appendChild(el("span", null, "Loading today..."));
  /* The card is a transport (T-12): one tap opens the Today sheet at
     the full day. It performs no action itself. */
  strip.classList.add("today-open");
  strip.setAttribute("role", "button");
  strip.setAttribute("tabindex", "0");
  strip.setAttribute("aria-label", "Open the full day: moon, planetary day, and planetary hours");
  strip.addEventListener("click", function () { openTodaySheet(strip); });
  strip.addEventListener("keydown", function (ev) {
    if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openTodaySheet(strip); }
  });
  today.appendChild(strip); root.appendChild(today);
  function fillToday(t) {
    strip.innerHTML = "";
    if (!t || typeof t !== "object") { strip.appendChild(el("span", null, "Today: moon and timing will appear here when the almanac is connected.")); return; }
    /* Almanac line: "Friday, December 11 · New Moon · Venus day". */
    var dateMatch = typeof t.date === "string" ? t.date.match(/(\d{4})-(\d{2})-(\d{2})/) : null;
    if (t.weekday && dateMatch && t.moon_phase) {
      var MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
      var line = t.weekday + ", " + MONTHS[parseInt(dateMatch[2], 10) - 1] + " " + parseInt(dateMatch[3], 10) + " \u00B7 " + t.moon_phase;
      if (t.planetary_day_ruler) line += " \u00B7 " + t.planetary_day_ruler + " day";
      strip.appendChild(el("span", null, line));
      if (t.moon_sign) strip.appendChild(el("span", null, "Moon in " + t.moon_sign));
      if (t.festival) { var fs = el("span"); var fst = el("strong", null, "Near festival: "); fs.appendChild(fst); fs.appendChild(document.createTextNode(t.festival)); strip.appendChild(fs); }
      strip.appendChild(el("span", "today-more", "Tap for the full day"));
      return;
    }
    var bits = [];
    if (t.date) bits.push(["Date", t.date]);
    if (t.moon_phase) bits.push(["Moon", t.moon_phase]);
    if (t.moon_sign) bits.push(["Moon in", t.moon_sign]);
    if (t.planetary_day) bits.push(["Day", t.planetary_day]);
    if (t.day_ruler) bits.push(["Ruled by", t.day_ruler]);
    if (t.planetary_hour) bits.push(["Hour", t.planetary_hour]);
    if (t.festival) bits.push(["Near festival", t.festival]);
    if (!bits.length) Object.keys(t).forEach(function (k) { if (typeof t[k] === "string") bits.push([titleCase(k), t[k]]); });
    bits.forEach(function (b) {
      var s = el("span"); var st = el("strong", null, b[0] + ": "); s.appendChild(st); s.appendChild(document.createTextNode(b[1])); strip.appendChild(s);
    });
    if (!bits.length) strip.appendChild(el("span", null, "Today: nothing special marked. A good day for reading."));
  }
  /* Instant paint: today's snapshot fills the card at once; the
     fresh almanac swaps in only when it differs. */
  var todayPath = todayUrl(localDateStr(new Date()));
  var snapT = snapRead(todayPath);
  if (snapT) fillToday(snapT);
  apiSoft(todayPath).then(function (t) {
    if (t && typeof t === "object") {
      if (!snapT || JSON.stringify(t) !== JSON.stringify(snapT)) fillToday(t);
    } else if (!snapT) fillToday(null);
  });

  /* Search hero: one row, input and gold button, straight to the
     Search view with the words in the URL. */
  var hero = el("form", "search-hero"); hero.setAttribute("role", "search");
  var heroField = el("div", "hero-field");
  var heroInput = el("input"); heroInput.type = "search"; heroInput.name = "q";
  heroInput.placeholder = "Search the book..."; heroInput.setAttribute("aria-label", "Search the book");
  heroInput.setAttribute("aria-autocomplete", "list"); heroInput.setAttribute("aria-expanded", "false"); heroInput.setAttribute("aria-controls", "heroSuggest");
  heroField.appendChild(heroInput);
  var heroSuggest = el("div", "suggest"); heroSuggest.id = "heroSuggest"; heroSuggest.hidden = true;
  heroField.appendChild(heroSuggest);
  hero.appendChild(heroField);
  attachAutocomplete(heroInput, heroSuggest);
  var heroGo = el("button", "btn btn-primary glow-action", "Search"); heroGo.type = "submit";
  hero.appendChild(heroGo);
  hero.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var v = heroInput.value.trim();
    location.hash = v ? "#/search?q=" + encodeURIComponent(v) : "#/search";
  });
  root.appendChild(hero);

  var doors = el("div", "doors");
  [
    { kicker: "Door one", title: "Browse by Volume", text: "Read the book in its own order, volume by volume, the way it was written.", href: "#/browse" },
    { kicker: "Door two", title: "Start from an Intention", text: "Begin with what you want to do: protect, heal, attract, banish, dream, divine, and more.", href: "#/intentions" },
    { kicker: "Door three", title: "Start from a Material", text: "Begin with what is already in your hands: an herb, a stone, a color, a day, a moon phase.", href: "#/materials" },
    { kicker: "Door four", title: "Search", text: "Search names, folk names, Latin names, intentions, and the full text of every entry.", href: "#/search" }
  ].forEach(function (d, di) {
    var a = el("a", di === 0 ? "door framed" : "door"); a.href = d.href;
    a.appendChild(el("span", "door-kicker", d.kicker));
    a.appendChild(el("h2", null, d.title));
    a.appendChild(el("p", null, d.text));
    doors.appendChild(a);
  });
  root.appendChild(doors);

  /* Map of the book: aggregated lenses, always lists, never a node graph. */
  var mapSec = el("section", "map-lenses");
  mapSec.setAttribute("aria-label", "Map of the book");
  mapSec.appendChild(el("h2", null, "Map of the book"));
  mapSec.appendChild(el("p", "measure", "The book seen by its threads. Pick a thread and follow it as a list."));
  var lensRow = el("p", "lens-row");
  var lensIntention = el("a", "btn btn-small", "By intention"); lensIntention.href = "#/intentions";
  var lensMaterial = el("a", "btn btn-small", "By material"); lensMaterial.href = "#/materials";
  lensRow.appendChild(lensIntention);
  lensRow.appendChild(lensMaterial);
  mapSec.appendChild(lensRow);
  root.appendChild(mapSec);
  var facetBox = el("div");
  mapSec.appendChild(facetBox);
  function fillFacets(f) {
    facetBox.innerHTML = "";
    if (!f) return;
    function chipRow(label, vals, param) {
      var items = asArray(vals).slice(0, 6);
      if (!items.length) return;
      var row = el("p", "lens-row");
      row.appendChild(el("span", "lens-label", label));
      items.forEach(function (v) {
        var name = typeof v === "string" ? v : (v.name || v.title || "");
        if (!name) return;
        var p = new URLSearchParams(); p.set(param, name);
        var a = el("a", "tag", name + (v.count != null ? " (" + v.count + ")" : ""));
        a.href = "#/search?" + p.toString();
        row.appendChild(a);
        row.appendChild(document.createTextNode(" "));
      });
      facetBox.appendChild(row);
    }
    chipRow("Planets", f.planets || f.planet, "planet");
    chipRow("Elements", f.elements || f.element, "element");
  }
  snapFirst("/api/facets", fillFacets);

  var contWrap = el("section"); contWrap.id = "continueRail"; contWrap.hidden = true;
  contWrap.appendChild(el("h2", null, "Continue reading"));
  var rail = el("div", "rail"); contWrap.appendChild(rail); root.appendChild(contWrap);
  apiSoft("/api/me/continue").then(function (data) {
    var items = asArray(data, ["entries", "items", "continue", "results"]);
    if (!items.length) return;
    items.slice(0, 8).forEach(function (e) { rail.appendChild(entryCard(e)); });
    contWrap.hidden = false;
  });

  /* P6-1: curated trails sit under the Map lenses and the Continue
     rail, as their own Home section. At most three, each card showing
     where the reader left it. */
  var trailsSec = el("section", "trails-home");
  trailsSec.setAttribute("aria-label", "Trails");
  trailsSec.appendChild(el("h2", null, "Trails"));
  trailsSec.appendChild(el("p", "measure", "Short paths through the book, walked one entry at a time. Each step says why it is there."));
  TRAILS.slice(0, 3).forEach(function (t) {
    var st = trailState(t.slug);
    var card = el("article", "card trail-card");
    var h = el("h3");
    var a = el("a", null, t.title); a.href = "#/trail/" + t.slug;
    h.appendChild(a); card.appendChild(h);
    card.appendChild(el("p", null, t.intro));
    var meta = t.steps.length + " steps";
    if (st.done) meta += " \u00B7 Completed";
    else if (st.step > 0) meta += " \u00B7 Step " + (st.step + 1) + " of " + t.steps.length;
    card.appendChild(el("p", "meta-row", meta));
    var open = el("a", "btn btn-small", st.done ? "Walk it again" : (st.step > 0 ? "Continue the trail" : "Start the trail"));
    open.href = "#/trail/" + t.slug;
    card.appendChild(el("p")).appendChild(open);
    trailsSec.appendChild(card);
  });
  root.appendChild(trailsSec);

  var volSection = el("section"); volSection.id = "volumes";
  volSection.appendChild(el("h2", null, "Browse by Volume"));
  var list = el("ul", "volume-grid");
  for (var si = 0; si < 4; si++) { var sli = el("li"); sli.appendChild(el("div", "skel skel-row")); list.appendChild(sli); }
  volSection.appendChild(list); root.appendChild(volSection);
  setView(root, "Home");
  fillVolumeList(list);
}

/* Shared by Home and the Browse tab: the canonical 18-volume list. */
function fillVolumeList(list, osBox) {
  function renderVols(data) {
    var vols = asArray(data, ["volumes", "results"]).map(normVolume);
    list.innerHTML = "";
    if (osBox) osBox.innerHTML = "";
    vols.sort(function (a, b) { return (a.number || 0) - (b.number || 0); });
    /* Other Sources (Part 4): the OS volume never renders as a
       nineteenth card in the core grid. It gets its own separated
       block below the grid, and only when such a volume exists. */
    var osVols = vols.filter(function (v) { return isOtherSources(v); });
    vols = vols.filter(function (v) { return !isOtherSources(v); });
    vols.forEach(function (v) {
      var li = el("li", "volume-item");
      var a = el("a"); a.href = "#/volume/" + v.number;
      a.appendChild(el("span", "v-num", "Volume " + v.number));
      a.appendChild(el("span", "v-title", v.title));
      if (v.subtitle) a.appendChild(el("span", null, v.subtitle));
      /* G2: counts count what the label says. Built and catalog are two
         labelled numbers, never one mixed total. */
      if (v.built != null && v.catalog != null) a.appendChild(el("span", "v-count", v.built + " built \u00B7 " + v.catalog + " in catalog"));
      else if (v.count != null) a.appendChild(el("span", "v-count", v.count + " entries"));
      li.appendChild(a); list.appendChild(li);
    });
    if (!vols.length) list.appendChild(el("li", null, "No volumes returned yet."));
    if (osBox && osVols.length) {
      var osv = osVols[0];
      var block = el("section", "other-sources-block");
      block.setAttribute("aria-label", "Other Sources");
      block.appendChild(el("h2", null, "Other Sources"));
      block.appendChild(el("p", "os-boundary", "The book's core is Wiccan. These entries come from other traditions and sources, kept apart from the eighteen volumes, and cross-linked where the same subject appears in both."));
      var door = el("a", "os-door");
      door.href = "#/volume/" + osv.number;
      door.appendChild(el("span", "os-door-title", "Open Other Sources"));
      if (osv.built != null && osv.catalog != null) door.appendChild(el("span", "v-count", osv.built + " built \u00B7 " + osv.catalog + " in catalog"));
      else if (osv.count != null) door.appendChild(el("span", "v-count", osv.count + " entries"));
      door.appendChild(el("span", "continue-arrow", "\u2192"));
      block.appendChild(door);
      osBox.appendChild(block);
    }
  }
  /* Instant paint: the snapshot renders first; the fresh list swaps
     in only when it actually differs. */
  var snap = snapRead("/api/volumes");
  if (snap) renderVols(snap);
  api("/api/volumes").then(function (data) {
    if (!snap || JSON.stringify(data) !== JSON.stringify(snap)) renderVols(data);
  }).catch(function (err) {
    if (snap) return;
    list.innerHTML = ""; list.appendChild(el("li", null, "Volumes could not be loaded. " + err.message));
  });
}

/* ---------- views: browse (the volume list as its own tab) ---------- */
function viewBrowse() {
  var root = el("div");
  root.appendChild(el("h1", null, "Browse by Volume"));
  root.appendChild(el("p", "lead-summary measure", "The whole book in its own order. Open a volume to read it entry by entry, the way it was written."));
  /* B3: on return visits to Browse, a slim continue card names the
     last volume visited. Never on the first ever Browse open. */
  var lastVol = null, browseSeen = false;
  try {
    lastVol = localStorage.getItem("bos-last-volume");
    browseSeen = !!localStorage.getItem("bos-browse-seen");
    localStorage.setItem("bos-browse-seen", "1");
  } catch (e) { /* private mode */ }
  if (lastVol && browseSeen) {
    var cont = el("a", "continue-volume");
    cont.href = "#/volume/" + encodeURIComponent(lastVol);
    cont.appendChild(el("span", "continue-label", String(lastVol) === "19" ? "Continue in Other Sources" : "Continue in Volume " + toRoman(lastVol)));
    cont.appendChild(el("span", "continue-arrow", "\u2192"));
    root.appendChild(cont);
  }
  var list = el("ul", "volume-grid");
  for (var si = 0; si < 6; si++) { var sli = el("li"); sli.appendChild(el("div", "skel skel-row")); list.appendChild(sli); }
  root.appendChild(list);
  /* Other Sources renders into its own container below the grid
     (Part 4), never as a grid card. */
  var osBox = el("div", "browse-other-sources");
  root.appendChild(osBox);
  setView(root, "Browse by Volume");
  fillVolumeList(list, osBox);
}

/* ---------- volume sections (Part 3) ----------
   The section an entry belongs to inside its volume rides on the
   entry record itself as `section` (a display name), per the
   confirmed scheme in ~/workspace/book-of-shadows/data/
   sections-scheme.md. Grouping reads entry.section ONLY; category
   is a different field and is never treated as the section. */
function sectionOf(raw) {
  var e = normEntry(raw);
  var s = e && e.section;
  return typeof s === "string" ? s.trim() : "";
}
/* Section open and show-all states live per volume page (number +
   offset) for the session and reset when the page key changes (G5).
   Default rule: a page with 3 or fewer sections rests with all of
   them open; a page with more opens only the first section, the
   rest collapsed with their rows unrendered, the same discipline
   as the search sections. An open section renders its first 25
   entries with a "Show all N in <Section>" expander. */
var volSectionState = { key: "", open: null, showAll: {} };
function volSectionStateFor(key, names) {
  if (volSectionState.key !== key || !volSectionState.open) {
    var open = {};
    names.forEach(function (n, i) { if (names.length <= 3 || i === 0) open[n] = true; });
    volSectionState = { key: key, open: open, showAll: {} };
  }
  return volSectionState;
}
var VOLUME_SECTION_CAP = 25;
function renderVolumeSections(box, items, num, offset) {
  var bySec = {}, order = [], unsectioned = [];
  items.forEach(function (e) {
    var s = sectionOf(e);
    if (!s) { unsectioned.push(e); return; }
    if (!bySec[s]) { bySec[s] = []; order.push(s); }
    bySec[s].push(e);
  });
  var state = volSectionStateFor("vol:" + num + "|" + offset, order);
  var builtSecs = [];
  order.forEach(function (name) {
    var secEl = volumeSection(name, bySec[name], state);
    builtSecs.push({ name: name, sec: secEl, items: bySec[name] });
    box.appendChild(secEl);
  });
  /* Section quick-jump (QA 2026-12-11): with the whole volume on one
     page, a reader aiming at one pantheon should not scroll past
     every other. At four or more sections a chip row names each
     section with its count; a tap opens that section if it rests
     collapsed and scrolls its header into place (the headers are
     sticky, so it stays visible while the section is read). */
  if (builtSecs.length >= 4) {
    var jump = el("nav", "vol-jump");
    jump.setAttribute("aria-label", "Sections in this volume");
    jump.appendChild(el("span", "vol-jump-label", "Sections"));
    builtSecs.forEach(function (b) {
      var chip = el("button", "tag chip-btn"); chip.type = "button";
      chip.appendChild(document.createTextNode(b.name + " "));
      chip.appendChild(el("span", "count-badge", String(b.items.length)));
      chip.addEventListener("click", function () {
        var hb = b.sec.querySelector(".group-toggle");
        if (hb && hb.getAttribute("aria-expanded") !== "true") hb.click();
        var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        b.sec.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      });
      jump.appendChild(chip);
    });
    box.insertBefore(jump, box.firstChild);
  }
  /* Entries with no section value form one final unheaded run, in
     list order, after the last section. The scheme assigns every
     active entry a section, so this is a tolerance path, not the
     expected shape. */
  if (unsectioned.length) {
    var ul = el("ul", "card-list card-list-compact vol-unsectioned");
    unsectioned.forEach(function (e) {
      var li = el("li"); li.appendChild(entryCard(e, { hideVolume: true, clampSummary: true })); ul.appendChild(li);
    });
    box.appendChild(ul);
  }
}
function volumeSection(name, items, state) {
  var sec = el("section", "result-group vol-section");
  var head = el("h2", "result-group-head");
  var hb = el("button", "group-toggle"); hb.type = "button";
  hb.appendChild(el("span", "group-name", name));
  hb.appendChild(el("span", "count-badge", String(items.length)));
  var chev = el("span", "group-chev", "\u25B8");
  hb.appendChild(chev);
  head.appendChild(hb);
  sec.appendChild(head);
  var body = el("div", "result-group-body");
  sec.appendChild(body);
  function isOpen() { return !!state.open[name]; }
  function paint() {
    hb.setAttribute("aria-expanded", String(isOpen()));
    chev.textContent = isOpen() ? "\u25BE" : "\u25B8";
    body.innerHTML = "";
    if (!isOpen()) return;
    var showAll = !!state.showAll[name];
    var shown = (items.length > VOLUME_SECTION_CAP && !showAll) ? items.slice(0, VOLUME_SECTION_CAP) : items;
    var list = el("ul", "card-list card-list-compact");
    shown.forEach(function (e) {
      var li = el("li"); li.appendChild(entryCard(e, { hideVolume: true, clampSummary: true })); list.appendChild(li);
    });
    body.appendChild(list);
    if (items.length > VOLUME_SECTION_CAP) {
      var sb = el("button", "btn btn-quiet group-show-all", showAll ? "Show fewer" : "Show all " + items.length + " in " + name);
      sb.type = "button";
      sb.addEventListener("click", function () {
        if (showAll) delete state.showAll[name]; else state.showAll[name] = true;
        paint();
      });
      body.appendChild(sb);
    }
  }
  hb.addEventListener("click", function () {
    if (isOpen()) delete state.open[name]; else state.open[name] = true;
    paint();
  });
  paint();
  return sec;
}

/* ---------- views: volume ---------- */
var VOLUME_INTROS = {
  1: "Foundations covers the basic vocabulary, tools, and ideas the rest of the book builds on.",
  2: "Gods & Beings gathers deities and powers from the world's traditions, one entry each.",
  3: "Plants covers herbs, trees, and fungi, with their parts, preparations, and safety notes.",
  4: "Crystals & Minerals covers stones and minerals, their properties, and how to handle them safely.",
  5: "Natural World covers landscapes, waters, weather, and the materials of the land itself.",
  6: "Colors, Pigments & Dyes covers colors and the pigments and dyes that make them.",
  7: "Astronomy, Astrology & Timing covers the sky, the calendar, and choosing the right moment.",
  8: "Sacred Space covers places of power, temples, and the ground people set apart.",
  9: "Animals covers wild and domestic creatures and the mythical ones, and what they have meant.",
  10: "Dreams & Sleep covers dream motifs, sleep states, and the traditions that interpret them.",
  11: "Calendars & Festivals covers the year's turning points, historical and modern.",
  12: "Symbols, Numbers & Scripts covers signs, runes, alphabets, and meaningful numbers.",
  13: "Divination covers tarot, runes, I Ching, geomancy, and the other systems for asking questions.",
  14: "Practical Craft & Safety covers hands-on skills, safety, and the legal and ethical ground rules.",
  15: "Expanded & Cross-Disciplinary covers topics that bridge the book's volumes and the wider world.",
  16: "Workings is the library of complete workings, organized by what they are for.",
  17: "Formulary collects recipes and preparations: oils, washes, powders, inks, and more.",
  18: "Spirits & the Dead covers spirits, angels, demons, and the honored dead."
};
function viewVolume(num, params, opts) {
  opts = opts || {};
  var root = el("div");
  var bc = el("nav", "breadcrumb"); bc.setAttribute("aria-label", "Breadcrumb");
  bc.innerHTML = ""; var home = el("a", null, "Home"); home.href = "#/"; bc.appendChild(home);
  var bcTail = el("span", null, " \u203A Volume " + num);
  bc.appendChild(bcTail);
  root.appendChild(bc);
  var cover = el("header", "volume-cover framed");
  var h = el("h1", null, "Volume " + num); cover.appendChild(h);
  /* B2: the intro shows in full on the first visit to a volume and
     collapses to one line on later visits, with an expand link. */
  if (VOLUME_INTROS[num]) {
    var introP = el("p", "volume-intro", VOLUME_INTROS[num]);
    cover.appendChild(introP);
    var introKey = "bos-vol-intro-" + num;
    var introSeen = false;
    try { introSeen = !!localStorage.getItem(introKey); } catch (e) { /* private mode */ }
    if (introSeen) {
      introP.classList.add("intro-collapsed");
      var aboutBtn = el("button", "btn btn-small btn-quiet", "About this volume");
      aboutBtn.type = "button";
      aboutBtn.addEventListener("click", function () { introP.classList.remove("intro-collapsed"); aboutBtn.remove(); });
      cover.appendChild(aboutBtn);
    } else {
      try { localStorage.setItem(introKey, "1"); } catch (e) { /* ignore */ }
    }
  }
  root.appendChild(cover);
  /* B3: remember the last volume visited for the Browse continue card. */
  try { localStorage.setItem("bos-last-volume", String(num)); } catch (e) { /* ignore */ }
  var status = el("p", "loading", "Loading entries..."); root.appendChild(status);
  var list = el("ul", "card-list card-list-compact"); root.appendChild(list);
  skeletonRowList(5, list);
  /* Sectioned rendering (Part 3) builds into its own container so a
     sectioned page never mixes section blocks into the flat list. */
  var sectionsBox = el("div", "volume-sections"); root.appendChild(sectionsBox);
  var pager = el("div", "prev-next"); root.appendChild(pager);
  setView(root, "Volume " + num);
  var offset = parseInt(params.get("offset") || "0", 10) || 0;
  var limit = 100;
  var pagePath = "/api/volumes/" + escId(num) + "/entries?limit=" + limit + "&offset=" + offset;
  /* Instant paint: this page's snapshot renders at once; the fresh
     page swaps in only while the reader has not scrolled or touched
     a field, and only when it actually differs. */
  var rendered = false;
  var touched = false;
  var onScrollV = function () { if (window.scrollY > 8) touched = true; };
  window.addEventListener("scroll", onScrollV, { passive: true });
  root.addEventListener("focusin", function () { touched = true; });
  function renderPage(volsData, pageData) {
    var vols = asArray(volsData, ["volumes", "results"]).map(normVolume);
    var v = vols.filter(function (x) { return String(x.number) === String(num); })[0];
    var isOS = isOtherSources(v) || String(num) === "19";
    if (v && isOS) {
      /* Other Sources (Part 4): Volume 19 is not a core volume and
         never wears the volume treatment. Its cover names it plainly
         and the boundary line sits under the cover. */
      h.textContent = "Other Sources";
      bcTail.textContent = " \u203A Other Sources";
      cover.classList.add("volume-cover-other");
      if (!root.querySelector(".os-boundary")) {
        var osLine = el("p", "os-boundary", "The book's core is Wiccan. These entries come from other traditions and sources, kept here in their own place, and cross-linked where the same subject appears in both.");
        cover.insertAdjacentElement("afterend", osLine);
      }
    } else if (v) h.textContent = "Volume " + v.number + ": " + v.title;
    var data = pageData;
    var items = asArray(data, ["entries", "items", "results"]);
    var total = (data && typeof data === "object" && data.total != null) ? data.total : null;
    status.remove();
    list.innerHTML = "";
    sectionsBox.innerHTML = "";
    pager.innerHTML = "";
    var oldMeta = root.querySelector(".meta-row");
    if (oldMeta) oldMeta.remove();
    rendered = true;
    if (!items.length) { list.appendChild(el("li", "empty-note", "No entries in this volume yet.")); return; }
    /* Part 3: when entries carry a section value, the page groups
       into headed sections. The grouping key is entry.section ONLY
       (the confirmed scheme: category is not the section field and
       is never overloaded as one). With no section values on the
       page, rendering is exactly the B1 behavior below. Sections
       follow first-appearance order in the volume's list order,
       which proxies the sections.json manifest order until the
       manifest itself is served. */
    var anySection = items.some(function (e) { return !!sectionOf(e); });
    if (anySection) {
      renderVolumeSections(sectionsBox, items, num, offset);
    } else {
      /* B1: category subheads and the entries inside them follow the
         volume's own list order as the API returns it (sort_order
         first), never an alphabetical re-sort. */
      var byCat = {};
      var catOrder = [];
      items.forEach(function (e) {
        var c = (normEntry(e) || {}).category || "";
        if (!byCat[c]) { byCat[c] = []; catOrder.push(c); }
        byCat[c].push(e);
      });
      catOrder.forEach(function (cat) {
        if (cat) { var li = el("li"); li.appendChild(el("h2", null, cat)); list.appendChild(li); }
        byCat[cat].forEach(function (e) { var li2 = el("li"); li2.appendChild(entryCard(e, { hideVolume: true, clampSummary: true })); list.appendChild(li2); });
      });
    }
    if (data.fullSet) {
      /* Whole volume on one page (see the wading fix in viewVolume):
         no pager, and the count line is the volume's true size. */
      if (total != null) root.insertBefore(el("p", "meta-row", total + " entries"), list);
    } else {
      if (offset > 0) { var prev = el("a", null, "Previous entries"); prev.href = "#/volume/" + num + "?offset=" + Math.max(0, offset - limit); pager.appendChild(prev); }
      if ((total != null && offset + items.length < total) || items.length === limit) {
        var next = el("a", null, "More entries"); next.href = "#/volume/" + num + "?offset=" + (offset + limit); pager.appendChild(next);
      }
      if (total != null) root.insertBefore(el("p", "meta-row", "Showing " + (offset + 1) + " to " + (offset + items.length) + " of " + total), list);
    }
    /* G5: a return visit (browser Back) restores the reader's place
       in the list, as search and entry pages already do. */
    if (opts.restoreY != null) {
      var ry = opts.restoreY;
      window.requestAnimationFrame(function () { window.scrollTo(0, ry); });
    }
  }
  var snapPage = snapRead(pagePath);
  if (snapPage) renderPage(snapRead("/api/volumes"), snapPage);
  Promise.all([
    apiSoft("/api/volumes"),
    api(pagePath)
  ]).then(function (res) {
    var firstData = res[1];
    var firstItems = asArray(firstData, ["entries", "items", "results"]);
    var total = (firstData && typeof firstData === "object" && firstData.total != null) ? firstData.total : null;
    var collect = offset === 0 && total != null && firstItems.length < total;
    if (rendered) {
      if (touched) { window.removeEventListener("scroll", onScrollV); return; }
      if (!(snapPage && firstData && JSON.stringify(firstData) === JSON.stringify(snapPage))) renderPage(res[0], firstData);
    } else renderPage(res[0], firstData);
    if (!collect) { window.removeEventListener("scroll", onScrollV); return; }
    /* Wading fix (QA 2026-12-11): the sectioned Browse shipped on
       100-entry pages, so a section header's count described only
       that page's slice (Egyptian Pantheon read 2 on page 1 and 25
       on page 2) and a section could not be reached whole. Following
       the pattern the intention and material pages already use, the
       remaining pages are fetched and the whole volume swaps in
       (only while the reader has not scrolled or touched a field),
       so sections, their counts, and the jump row describe the full
       volume. A failed later page leaves the first page standing. */
    var collected = firstItems.slice();
    (function nextPage(off) {
      if (off >= total) {
        window.removeEventListener("scroll", onScrollV);
        if (!touched) renderPage(res[0], { entries: collected, total: total, fullSet: true });
        return;
      }
      api("/api/volumes/" + escId(num) + "/entries?limit=" + limit + "&offset=" + off).then(function (d) {
        var rows = asArray(d, ["entries", "items", "results"]);
        if (!rows.length) { window.removeEventListener("scroll", onScrollV); return; }
        collected = collected.concat(rows);
        nextPage(off + limit);
      }).catch(function () { window.removeEventListener("scroll", onScrollV); });
    })(offset + limit);
  }).catch(function (err) {
    window.removeEventListener("scroll", onScrollV);
    if (rendered) return;
    list.innerHTML = ""; status.replaceWith(errorBox("This volume could not be loaded", err, "#/volume/" + num));
  });
}

/* G5: connection group collapse states, remembered per entry and
   group for the session (in memory; a fresh page load starts clean). */
var connExpandMemory = {};

/* ---------- family fields (entry step 8) ----------
   The sections object carries family-specific fields. Each family has an
   ordered key list taken from the spec; matching keys render in that
   order with human labels, then any remaining keys in data order.
   lore/history render with the description (step 9) and procedure after
   Uses (step 10), so they are excluded here. Keys the corpus actually
   uses today (technique, identification, preparation, care, cultivation)
   are included alongside the spec's field names, and unknown keys fall
   back to title-case labels, so no field is ever lost. */
var FAMILY_ORDERS = {
  2: ["epithets", "domains", "sacred_animals", "sacred_plants", "sacred_places", "offerings", "festival_dates", "genealogy", "iconography", "etiquette", "taboos", "syncretisms"],
  3: ["botanical_family", "family", "identification", "parts_used", "medicinal_actions", "actions", "preparations", "preparation", "harvest_timing", "harvest", "storage", "shelf_life", "cultivation", "habitat", "range", "habitat_range", "lookalikes", "substitutions", "sustainability", "legal"],
  4: ["mohs_hardness", "mohs", "chemical_formula", "formula", "crystal_system", "system", "mineral_family", "family", "identification", "chakra", "chakras", "zodiac", "water_safe", "sun_safe", "salt_safe", "toxicity", "natural_vs_synthetic", "synthetic", "misnomers", "origin", "cleansing", "charging", "care"],
  6: ["pigment_source", "source_material", "material", "lightfastness", "toxicity", "cultural_variation", "shade_distinctions", "shades", "candle_meaning", "general_meaning", "meaning"],
  7: ["ruler", "domains", "calculation", "calculation_rule", "avoid", "elections", "combined_elections", "timing"],
  8: ["coordinates", "location", "accessibility", "orientation", "materials", "geometry", "festival_dates", "etiquette", "legal"],
  9: ["habitat", "range", "habitat_range", "behaviour", "behavior", "folklore", "shadow_aspect", "role", "role_type", "season", "conservation", "legal", "earliest_source", "culture", "identification"],
  10: ["folk_meaning", "psychological_meaning", "spiritual_meaning", "meaning_folk", "meaning_psychological", "meaning_spiritual", "variants", "dreamer_feeling", "feeling", "recurrence", "omen_valence", "valence", "source", "modern_symbol"],
  11: ["alternate_names", "alt_names", "dates", "dates_by_tradition", "hemisphere", "origin", "foods", "activities", "rite_outline", "duration", "astronomical_anchor", "anchor"],
  13: ["keywords", "upright", "reversed", "shadow", "element", "astrology", "symbolism", "yes_no", "timing", "changing_lines", "judge", "witness", "hebrew_letter"],
  16: ["intent_family", "intention", "technique", "ingredients", "quantities", "substitutions", "timing", "steps", "words", "tools", "disposal", "safety", "ethics", "difficulty", "duration", "repeat"],
  17: ["proportions", "parts", "ingredients", "method", "use", "substitutions", "shelf_life", "storage", "safety"],
  18: ["rank", "sigil", "seal", "sigil_description", "office", "powers", "appearance", "legions", "planet", "metal", "direction", "paired_angel", "angel", "source_grimoire", "grimoire"]
};
var SECTION_LABELS = {
  identification: "Identification", technique: "Technique", care: "Care and keeping",
  cultivation: "Cultivation", preparation: "Preparation", preparations: "Preparations",
  botanical_family: "Botanical family", family: "Family", parts_used: "Parts used",
  medicinal_actions: "Medicinal actions (traditional claims)", actions: "Actions",
  harvest_timing: "Harvest timing", harvest: "Harvest", storage: "Storage and shelf life",
  shelf_life: "Shelf life", habitat: "Habitat and range", range: "Range",
  habitat_range: "Habitat and range", lookalikes: "Lookalikes", substitutions: "Substitutions",
  sustainability: "Sustainability and legal", legal: "Legal",
  mohs_hardness: "Mohs hardness", mohs: "Mohs hardness", chemical_formula: "Chemical formula",
  formula: "Formula", crystal_system: "Crystal system", system: "System",
  mineral_family: "Mineral family", chakra: "Chakra", chakras: "Chakras", zodiac: "Zodiac",
  water_safe: "Water safe", sun_safe: "Sun safe", salt_safe: "Salt safe", toxicity: "Toxicity",
  natural_vs_synthetic: "Natural or synthetic", synthetic: "Synthetic and imitations",
  misnomers: "Misnomers", origin: "Origin", cleansing: "Cleansing", charging: "Charging",
  epithets: "Epithets", domains: "Domains", sacred_animals: "Sacred animals",
  sacred_plants: "Sacred plants", sacred_places: "Sacred places", offerings: "Offerings",
  festival_dates: "Festival dates", genealogy: "Genealogy", iconography: "Iconography",
  etiquette: "Etiquette", taboos: "Taboos", syncretisms: "Syncretisms",
  behaviour: "Behaviour", behavior: "Behaviour", folklore: "Folklore",
  shadow_aspect: "Shadow aspect", role: "Role", role_type: "Role", season: "Season",
  conservation: "Conservation and legal", earliest_source: "Earliest source", culture: "Culture",
  pigment_source: "Pigment source", source_material: "Source material", material: "Material",
  lightfastness: "Lightfastness", cultural_variation: "Cultural variation",
  shade_distinctions: "Shade distinctions", shades: "Shades", candle_meaning: "Candle meaning",
  general_meaning: "General meaning", meaning: "Meaning",
  alternate_names: "Also called", alt_names: "Also called", dates: "Dates",
  dates_by_tradition: "Dates by tradition", hemisphere: "Hemisphere", foods: "Foods",
  activities: "Activities", rite_outline: "Rite outline", duration: "Duration",
  astronomical_anchor: "Astronomical anchor", anchor: "Anchor",
  keywords: "Keywords", upright: "Upright", reversed: "Reversed or shadow", shadow: "Shadow",
  element: "Element", astrology: "Astrology", symbolism: "Symbolism", yes_no: "Yes or no",
  timing: "Timing", changing_lines: "Changing lines", judge: "Judge", witness: "Witness",
  hebrew_letter: "Hebrew letter",
  folk_meaning: "Meaning: folk", psychological_meaning: "Meaning: psychological",
  spiritual_meaning: "Meaning: spiritual", meaning_folk: "Meaning: folk",
  meaning_psychological: "Meaning: psychological", meaning_spiritual: "Meaning: spiritual",
  variants: "Variants by context", dreamer_feeling: "The dreamer's feeling", feeling: "Feeling",
  recurrence: "Recurrence", omen_valence: "Omen valence", valence: "Omen valence",
  source: "Source", modern_symbol: "Modern symbol",
  coordinates: "Coordinates", location: "Location", accessibility: "Accessibility",
  orientation: "Orientation", materials: "Materials", geometry: "Geometry",
  intent_family: "Intent family", intention: "Intention", ingredients: "Ingredients",
  quantities: "Quantities", steps: "Steps", words: "Words", tools: "Tools",
  disposal: "Disposal", safety: "Safety and ethics", ethics: "Ethics", difficulty: "Difficulty",
  repeat: "Repeat", proportions: "Proportions", parts: "Parts", method: "Method", use: "Use",
  rank: "Rank", sigil: "Sigil", seal: "Seal", sigil_description: "Seal description",
  office: "Office and powers", powers: "Powers", appearance: "Appearance", legions: "Legions",
  planet: "Planet", metal: "Metal", direction: "Direction", paired_angel: "Paired angel",
  angel: "Paired angel", source_grimoire: "Source grimoire", grimoire: "Source grimoire",
  ruler: "Ruler", calculation: "Calculation", calculation_rule: "Calculation rule",
  avoid: "Avoid", elections: "Elections", combined_elections: "Combined elections"
};
function sectionLabel(k) { return SECTION_LABELS[k] || titleCase(k); }
/* The Edition 1.3 export authors entry prose in markdown (bold, italic,
   code spans, links, dash lists). Rendering it as raw text showed the
   markup characters to the reader (QA 2026-12-11). mdInline/mdBlock
   render a conservative subset into DOM nodes; every character of the
   source still passes through createTextNode, so nothing in the data
   can inject markup, and only http(s) links become anchors. */
function mdInline(parent, text) {
  var re = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  var last = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > last) parent.appendChild(document.createTextNode(text.slice(last, m.index)));
    var tok = m[0];
    if (tok.charAt(1) === "*") parent.appendChild(el("strong", null, tok.slice(2, -2)));
    else if (tok.charAt(0) === "*") parent.appendChild(el("em", null, tok.slice(1, -1)));
    else if (tok.charAt(0) === "`") parent.appendChild(el("code", null, tok.slice(1, -1)));
    else {
      var lm = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(tok);
      var a = el("a", null, lm[1]); a.href = lm[2]; a.target = "_blank"; a.rel = "noopener";
      parent.appendChild(a);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}
function mdBlock(container, text) {
  String(text).split(/\n{2,}/).forEach(function (block) {
    var lines = block.split(/\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    if (!lines.length) return;
    if (lines.every(function (l) { return /^[-*]\s+/.test(l); })) {
      var ul = el("ul");
      lines.forEach(function (l) { var li = el("li"); mdInline(li, l.replace(/^[-*]\s+/, "")); ul.appendChild(li); });
      container.appendChild(ul);
      return;
    }
    lines.forEach(function (l) {
      var h = /^(#{1,3})\s+(.*)$/.exec(l);
      if (h) { var hd = el(h[1].length === 1 ? "h3" : "h4"); mdInline(hd, h[2]); container.appendChild(hd); return; }
      var p = el("p"); mdInline(p, l); container.appendChild(p);
    });
  });
}
function normProseText(s) { return String(s == null ? "" : s).replace(/\s+/g, " ").trim().toLowerCase(); }
/* Connection context strings and target summaries carry the same
   export markdown; they render through mdInline like section prose.
   A leading dash bullet is dropped (the row is already a list item in
   spirit). Truncated Mentioned-in text is plainified instead, because
   a cut can split a markdown pair and leave raw markers behind. */
function mdContextP(text) {
  var p = el("p", "conn-context");
  mdInline(p, String(text).replace(/^\s*[-*]\s+/, ""));
  return p;
}
function mdPlain(text) {
  return String(text).replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\*([^*\n]+)\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
}
/* Titled export sections that restate a structured block the template
   already renders (QA 2026-12-11: readers saw Correspondences twice,
   claims twice, the summary twice). A section is a duplicate only on
   an exact, checkable match, so richer prose under a similar title is
   never suppressed: the Correspondences one-liner only when structured
   pairs exist, Definition & Identification only when it is the summary
   verbatim, Safety & Contraindications only when it is the safety
   notes verbatim, and a Claims & Evidence section only when the
   structured claims list carries the same material. */
function sectionIsDuplicate(e, k, v) {
  if (typeof v !== "string") return false;
  if (k === "Correspondences") return corrPairs(e).length > 0;
  if (k === "Definition & Identification") return normProseText(v) === normProseText(e.summary) && !!e.summary;
  if (k === "Safety & Contraindications") return !!(e.safety && e.safety.notes) && normProseText(v) === normProseText(e.safety.notes);
  if (/Claims & Evidence$/.test(k)) return asArray(e.claims).length > 0;
  return false;
}
/* Keys whose array values read best as linked chips (materials and the
   things a working is made of). */
var CHIP_KEYS = { ingredients: 1, materials: 1, tools: 1, parts_used: 1, offerings: 1, substitutions: 1, sacred_animals: 1, sacred_plants: 1, sacred_places: 1, epithets: 1, keywords: 1, lookalikes: 1, foods: 1 };
function sectionHasContent(v) {
  if (v == null || v === "") return false;
  if (Array.isArray(v)) return v.some(sectionHasContent);
  if (typeof v === "object") return Object.keys(v).some(function (k) { return sectionHasContent(v[k]); });
  return String(v).trim() !== "";
}
function renderSectionValue(container, key, value, nameToId) {
  if (typeof value === "string" || typeof value === "number") {
    mdBlock(container, String(value));
    return;
  }
  if (Array.isArray(value)) {
    if (CHIP_KEYS[key]) {
      var row = el("p", "chip-row");
      value.forEach(function (item) {
        if (item == null || typeof item === "object") return;
        row.appendChild(corrLink({ key: key, value: String(item) }, nameToId));
        row.appendChild(document.createTextNode(" "));
      });
      if (row.children.length) { container.appendChild(row); return; }
    }
    var ul = el("ul");
    value.forEach(function (item) {
      if (item == null) return;
      if (typeof item === "object") {
        Object.keys(item).forEach(function (ik) {
          if (sectionHasContent(item[ik])) ul.appendChild(el("li", null, sectionLabel(ik) + ": " + (Array.isArray(item[ik]) ? item[ik].join(", ") : String(item[ik]))));
        });
      } else if (String(item).trim()) ul.appendChild(el("li", null, String(item)));
    });
    if (ul.children.length) container.appendChild(ul);
    return;
  }
  if (typeof value === "object") {
    /* Nested object: labelled sub-list, e.g. folklore split by culture. */
    var dl = el("dl", "sub-list");
    Object.keys(value).forEach(function (ik) {
      var iv = value[ik];
      if (!sectionHasContent(iv)) return;
      dl.appendChild(el("dt", null, sectionLabel(ik)));
      var dd = el("dd");
      if (Array.isArray(iv)) dd.textContent = iv.join(", ");
      else if (typeof iv === "object") dd.textContent = Object.keys(iv).map(function (jk) { return sectionLabel(jk) + ": " + iv[jk]; }).join("; ");
      else dd.textContent = String(iv);
      dl.appendChild(dd);
    });
    if (dl.children.length) container.appendChild(dl);
  }
}
/* Render step 8: family-ordered section fields. Returns the number of
   sections rendered. lore/history/procedure are handled by steps 9-10. */
function renderFamilySections(container, e, nameToId) {
  var sections = e.sections || {};
  var skip = { lore: 1, history: 1, procedure: 1 };
  var order = FAMILY_ORDERS[e.volume_number] || [];
  var keys = [];
  order.forEach(function (k) { if (!skip[k] && !sectionIsDuplicate(e, k, sections[k]) && sectionHasContent(sections[k])) keys.push(k); });
  Object.keys(sections).forEach(function (k) {
    if (skip[k] || keys.indexOf(k) >= 0) return;
    if (!sectionIsDuplicate(e, k, sections[k]) && sectionHasContent(sections[k])) keys.push(k);
  });
  keys.forEach(function (k) {
    var sec = el("section", "entry-section");
    sec.appendChild(el("h2", null, sectionLabel(k)));
    renderSectionValue(sec, k, sections[k], nameToId);
    if (sec.children.length > 1) container.appendChild(sec);
  });
  return keys.length;
}
/* E3 glance order: named types first in this order, the rest
   alphabetically. Keys are matched loosely (moon_phase counts as Moon). */
var GLANCE_ORDER = { intention: 0, element: 1, planet: 2, deity: 3, being: 3, deity_being: 3, god: 3, moon: 4, moon_phase: 4, day: 5, weekday: 5, color: 6, colour: 6 };
function orderedCorrKeys(byKey) {
  return Object.keys(byKey).sort(function (a, b) {
    var ra = GLANCE_ORDER[a], rb = GLANCE_ORDER[b];
    if (ra != null && rb != null) return ra - rb;
    if (ra != null) return -1;
    if (rb != null) return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}
function monogramInitials(name) {
  var words = String(name || "").split(/\s+/).filter(function (w) {
    return /^[A-Za-z\u00C0-\u024F]/.test(w) && w.charAt(0) !== "(";
  });
  var out = "";
  for (var i = 0; i < words.length && out.length < 2; i++) out += words[i].charAt(0).toUpperCase();
  return out || "?";
}

/* ---------- views: entry ---------- */
function viewEntry(id, params, opts) {
  opts = opts || {};
  var root = el("div");
  var path = "/api/entries/" + escId(id);
  var restoreY = opts.restoreY != null ? opts.restoreY : null;
  /* Instant paint: a snapshot of this entry renders at once, with no
     skeleton. The fresh payload swaps in only while the reader has
     not yet scrolled or touched a field; after that, the swap is
     skipped and the next open uses the fresh data (already stored
     as the new snapshot by the fetch itself). */
  var snap = snapRead(path);
  var rendered = false;
  var touched = false;
  var onScroll = function () { if (window.scrollY > 8) touched = true; };
  window.addEventListener("scroll", onScroll, { passive: true });
  root.addEventListener("focusin", function () { touched = true; });
  function afterFirstRender() {
    /* Continue resume (N5): arriving with ?resume=1 restores the
       stored scroll fraction once, after the entry has rendered. The
       fraction itself lives in reading state; the entry payload does
       not carry it, so it is looked up in the Continue list. */
    if (params.get("resume") === "1" && opts.restoreY == null) {
      apiSoft("/api/me/continue").then(function (data) {
        var items = asArray(data, ["recently_read", "entries", "items", "results"]);
        var hit = items.filter(function (x) { var xe = x.entry || x; return xe && xe.id === id; })[0];
        var f = hit && typeof hit.scroll_fraction === "number" ? hit.scroll_fraction : null;
        if (f == null || f <= 0) return;
        window.requestAnimationFrame(function () {
          var max = document.documentElement.scrollHeight - window.innerHeight;
          if (max > 0) window.scrollTo(0, Math.round(f * max));
        });
      });
    }
  }
  if (snap) {
    renderEntry(root, normEntry(snap), params, restoreY);
    rendered = true;
  } else {
    root.appendChild(skeletonEntry());
  }
  setView(root, "Entry");
  if (rendered) afterFirstRender();
  api(path).then(function (raw) {
    window.removeEventListener("scroll", onScroll);
    if (!rendered) {
      renderEntry(root, normEntry(raw), params, restoreY);
      rendered = true;
      afterFirstRender();
      return;
    }
    if (touched) return;
    /* The fetch already stored its (personal-layer-stripped) shape
       as the new snapshot; identical means nothing to swap, and a
       degraded response never overwrote the snapshot at all. The
       comparison is catalog-only by construction, so it must not
       suppress the swap when the fresh payload carries personal
       layer the snapshot render lacked (QA 2026-12-11: a note saved
       on an entry never appeared on that entry again in a warmed
       profile, because stripped snapshots compared equal forever).
       Any personal content in the fresh payload forces the swap. */
    var freshSnap = snapRead(path);
    var freshEntry = normEntry(raw);
    var myArrived = !!(freshEntry.my && Object.keys(freshEntry.my).some(function (k) {
      var v = freshEntry.my[k];
      return Array.isArray(v) ? v.length > 0 : !!v;
    }));
    if (freshSnap && JSON.stringify(freshSnap) === JSON.stringify(snap) && !myArrived) return;
    renderEntry(root, freshEntry, params, restoreY);
  }).catch(function (err) {
    window.removeEventListener("scroll", onScroll);
    if (rendered) return;
    root.innerHTML = ""; root.appendChild(errorBox("This entry could not be loaded", err, "#/entry/" + escId(id)));
  });
  /* Mark as read for the Continue reading rail. Best effort only.
     E10: the read-state POST fires once per fresh entry open, never
     on a scroll restore. */
  if (opts.restoreY == null) {
    /* Through api() so an offline open queues the mark silently
       instead of losing it; the queue dedupes per entry. */
    api("/api/me/read", { method: "POST", body: { entry_id: id }, silentQueue: true }).catch(function () {});
  }
  /* Scroll fraction for Continue resume (N5). Nothing ever wrote it
     (QA 2026-12-11: /api/me/continue returned scroll_fraction null
     for every entry, so "Left off at N%" and resume were dead in
     real use despite the API and reader existing). Report the
     reader's position debounced while they scroll, and once more
     when the tab hides; the endpoint keeps the fraction on the
     read row the open already created. The listener removes itself
     once the route has moved on. */
  var lastFrac = -1, fracTimer = null;
  function reportFraction() {
    var max = document.documentElement.scrollHeight - window.innerHeight;
    if (max <= 0) return;
    var f = Math.min(1, Math.max(0, window.scrollY / max));
    if (Math.abs(f - lastFrac) < 0.02) return;
    lastFrac = f;
    api("/api/me/read", { method: "POST", body: { entry_id: id, scroll_fraction: Math.round(f * 1000) / 1000 }, silentQueue: true }).catch(function () {});
  }
  function onScrollFrac() {
    if (location.hash.indexOf("/entry/" + id) === -1) {
      window.removeEventListener("scroll", onScrollFrac);
      document.removeEventListener("visibilitychange", onVisFrac);
      return;
    }
    window.clearTimeout(fracTimer);
    fracTimer = window.setTimeout(reportFraction, 600);
  }
  function onVisFrac() { if (document.visibilityState === "hidden") reportFraction(); }
  window.addEventListener("scroll", onScrollFrac, { passive: true });
  document.addEventListener("visibilitychange", onVisFrac);
}

function renderEntry(root, e, params, restoreY) {
  root.innerHTML = "";
  params = params || new URLSearchParams();
  var nameToId = edgeNameMap(e);
  /* Content signals, computed once up here because the title block
     already depends on them (see the sparse rule below). */
  var pairs = corrPairs(e);
  var sources = asArray(e.sources);
  var claims = asArray(e.claims);
  var totalEdges = e.edges_out.length + e.edges_in.length;
  /* Sparse rule (finish pass, 2026-12-11): an entry the registry
     marks built whose record carries no text, no correspondences,
     no intentions, no connections, no claims or sources, and no
     image is, from the reader's seat, a catalog entry: a name in
     the book whose full text has not landed yet. It takes the
     catalog treatment (pill + honest panel) so the page reads as
     intentionally sparse rather than broken under a "Full entry"
     claim. The moment any content lands, the same page renders as
     a full entry with no code change. */
  var hasSectionContent = Object.keys(e.sections || {}).some(function (k) { return sectionHasContent(e.sections[k]); });
  var isSparse = e.status === "built" && !e.summary && !e.description && !e.uses && !hasSectionContent
    && !pairs.length && !(e.intentions && e.intentions.length) && totalEdges === 0
    && !claims.length && !sources.length && !asArray(e.images).length && !safetyInfo(e);
  /* T-2 (tap-focus scroll): navigation rows on this page take
     pointerdown preventDefault so the first tap acts instead of
     scrolling the row into focus; the click still fires and keyboard
     focus is unaffected. In-place controls (glance chips, toggles,
     sheet controls) are deliberately not marked. */
  root.addEventListener("pointerdown", function (ev) {
    var t = ev.target.closest ? ev.target.closest("[data-nav-row]") : null;
    if (t) ev.preventDefault();
  });

  /* Step 1: Breadcrumb, plus a context chip when arrival was not the
     canonical volume path (e.g. #/entry/<id>?via=intention:Protection). */
  var bc = el("nav", "breadcrumb"); bc.setAttribute("aria-label", "Breadcrumb");
  var home = el("a", null, "Home"); home.href = "#/"; home.setAttribute("data-nav-row", ""); bc.appendChild(home);
  bc.appendChild(document.createTextNode(" \u203A "));
  if (e.volume_number != null) {
    var va = isOtherSources(e)
      ? el("a", null, "Other Sources")
      : el("a", null, "Volume " + e.volume_number + (e.volume_title ? ": " + e.volume_title : ""));
    va.href = "#/volume/" + e.volume_number; va.setAttribute("data-nav-row", ""); bc.appendChild(va);
    bc.appendChild(document.createTextNode(" \u203A "));
  }
  if (e.category) { bc.appendChild(document.createTextNode(e.category + " \u203A ")); }
  bc.appendChild(document.createTextNode(e.name));
  var via = params.get("via") || "";
  var viaMatch = via.match(/^(intention|material|collection):(.+)$/);
  if (viaMatch) {
    var viaLabel = viaMatch[1] === "intention" ? "Intention" : viaMatch[1] === "material" ? "Material" : "Collection";
    bc.appendChild(document.createTextNode(" "));
    bc.appendChild(el("span", "tag context-chip", "Also via " + viaLabel + ": " + viaMatch[2]));
  }
  root.appendChild(bc);

  /* Session trail: record this visit, then show the path so far. */
  trailPush(e.id, e.name);
  var pathStrip = trailStrip();
  if (pathStrip) root.appendChild(pathStrip);

  /* Step 2: Title block. H1; aliases; Latin; pronunciation; pills.
     The payload carries no entry "type" field, so the pill row is
     volume, build status, and tradition when present. */
  var head = el("header", "entry-head");
  head.appendChild(el("h1", null, e.name));
  if (e.aliases.length) head.appendChild(el("p", "aliases", "Also called: " + e.aliases.join(", ")));
  if (e.latin_name) head.appendChild(el("p", "aliases")).appendChild(el("span", "latin", e.latin_name));
  if (e.pronunciation) head.appendChild(el("p", "pronunciation", "Say: " + e.pronunciation));
  var pills = el("div", "pill-row");
  if (e.volume_number != null && !isOtherSources(e)) {
    var volPill = el("span", "pill", "Volume " + e.volume_number);
    pills.appendChild(volPill);
    if (e.volume_title) volPill.textContent = "Volume " + e.volume_number + " \u00B7 " + e.volume_title;
    else getVolumes().then(function (vols) {
      var v = vols.filter(function (x) { return String(x.number) === String(e.volume_number); })[0];
      if (v && v.title) volPill.textContent = "Volume " + e.volume_number + " \u00B7 " + v.title;
    });
  }
  if (e.status === "built" && !isSparse) pills.appendChild(el("span", "pill pill-built", "Full entry"));
  else if (e.status === "catalog" || isSparse) pills.appendChild(el("span", "pill pill-catalog", "Catalog entry"));
  if (isOtherSources(e)) pills.appendChild(el("span", "pill pill-other", "Other sources"));
  if (e.tradition) pills.appendChild(el("span", "pill", "Tradition: " + e.tradition));
  if (pills.children.length) head.appendChild(pills);
  root.appendChild(head);

  /* Step 3: Lead image, or a monogram plate in the same 4:3 box when
     the entry has no image, so the layout never jumps. One tap on any
     image opens the full-width viewer (E6). */
  var images = asArray(e.images);
  var viewerImages = [];
  images.forEach(function (im) {
    var key = im.url || im.r2_key || im.key || im.src || "";
    var src = key ? (String(key).indexOf("http") === 0 || String(key).charAt(0) === "/" ? key : "/api/img/" + key) : "";
    if (src) viewerImages.push({ src: src, alt: im.alt || "", caption: im.caption || "" });
  });
  function tappableImage(fig, idx) {
    fig.classList.add("img-open");
    fig.setAttribute("role", "button");
    fig.setAttribute("tabindex", "0");
    fig.setAttribute("aria-label", "Open image viewer");
    fig.addEventListener("click", function () { openImageViewer(viewerImages, idx, fig); });
    fig.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openImageViewer(viewerImages, idx, fig); }
    });
  }
  if (viewerImages.length) {
    var fig0 = el("figure", "lead-image");
    var img0 = el("img"); img0.src = viewerImages[0].src; img0.alt = viewerImages[0].alt; img0.loading = "lazy";
    fig0.appendChild(img0);
    if (viewerImages[0].caption) fig0.appendChild(el("figcaption", null, viewerImages[0].caption));
    tappableImage(fig0, 0);
    root.appendChild(fig0);
  } else {
    var plate = el("div", "monogram-plate");
    plate.setAttribute("aria-hidden", "true");
    plate.appendChild(el("span", "monogram-initials", monogramInitials(e.name)));
    root.appendChild(plate);
  }

  /* Step 4: Safety strip, directly under the title block and image,
     before the summary. Never tabbed or accordion-folded. The Safety
     and Evidence badges are two separate badges, never merged. */
  var safety = safetyInfo(e);
  if (safety) {
    var strip = el("section", "safety-strip " + (safety.danger ? "safety-danger" : "safety-caution"));
    strip.setAttribute("aria-label", "Safety");
    strip.appendChild(el("h2", null, safety.danger ? "Safety warning" : "Safety notes"));
    var badgeRow = el("div", "badge-row");
    if (e.safety_level && e.safety_level !== "none") badgeRow.appendChild(el("span", "badge badge-safety", "Safety: " + e.safety_level));
    else if (safety.parts.length) badgeRow.appendChild(el("span", "badge badge-safety", "Safety: " + safety.level));
    if (e.evidence_grade) badgeRow.appendChild(el("span", "badge badge-evidence", "Evidence: " + e.evidence_grade));
    if (badgeRow.children.length) strip.appendChild(badgeRow);
    if (safety.parts.length) {
      var sul = el("ul", "safety-list");
      safety.parts.forEach(function (p) {
        var li = el("li");
        li.appendChild(el("strong", null, p.label + ": "));
        if (p.key === "lookalikes") {
          var names = Array.isArray(p.value) ? p.value : String(p.value).split(/;\s*/);
          names.forEach(function (nm, i) {
            if (i) li.appendChild(document.createTextNode(", "));
            var la = el("a", null, String(nm));
            var directId = nameToId[String(nm).toLowerCase()];
            la.href = directId ? "#/entry/" + escId(directId) : "#/search?q=" + encodeURIComponent(String(nm));
            li.appendChild(la);
          });
        } else if (Array.isArray(p.value)) {
          li.appendChild(document.createTextNode(p.value.join(", ")));
        } else {
          li.appendChild(document.createTextNode(String(p.value)));
        }
        sul.appendChild(li);
      });
      strip.appendChild(sul);
    } else if (!safety.closed) {
      strip.appendChild(el("p", null, "This entry carries a " + safety.level + " safety level. Read the full entry before use."));
    }
    if (safety.closed) strip.appendChild(el("p", "closed-note", "This entry documents a closed practice. It is included for study and context."));
    root.appendChild(strip);
  }

  /* M3: arriving from Materials (&from=materials in the hash) pins a
     Use it for panel directly under the safety strip, above the
     summary. It is built from this entry's use edges, split by the
     other entry's volume: XVI entries are workings, XVII entries are
     formulas. Arriving any other way there is no pin; the same edges
     appear in their normal place in Connections. A material with no
     such edges shows its normal entry (M4), so the panel renders
     only when a group is non-empty. */
  if (params.get("from") === "materials") {
    var useWorkings = [], useFormulas = [];
    (e.edges_out || []).forEach(function (x) {
      if (x.type !== "used_in" && x.type !== "ingredient_of") return;
      if (x.volume_number === 16) useWorkings.push(x);
      else if (x.volume_number === 17) useFormulas.push(x);
    });
    /* The enriched corpus expresses "used in" from the working's
       side: the material carries INCOMING edges typed INGREDIENT_LINK
       or CROSS_VOLUME_SYNTHESIS from Volume XVI/XVII entries (QA
       2026-12-11: Rosemary has five such, and no outgoing used_in at
       all, so the pin could never fire). Read those too, grouped by
       the source's volume exactly as the outgoing form groups by the
       target's. */
    (e.edges_in || []).forEach(function (x) {
      var t = String(x.type || "").toLowerCase();
      if (t !== "used_in" && t !== "ingredient_of" && t !== "ingredient_link" && t !== "cross_volume_synthesis") return;
      if (x.volume_number === 16) useWorkings.push(x);
      else if (x.volume_number === 17) useFormulas.push(x);
    });
    if (useWorkings.length || useFormulas.length) {
      var pin = el("section", "useitfor");
      pin.setAttribute("aria-label", "Use it for");
      pin.appendChild(el("h2", null, "Use it for"));
      function useGroup(label, targets) {
        if (!targets.length) return;
        pin.appendChild(el("h3", null, label));
        pin.appendChild(g1List(targets, function (x) {
          var a = el("a", "useitfor-row");
          a.href = "#/entry/" + escId(x.id);
          a.setAttribute("data-nav-row", "");
          a.appendChild(el("span", "row-name", x.name));
          if (x.status === "built") a.appendChild(el("span", "pill pill-built pill-small", "Full entry"));
          else if (x.status === "catalog") a.appendChild(el("span", "pill pill-catalog pill-small", "Catalog entry"));
          return a;
        }, "Show all " + targets.length));
      }
      useGroup("Used in workings", useWorkings);
      useGroup("Used in formulas", useFormulas);
      root.appendChild(pin);
    }
  }

  /* Context line for entries with no summary yet: where this page
     sits. Sparse entries skip it: the line repeats the volume pill
     verbatim, and the status panel below does the orienting. */
  if (!e.summary && !isSparse && e.volume_number != null) {
    var ctxLine = el("p", "entry-context");
    function ctxText(volTitle) {
      return "Volume " + e.volume_number + (volTitle ? " \u00B7 " + volTitle : "") + (e.category ? " \u00B7 " + e.category : "");
    }
    ctxLine.textContent = ctxText(e.volume_title);
    root.appendChild(ctxLine);
    if (!e.volume_title) {
      getVolumes().then(function (vols) {
        var v = vols.filter(function (x) { return String(x.number) === String(e.volume_number); })[0];
        if (v && v.title) ctxLine.textContent = ctxText(v.title);
      });
    }
  }

  /* Build state, in plain words. For catalog entries this honest panel
     replaces the summary, description, and uses (steps 5, 9, 10).
     Sparse built entries (see the rule at the top of renderEntry)
     take the same panel: it is the true statement about their page. */
  if (e.status === "catalog" || isSparse) {
    var statusCard = el("section", "status-card");
    statusCard.setAttribute("aria-label", "Catalog entry");
    statusCard.appendChild(el("p", null, "Catalog entry: full text in preparation."));
    root.appendChild(statusCard);
  } else if (e.status === "duplicate") {
    var dupCard = el("section", "status-card");
    dupCard.setAttribute("aria-label", "Merged entry");
    dupCard.appendChild(el("h2", null, "Merged entry"));
    var canon = (e.canonical_entry && typeof e.canonical_entry === "object") ? e.canonical_entry
      : (e.canonical && typeof e.canonical === "object") ? e.canonical : null;
    var canonName = (canon && (canon.name || canon.title)) || e.canonical_name || e.duplicate_of_name || null;
    var canonId = (canon && canon.id) || e.canonical_id || e.duplicate_of || null;
    var dupP = el("p");
    if (canonName && canonId) {
      dupP.appendChild(document.createTextNode("This entry was merged into "));
      var canonLink = el("a", null, canonName); canonLink.href = "#/entry/" + escId(canonId);
      dupP.appendChild(canonLink); dupP.appendChild(document.createTextNode("."));
    } else if (canonName) {
      dupP.textContent = "This entry was merged into " + canonName + ".";
    } else if (canonId) {
      dupP.appendChild(document.createTextNode("This entry was merged into "));
      var canonLink2 = el("a", null, "its canonical entry"); canonLink2.href = "#/entry/" + escId(canonId);
      dupP.appendChild(canonLink2); dupP.appendChild(document.createTextNode("."));
    } else {
      dupP.textContent = "This entry was merged into its canonical entry elsewhere in the book.";
    }
    dupCard.appendChild(dupP);
    root.appendChild(dupCard);
  }

  /* Step 5: Summary lead, 19px. Catalog entries keep the shipped
     behavior: the honest panel above, plus the summary when the data
     carries one (never invented). (pairs, sources, claims, and
     totalEdges are computed at the top of renderEntry.) */
  if (e.summary) {
    var lead = el("p", "lead-summary");
    mdInline(lead, e.summary);
    lead.id = "entry-summary";
    root.appendChild(lead);
  }

  /* Steps 6 onward sit in a layout wrapper: at 860px and up the glance
     panel becomes a sticky right rail while the main column flows on.
     DOM order is unchanged (glance first) for screen readers. */
  var layout = el("div", "entry-layout");
  root.appendChild(layout);

  /* Step 6: At a glance. Enhanced-finish framed panel, definition
     list (label above value on phone), values as link chips. Group
     order per E3: Intention, Element, Planet, Deity/Being, Moon, Day,
     Color, then the rest alphabetically. A type with 4 or more values
     collapses past 3 behind an inline "+N" chip that expands in place. */
  if (pairs.length) {
    var glance = el("section", "glance framed"); glance.setAttribute("aria-label", "At a glance");
    glance.appendChild(el("h2", null, "At a glance"));
    var dl = el("dl");
    var byKey = {};
    pairs.forEach(function (p) { (byKey[p.key] = byKey[p.key] || []).push(p); });
    orderedCorrKeys(byKey).forEach(function (k) {
      dl.appendChild(el("dt", null, titleCase(k)));
      var dd = el("dd");
      var vals = byKey[k];
      var extraNodes = [];
      vals.forEach(function (p, vi) {
        var nodes = corrValueNodes(p, nameToId, true);
        if (vi >= 3) { nodes.forEach(function (n) { n.style.display = "none"; }); extraNodes = extraNodes.concat(nodes); }
        nodes.forEach(function (n) { dd.appendChild(n); dd.appendChild(document.createTextNode(" ")); });
      });
      if (vals.length >= 4) {
        var moreChip = el("button", "tag corr-chip more-chip", "+" + (vals.length - 3) + " more");
        moreChip.type = "button";
        moreChip.setAttribute("aria-expanded", "false");
        moreChip.addEventListener("click", function () {
          extraNodes.forEach(function (n) { n.style.display = ""; });
          moreChip.remove();
        });
        dd.appendChild(moreChip);
      }
      dl.appendChild(dd);
    });
    glance.appendChild(dl);
    layout.appendChild(glance);
  }
  var main = el("div", "entry-main");
  layout.appendChild(main);

  /* Step 7: In-page contents chips (E2). They are buttons, not
     fragment links: the hash router owns location.hash, so a "#section"
     href would be read as a route. The row starts hidden and is only
     revealed after render if the entry measures taller than three
     viewports (see the end of renderEntry); it then sticks under the
     top bar with scrollspy highlighting. */
  var sectionsObj = e.sections || {};
  var familyKeyCount = 0;
  Object.keys(sectionsObj).forEach(function (k) {
    if (k !== "lore" && k !== "history" && k !== "procedure" && !sectionIsDuplicate(e, k, sectionsObj[k]) && sectionHasContent(sectionsObj[k])) familyKeyCount++;
  });
  var hasDetails = familyKeyCount > 0 || !!e.description || sectionHasContent(sectionsObj.lore) || sectionHasContent(sectionsObj.history) || !!e.uses || sectionHasContent(sectionsObj.procedure);
  var chipNav = null;
  var chipTargets = [];
  {
    var nav = el("nav", "contents-chips");
    nav.setAttribute("aria-label", "On this page");
    nav.hidden = true;
    function contentsChip(label, targetId) {
      var b = el("button", "tag chip-btn", label); b.type = "button";
      b.setAttribute("data-target", targetId);
      b.addEventListener("click", function () {
        var t = document.getElementById(targetId);
        if (!t) return;
        var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        t.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
      });
      nav.appendChild(b);
      chipTargets.push({ btn: b, id: targetId });
    }
    if (e.summary) contentsChip("Summary", "entry-summary");
    if (hasDetails) contentsChip("Details", "entry-details");
    if (pairs.length) contentsChip("Correspondences", "entry-correspondences");
    if (totalEdges) contentsChip("Connections", "entry-connections");
    if (sources.length || claims.length) contentsChip("Sources", "entry-sources");
    if (chipTargets.length >= 2) { chipNav = nav; main.appendChild(chipNav); }
  }

  /* Steps 8 to 10: family fields, then Description / Lore & history,
     then Uses & workings (materials arrive as chips inside step 8). */
  if (hasDetails) {
    var detailsWrap = el("div");
    detailsWrap.id = "entry-details";
    renderFamilySections(detailsWrap, e, nameToId);
    var prose = el("div", "prose");
    function proseSection(title, body) {
      if (!sectionHasContent(body)) return;
      prose.appendChild(el("h2", null, title));
      mdBlock(prose, String(body));
    }
    proseSection("Description", e.description);
    proseSection("Lore and history", sectionsObj.lore);
    proseSection("History", sectionsObj.history);
    /* The export also stores the uses text as the head of a titled
       Uses section (often truncated to 400 chars in the uses field);
       rendering both repeats it. The titled section wins when it
       carries the uses text as its opening. */
    var usesDup = false;
    if (e.uses && normProseText(e.uses).length >= 40) {
      var usesNorm = normProseText(e.uses);
      usesDup = Object.keys(sectionsObj).some(function (k) {
        return typeof sectionsObj[k] === "string" && normProseText(sectionsObj[k]).indexOf(usesNorm) === 0;
      });
    }
    if (!usesDup) proseSection("Uses and workings", e.uses);
    if (sectionHasContent(sectionsObj.procedure)) proseSection("How it is done", sectionsObj.procedure);
    if (prose.children.length) detailsWrap.appendChild(prose);
    if (detailsWrap.children.length) main.appendChild(detailsWrap);
  }

  /* Step 14 (placement): further images sit with the details, never in
     a gallery at the foot of the page. They open the same viewer. */
  if (viewerImages.length > 1) {
    var thumbs = el("div", "thumbs");
    viewerImages.slice(1).forEach(function (im, i) {
      var fig = el("figure", "thumb");
      var img = el("img"); img.src = im.src; img.alt = im.alt; img.loading = "lazy";
      fig.appendChild(img);
      if (im.caption) fig.appendChild(el("figcaption", null, im.caption));
      tappableImage(fig, i + 1);
      thumbs.appendChild(fig);
    });
    if (thumbs.children.length) main.appendChild(thumbs);
  }

  /* Step 11: Full correspondences table. Stacks into labelled rows at
     phone widths (see styles.css), never a horizontal scroll. */
  if (pairs.length) {
    main.appendChild(el("hr", "divider"));
    var sec = el("section"); sec.id = "entry-correspondences";
    sec.appendChild(el("h2", null, "Correspondences"));
    var table = el("table", "corr");
    var cap = el("caption", null, "Correspondences for " + e.name); table.appendChild(cap);
    var tbody = el("tbody");
    var byKey2 = {};
    pairs.forEach(function (p) { (byKey2[p.key] = byKey2[p.key] || []).push(p); });
    orderedCorrKeys(byKey2).forEach(function (k) {
      var tr = el("tr"); tr.appendChild(el("th", null, titleCase(k)));
      var td = el("td");
      byKey2[k].forEach(function (p, i) {
        if (i) td.appendChild(document.createTextNode(", "));
        corrValueNodes(p, nameToId, false).forEach(function (n) { if (n.tagName === "A") n.className = ""; td.appendChild(n); });
      });
      tr.appendChild(td); tbody.appendChild(tr);
    });
    table.appendChild(tbody); sec.appendChild(table); main.appendChild(sec);
  }

  /* Step 12: Connections, grouped in the spec's fixed order (Ruled by,
     Corresponds to, Used in, Ingredient of, Pairs with, Governed by,
     backlinks last), each with its context. Duplicate-status entries
     are never rendered in reader UI. A qualifier marks a contested
     correspondence: it is shown with the varies-by-tradition marker,
     never silently merged. */
  if (pairs.length || totalEdges) main.appendChild(el("hr", "divider"));
  var connSec = el("section", "connections");
  connSec.id = "entry-connections";
  connSec.appendChild(el("h2", null, "Connections"));
  if (totalEdges > 0) {
    var atlasLink = el("a", "btn btn-small", "View as map");
    atlasLink.href = "#/atlas/" + escId(e.id);
    atlasLink.setAttribute("data-nav-row", "");
    connSec.appendChild(atlasLink);
  }
  var connGroups = {};
  function connGroupFor(type, dir) {
    var k = type + "|" + dir;
    if (!connGroups[k]) connGroups[k] = { type: type, dir: dir, items: [] };
    return connGroups[k];
  }
  e.edges_out.forEach(function (x) { if (x.status !== "duplicate") connGroupFor(x.type, "out").items.push(x); });
  e.edges_in.forEach(function (x) { if (x.status !== "duplicate") connGroupFor(x.type, "in").items.push(x); });
  var connList = Object.keys(connGroups).map(function (k) { return connGroups[k]; })
    .filter(function (g) { return g.items.length; });
  function connRank(g) { return connGroupRank(g.type, g.dir); }
  if (!connList.length) {
    /* Addendum 2 A7 wins over the general G6 empty-state pattern for
       this case: an entry with zero connections shows this one line
       and no action button, and the View as map button above is
       absent too (it only renders when totalEdges > 0). */
    connSec.appendChild(el("p", "empty-note", "No connections recorded yet."));
  }
  connList.sort(function (a, b) {
    var d = connRank(a) - connRank(b);
    if (d) return d;
    if (a.type !== b.type) return a.type < b.type ? -1 : 1;
    if (a.dir === b.dir) return 0;
    return a.dir === "out" ? -1 : 1;
  });
  connList.forEach(function (grp) {
    var g = el("div", "conn-group");
    var heading = edgeVerb(grp.type, grp.dir) + (grp.dir === "in" ? " (links here)" : "");
    g.appendChild(el("h3", null, heading));
    var ul = el("ul");
    /* G1 collapse law: 6 or fewer rows always expanded, no toggle;
       7 or more show the first 6 with "Show all N" (N = group total).
       G5: the expanded state is remembered per entry and group for
       the session. */
    var memKey = e.id + "|" + grp.type + "|" + grp.dir;
    var expanded = !!connExpandMemory[memKey];
    grp.items.forEach(function (item, idx) {
      var li = el("li", "conn-row");
      if (idx >= 6 && !expanded) li.hidden = true;
      /* G4 one-tap law: the row's name link OPENS the entry; only the
         dedicated Preview button previews. */
      var nameLink = el("a", "entry-link", item.name);
      nameLink.href = "#/entry/" + escId(item.id);
      nameLink.setAttribute("data-nav-row", "");
      li.appendChild(nameLink);
      if (item.status === "catalog") li.appendChild(el("span", "pill pill-catalog pill-small", "Catalog entry"));
      /* Part 4: a connection crossing the corpus boundary says so
         on the row, derived from the two endpoints (boundaryTagFor). */
      var bTag = boundaryTagFor(e, item);
      if (bTag) li.appendChild(el("span", "pill pill-other pill-small", bTag));
      var sb = safetyBadge(item.safety_level);
      if (sb) li.appendChild(el("span", "safety-icon", sb));
      if (item.qualifier) {
        li.appendChild(el("span", "claim-note", item.qualifier));
        li.appendChild(el("span", "varies-marker", "Varies by tradition"));
      }
      var pv = el("button", "btn btn-small conn-preview", "Preview");
      pv.type = "button";
      pv.addEventListener("click", function () {
        openPreview(item.id, pv, { verb: edgeVerb(item.type, item.dir), context: item.context || "", dir: item.dir });
      });
      li.appendChild(pv);
      if (item.summary) li.appendChild(mdContextP(item.summary));
      if (item.context) {
        /* E4: Mentioned-in (incoming) context truncates at 140
           characters in the list; the full text lives in the preview. */
        var ctx = item.context;
        if (grp.dir === "in" && ctx.length > 140) li.appendChild(el("p", "conn-context", mdPlain(ctx.slice(0, 140).replace(/\s+$/, "")) + "\u2026"));
        else li.appendChild(mdContextP(ctx));
      }
      ul.appendChild(li);
    });
    g.appendChild(ul);
    if (grp.items.length > 6) {
      var moreBtn = el("button", "btn btn-small", expanded ? "Show fewer" : "Show all " + grp.items.length);
      moreBtn.type = "button";
      moreBtn.setAttribute("aria-expanded", String(expanded));
      moreBtn.addEventListener("click", function () {
        expanded = !expanded;
        connExpandMemory[memKey] = expanded;
        ul.querySelectorAll("li").forEach(function (li, i) { li.hidden = !expanded && i >= 6; });
        moreBtn.textContent = expanded ? "Show fewer" : "Show all " + grp.items.length;
        moreBtn.setAttribute("aria-expanded", String(expanded));
      });
      g.appendChild(moreBtn);
    }
    connSec.appendChild(g);
  });
  main.appendChild(connSec);

  /* Step 13: Claims & Sources. Sources are a numbered list; each
     claim carries its own evidence-grade chip when the data grades it.
     When no claim carries a grade, the entry-level Evidence badge sits
     in the section header instead. */
  if (sources.length || claims.length) {
    var sec2 = el("section", "sources");
    sec2.id = "entry-sources";
    var srcHead = el("div", "section-head");
    srcHead.appendChild(el("h2", null, "Sources"));
    var anyClaimGrade = claims.some(function (c) { return !!c.evidence_grade; });
    if (e.evidence_grade && !anyClaimGrade) srcHead.appendChild(el("span", "badge badge-evidence", "Evidence: " + e.evidence_grade));
    sec2.appendChild(srcHead);
    if (sources.length) {
      var ol2 = el("ol", "source-list");
      sources.forEach(function (s, si) {
        var li = el("li");
        if (si >= 5) li.hidden = true;
        var text = s.citation || [s.author, s.title].filter(Boolean).join(", ") || s.id || "Source";
        if (s.url) { var a = el("a", null, text); a.href = s.url; a.rel = "noopener"; li.appendChild(a); }
        else li.appendChild(document.createTextNode(text));
        if (s.notes) li.appendChild(el("span", "claim-note", " " + s.notes));
        ol2.appendChild(li);
      });
      sec2.appendChild(ol2);
      /* E5: more than 5 sources collapse behind "Show all N sources". */
      if (sources.length > 5) {
        var srcBtn = el("button", "btn btn-small", "Show all " + sources.length + " sources");
        srcBtn.type = "button";
        srcBtn.setAttribute("aria-expanded", "false");
        var srcExpanded = false;
        srcBtn.addEventListener("click", function () {
          srcExpanded = !srcExpanded;
          ol2.querySelectorAll("li").forEach(function (li, i) { li.hidden = !srcExpanded && i >= 5; });
          srcBtn.textContent = srcExpanded ? "Show fewer" : "Show all " + sources.length + " sources";
          srcBtn.setAttribute("aria-expanded", String(srcExpanded));
        });
        sec2.appendChild(srcBtn);
      }
    }
    if (claims.length) {
      var det = el("details"); det.appendChild(el("summary", null, "Claims checked for this entry (" + claims.length + ")"));
      var ul3 = el("ul");
      claims.forEach(function (c) {
        var li = el("li");
        li.appendChild(document.createTextNode(c.claim_text || c.text || ""));
        if (c.evidence_grade) li.appendChild(el("span", "grade-chip", "Evidence: " + c.evidence_grade));
        if (c.validated) li.appendChild(el("span", "grade-chip grade-ok", "Validated"));
        ul3.appendChild(li);
      });
      det.appendChild(ul3); sec2.appendChild(det);
    }
    main.appendChild(sec2);
  }

  /* Step 15: Prev / Next, as cards at the foot of the sourced content,
     before My Layer. Labels per E7: "Previous in Volume II" with the
     entry's volume as a roman numeral; arrival via a collection reads
     "Previous in this collection". A missing side renders NOTHING (no
     placeholder card). Collection order was labelled before it was
     real (QA 2026-12-11: "Next in this collection" walked to the
     next VOLUME entry); the fetch below rebuilds the pair from the
     collection's own saved order as soon as it lands. */
  var inCollection = viaMatch && viaMatch[1] === "collection";
  var prevLabel = inCollection ? "Previous in this collection" : "Previous in Volume " + toRoman(e.volume_number);
  var nextLabel = inCollection ? "Next in this collection" : "Next in Volume " + toRoman(e.volume_number);
  var pn = el("nav", "prev-next"); pn.setAttribute("aria-label", inCollection ? "Previous and next in this collection" : "Previous and next in this volume");
  if (e.prev) { var pa = el("a"); pa.href = "#/entry/" + escId(e.prev.id || e.prev); pa.setAttribute("data-nav-row", ""); pa.appendChild(el("span", "pn-label", prevLabel)); pa.appendChild(el("span", "pn-name", e.prev.name || "Previous entry")); pn.appendChild(pa); }
  if (e.next) { var na = el("a"); na.href = "#/entry/" + escId(e.next.id || e.next); na.setAttribute("data-nav-row", ""); na.appendChild(el("span", "pn-label", nextLabel)); na.appendChild(el("span", "pn-name", e.next.name || "Next entry")); pn.appendChild(na); }
  if (pn.children.length) main.appendChild(pn);
  if (inCollection) {
    var collId = viaMatch[2];
    apiSoft("/api/me/collections/" + encodeURIComponent(collId)).then(function (data) {
      var c = data && data.collection ? data.collection : data;
      if (!c) return;
      var cItems = asArray(c.items, ["items", "entries"]).slice()
        .sort(function (a, b) { return (a.position || 0) - (b.position || 0); });
      var cIds = cItems.map(function (it) { var en = it.entry || it; return { id: en.id || it.entry_id, name: en.name || "" }; })
        .filter(function (x) { return !!x.id; });
      var cIdx = cIds.map(function (x) { return x.id; }).indexOf(e.id);
      if (cIdx === -1) return;
      pn.innerHTML = "";
      function pnCollLink(item, label) {
        var a = el("a"); a.href = "#/entry/" + escId(item.id) + "?via=collection:" + collId;
        a.setAttribute("data-nav-row", "");
        a.appendChild(el("span", "pn-label", label));
        a.appendChild(el("span", "pn-name", item.name || "Entry"));
        return a;
      }
      if (cIdx > 0) pn.appendChild(pnCollLink(cIds[cIdx - 1], prevLabel));
      if (cIdx < cIds.length - 1) pn.appendChild(pnCollLink(cIds[cIdx + 1], nextLabel));
      if (pn.children.length && !pn.parentElement) main.appendChild(pn);
      if (!pn.children.length && pn.parentElement) pn.remove();
    }).catch(function () { /* the volume pair stays as rendered */ });
  }

  /* Step 16: My Layer. */
  root.appendChild(buildMyLayer(e));
  document.title = e.name + " | The Ultimate Book of Shadows";

  requestAnimationFrame(function () {
    /* E2: reveal the contents chips only when the rendered entry is
       taller than three viewports; scrollspy marks the in-view one. */
    if (chipNav && root.offsetHeight > window.innerHeight * 3) {
      chipNav.hidden = false;
      if ("IntersectionObserver" in window) {
        var spy = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) {
            if (!en.isIntersecting) return;
            chipTargets.forEach(function (ct) {
              var on = ct.id === en.target.id;
              ct.btn.classList.toggle("chip-active", on);
              if (on) ct.btn.setAttribute("aria-current", "true");
              else ct.btn.removeAttribute("aria-current");
            });
          });
        }, { rootMargin: "-15% 0px -70% 0px" });
        chipTargets.forEach(function (ct) { var t = document.getElementById(ct.id); if (t) spy.observe(t); });
      }
    }
    /* E10: a return visit (browser Back, or back from this entry's own
       atlas) restores the saved scroll position; fresh opens stay at
       the top, where setView put them. */
    if (restoreY != null) window.scrollTo(0, restoreY);
  });
}

/* ---------- personal layer: entry panel ---------- */
/* T-16a: note deletes are held for a 5 second undo window before the
   request is sent. Navigating away flushes held deletes immediately
   (route() calls flushPendingNoteDeletes). */
var pendingNoteDeletes = {};
function performNoteDelete(id) {
  return api("/api/me/notes/" + id, { method: "DELETE" });
}
function flushPendingNoteDeletes() {
  Object.keys(pendingNoteDeletes).forEach(function (id) {
    var p = pendingNoteDeletes[id];
    delete pendingNoteDeletes[id];
    window.clearTimeout(p.timer);
    performNoteDelete(id).catch(function () { /* view is gone; nothing to restore into */ });
  });
}

/* T-13: the server's own reason, verbatim, whenever the API sent one;
   the caller's generic line is only the fallback. */
function serverReason(err, fallback) {
  return err && err.fromServer ? err.serverMessage : fallback;
}

/* G1 collapse law, shared by the Pass B grouped lists (intention
   sections, journal months, favorites volumes, Use it for groups):
   6 or fewer rows rest expanded with no toggle; 7 or more show the
   first 6 with a "Show all N" button (or the caller's labelled
   variant) that reads "Show fewer" while open. */
function g1List(items, renderItem, showAllLabel) {
  var wrap = el("div", "g1-list");
  var list = el("ul", "card-list");
  var open = items.length <= 6;
  var btn = null;
  function paint() {
    list.innerHTML = "";
    var shown = open ? items : items.slice(0, 6);
    shown.forEach(function (it) {
      var li = el("li");
      li.appendChild(renderItem(it));
      list.appendChild(li);
    });
    if (btn) btn.textContent = open ? "Show fewer" : showAllLabel;
  }
  if (items.length > 6) {
    btn = el("button", "btn btn-quiet group-show-all");
    btn.type = "button";
    btn.addEventListener("click", function () { open = !open; paint(); });
  }
  wrap.appendChild(list);
  if (btn) wrap.appendChild(btn);
  paint();
  return wrap;
}

/* T-16a held deletes for the surfaces Pass B rebuilds (favorites,
   collection items): the row leaves the UI at once, the DELETE is
   sent only when the 5 second Undo window lapses, and route() flushes
   whatever is still held when the reader navigates away. Undo cancels
   the request entirely; the caller repaints its surface. */
var heldDeletes = {};
function holdDelete(key, perform, hooks) {
  var pending = { timer: null, perform: perform };
  heldDeletes[key] = pending;
  pending.timer = window.setTimeout(function () {
    delete heldDeletes[key];
    perform().catch(function (err) { if (hooks.onFail) hooks.onFail(err); });
  }, 5000);
  toast(hooks.toastText, {
    actionLabel: "Undo",
    duration: 5000,
    onAction: function () {
      window.clearTimeout(pending.timer);
      delete heldDeletes[key];
      if (hooks.onUndo) hooks.onUndo();
    }
  });
}
function flushHeldDeletes() {
  Object.keys(heldDeletes).forEach(function (key) {
    var p = heldDeletes[key];
    delete heldDeletes[key];
    window.clearTimeout(p.timer);
    p.perform().catch(function () { /* view is gone; nothing to restore into */ });
  });
}

function buildMyLayer(e) {
  var sec = el("section", "my-layer");
  sec.setAttribute("aria-label", "My layer for this entry");
  var layerHead = el("div", "my-layer-head framed-personal");
  layerHead.appendChild(el("p", "my-kicker", "My layer \u00B7 Private"));
  layerHead.appendChild(el("p", "my-note", "Kept apart from the sourced entry above. Only you can see this."));
  layerHead.appendChild(el("h2", null, "My notes on " + e.name));
  sec.appendChild(layerHead);
  /* T-13: write failures surface the server's own message verbatim in
     this inline error area; the generic line is only a fallback when
     the API returned no message. */
  var errArea = el("p", "my-error");
  errArea.setAttribute("role", "alert");
  errArea.hidden = true;
  sec.appendChild(errArea);
  function showError(err, fallback) {
    errArea.textContent = err && err.fromServer ? err.serverMessage : fallback;
    errArea.hidden = false;
  }
  function clearError() { errArea.hidden = true; errArea.textContent = ""; }

  var my = e.my || {};
  var isFav = !!my.is_favorite;
  var actions = el("div", "my-actions");
  var favBtn = el("button", "btn", isFav ? "Saved" : "Save as favorite");
  favBtn.type = "button"; favBtn.setAttribute("aria-pressed", String(isFav));
  favBtn.addEventListener("click", function () {
    var now = favBtn.getAttribute("aria-pressed") !== "true";
    var call = now
      ? api("/api/me/favorites", { method: "POST", body: { entry_id: e.id } })
      : api("/api/me/favorites/" + escId(e.id), { method: "DELETE" }).catch(function () {
          return api("/api/me/favorites", { method: "DELETE", body: { entry_id: e.id } });
        });
    call.then(function (res) {
      clearError();
      favBtn.setAttribute("aria-pressed", String(now));
      favBtn.textContent = now ? "Saved" : "Save as favorite";
      /* A queued change already raised the sync toast; the button
         state above is the local truth until the flush lands. */
      if (!(res && res.__queued)) toast(now ? "Saved to your favorites." : "Removed from your favorites.");
    }).catch(function (err) { showError(err, "That change could not be saved. Check your connection and try again."); });
  });
  actions.appendChild(favBtn);

  var colBtn = el("button", "btn", "Add to a collection"); colBtn.type = "button";
  var colBox = el("div"); colBox.hidden = true;
  colBtn.addEventListener("click", function () {
    colBox.hidden = !colBox.hidden;
    if (!colBox.hidden && !colBox.children.length) loadCollectionPicker(colBox, e.id, showError);
  });
  actions.appendChild(colBtn);

  var didBtn = el("button", "btn btn-primary glow-action", "I did this"); didBtn.type = "button";
  didBtn.addEventListener("click", function () {
    apiSoft("/api/today").then(function (t) {
      var today = new Date().toISOString().slice(0, 10);
      var due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      api("/api/me/journal", { method: "POST", body: {
        kind: "practice", title: e.name, entry_date: today,
        moon_phase: (t && t.moon_phase) || "", moon_sign: (t && t.moon_sign) || "",
        materials: "", narrative: "", results: "", results_due: due, entry_ids: [e.id]
      }}).then(function (created) {
        clearError();
        var jid = created && (created.id || (created.entry && created.entry.id) || (created.journal_entry && created.journal_entry.id));
        /* E8: one tap lands IN the new journal entry's editor. A
           queued creation has no id to land in yet, so it lands on
           the journal home and the sync toast stands. */
        if (!(created && created.__queued)) toast("Journal entry started");
        location.hash = jid ? "#/journal?edit=" + jid : "#/journal";
      }).catch(function (err) { showError(err, "The journal entry could not be created just now."); });
    });
  });
  actions.appendChild(didBtn);
  sec.appendChild(actions);
  sec.appendChild(colBox);

  /* E8: notes newest first. The list is kept locally so deletes and
     undos render without a refetch. */
  var notesZone = el("div");
  var notesWrap = el("div");
  /* Queued new notes for this entry ride at the head of the list:
     they are the reader's newest words, still waiting to sync. */
  var notes = wqPendingNotes(e.id).concat(asArray(my.notes, ["notes"]).slice()).sort(function (a, b) {
    return String(b.created_at || b.updated_at || "") < String(a.created_at || a.updated_at || "") ? -1 : 1;
  });
  function renderNotes() {
    notesWrap.innerHTML = "";
    if (!notes.length) notesWrap.appendChild(el("p", "empty-note", "No notes yet. Your first note can be one line."));
    notes.forEach(function (n) {
      var item = el("div", "note-item");
      var bodyP = el("p", null, n.body || n.text || "");
      item.appendChild(bodyP);
      var when = n.updated_at || n.created_at;
      if (when) item.appendChild(el("time", null, String(when).slice(0, 10)));
      if (n.__pending) {
        /* A queued note has no server id yet: it shows its words
           and its waiting dot, and offers no edit or delete until
           it has synced and come back as a real note. */
        item.appendChild(syncDotEl());
        notesWrap.appendChild(item);
        return;
      }
      var ndot = wqDot("note:" + n.id);
      if (ndot) item.appendChild(ndot);
      var row = el("div", "my-actions");
      var editBtn = el("button", "btn btn-small", "Edit note"); editBtn.type = "button";
      editBtn.addEventListener("click", function () {
        /* E8: editing happens inline, in place. */
        var ta = el("textarea");
        ta.value = n.body || n.text || "";
        ta.setAttribute("aria-label", "Edit note");
        var saveBtn = el("button", "btn btn-small btn-primary", "Save"); saveBtn.type = "button";
        var cancelBtn = el("button", "btn btn-small btn-quiet", "Cancel"); cancelBtn.type = "button";
        var editRow = el("div", "my-actions");
        editRow.appendChild(saveBtn); editRow.appendChild(cancelBtn);
        item.innerHTML = "";
        item.appendChild(ta);
        item.appendChild(editRow);
        ta.focus();
        cancelBtn.addEventListener("click", renderNotes);
        saveBtn.addEventListener("click", function () {
          api("/api/me/notes/" + n.id, { method: "PUT", body: { body: ta.value } }).then(function (res) {
            clearError();
            n.body = ta.value;
            if (!(res && res.__queued)) toast("Note updated.");
            renderNotes();
          }).catch(function (err) { showError(err, "That note could not be saved."); });
        });
      });
      row.appendChild(editBtn);
      var del = el("button", "btn btn-small btn-danger", "Delete note"); del.type = "button";
      del.addEventListener("click", function () {
        /* T-16a: instant removal in the UI, a 5 second Undo in the
           toast, and the DELETE request is only sent when the window
           lapses (or immediately if the user navigates away). */
        var idx = notes.indexOf(n);
        if (idx >= 0) notes.splice(idx, 1);
        renderNotes();
        var pending = { timer: null };
        pendingNoteDeletes[n.id] = pending;
        pending.timer = window.setTimeout(function () {
          delete pendingNoteDeletes[n.id];
          performNoteDelete(n.id).then(clearError).catch(function (err) {
            notes.splice(Math.min(idx, notes.length), 0, n);
            renderNotes();
            showError(err, "That note could not be deleted.");
          });
        }, 5000);
        toast("Note removed.", {
          actionLabel: "Undo",
          duration: 5000,
          onAction: function () {
            window.clearTimeout(pending.timer);
            delete pendingNoteDeletes[n.id];
            notes.splice(Math.min(idx, notes.length), 0, n);
            renderNotes();
          }
        });
      });
      row.appendChild(del);
      item.appendChild(row);
      notesWrap.appendChild(item);
    });
  }
  renderNotes();
  notesZone.appendChild(notesWrap);

  var form = el("form", "form-grid");
  var label = el("label", "field", "Add a note");
  var ta = el("textarea"); ta.name = "body"; ta.placeholder = "What you noticed, changed, or want to remember..."; ta.required = true;
  label.appendChild(ta); form.appendChild(label);
  var save = el("button", "btn btn-primary", "Save note"); save.type = "submit"; form.appendChild(save);
  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    api("/api/me/notes", { method: "POST", body: { entry_id: e.id, body: ta.value } }).then(function (res) {
      clearError();
      if (res && res.__queued) {
        /* Queued on this device: show the note here at once as a
           waiting note instead of refetching a layer the server
           has not seen yet. */
        notes.unshift({ id: res.queue_id, entry_id: e.id, body: ta.value, created_at: new Date().toISOString(), __pending: true });
        ta.value = "";
        notesZone.hidden = false;
        if (typeof writeBtn !== "undefined" && writeBtn) writeBtn.remove();
        renderNotes();
        return;
      }
      toast("Note saved to your layer.");
      viewEntry(e.id);
    }).catch(function (err) { showError(err, "That note could not be saved."); });
  });
  notesZone.appendChild(form);
  sec.appendChild(notesZone);

  /* E9: with no user activity on this entry (no notes, not a
     favorite), My Layer rests collapsed to its action row; a "Write a
     note" button opens the notes area. With activity, it starts
     expanded. */
  if (!isFav && !notes.length) {
    notesZone.hidden = true;
    var writeBtn = el("button", "btn", "Write a note");
    writeBtn.type = "button";
    writeBtn.addEventListener("click", function () {
      notesZone.hidden = false;
      writeBtn.remove();
      ta.focus();
    });
    sec.appendChild(writeBtn);
  }
  return sec;
}
function loadCollectionPicker(box, entryId, onError) {
  box.appendChild(el("p", "loading", "Loading your collections..."));
  api("/api/me/collections").then(function (data) {
    box.innerHTML = "";
    var cols = asArray(data, ["collections", "results"]);
    if (!cols.length) { box.appendChild(el("p", "empty-note", "You have no collections yet. Create one on the Collections page, then add this entry.")); return; }
    cols.forEach(function (c) {
      var b = el("button", "btn btn-small", "Add to: " + (c.name || "Collection")); b.type = "button";
      b.addEventListener("click", function () {
        api("/api/me/collections/" + c.id + "/items", { method: "POST", body: { entry_id: entryId } })
          .then(function () { toast("Added to " + (c.name || "your collection") + "."); })
          .catch(function (err) {
            if (onError) onError(err, "That entry could not be added.");
            else toast("That entry could not be added.");
          });
      });
      box.appendChild(b); box.appendChild(document.createTextNode(" "));
    });
  }).catch(function () { box.innerHTML = ""; box.appendChild(el("p", null, "Collections could not be loaded.")); });
}

/* ---------- lenses (Addendum 3, L1-L5) ---------- */
/* A Lens is a saved search: query + the exact Search URL filter keys
   (+ sort), stored per user in Phase 0. Applying one is pure client
   side URL building; POST /:id/use is only the ordering touch. */
function lensSummary(lens) {
  var f = (lens && lens.filters) || {};
  var parts = [];
  var hasFilters = Object.keys(f).some(function (k) {
    return k !== "sort" && f[k] !== "" && f[k] != null && f[k] !== false;
  });
  if (lens.query) parts.push(String(lens.query));
  ["volume", "intention", "element", "planet", "moon", "day", "tradition", "safety"].forEach(function (k) {
    var v = f[k];
    if (v == null || v === "" || v === false) return;
    /* A facet that merely repeats the query word adds nothing. */
    if (lens.query && String(v).toLowerCase() === String(lens.query).toLowerCase()) return;
    if (k === "volume") parts.push("Volume " + toRoman(parseInt(v, 10)));
    else if (k === "moon") parts.push("Moon: " + v);
    else if (k === "day") parts.push("Day: " + v);
    else if (k === "safety") parts.push("Safety: " + titleCase(v));
    else parts.push(String(v));
  });
  if (f.has_image) parts.push("Has image");
  if (f.favorites_only) parts.push("Favorites only");
  if (!parts.length) return "Saved search";
  /* Query alone: the summary is the query itself, in quotes (L1). */
  if (!hasFilters && lens.query) return "\u201C" + lens.query + "\u201D";
  return parts.join(" \u00B7 ");
}
function lensToParams(lens) {
  var p = new URLSearchParams();
  if (lens.query) p.set("q", lens.query);
  var f = lens.filters || {};
  Object.keys(f).forEach(function (k) {
    var v = f[k];
    if (v == null || v === "" || v === false) return;
    p.set(k, v === true ? "1" : String(v));
  });
  return p;
}
function applyLens(lens, opts) {
  opts = opts || {};
  if (opts.touch !== false) {
    /* L3: a Search-rail tap records the use, which is what keeps the
       list ordered by most recently used. Mine rows deliberately call
       with touch:false (T-15: a manual path that leaves the order
       alone). */
    api("/api/me/lenses/" + lens.id + "/use", { method: "POST" }).catch(function () {});
  }
  var qs = lensToParams(lens).toString();
  var target = "#/search" + (qs ? "?" + qs : "");
  if (location.hash === target) window.scrollTo(0, 0);
  else location.hash = target;
}
/* Rail counts are totals fetches (limit=1), one per lens, capped at
   the first 12 lenses and fired as one debounced batch (L1). */
function lensResultCount(lens) {
  var p = new URLSearchParams();
  if (lens.query) p.set("q", lens.query);
  var f = lens.filters || {};
  ["volume", "intention", "element", "planet", "safety", "sort"].forEach(function (k) {
    if (f[k]) p.set(k, String(f[k]));
  });
  p.set("limit", "1");
  return apiSoft("/api/search?" + p.toString()).then(function (d) {
    return d && typeof d.total === "number" ? d.total : null;
  });
}
function renderLensRail(wrap) {
  apiSoft("/api/me/lenses").then(function (data) {
    if (!data) return; /* signed out or offline: no rail at all */
    var lenses = asArray(data, ["lenses", "results"]);
    wrap.innerHTML = "";
    var head = el("div", "recent-head");
    head.appendChild(el("h2", null, "My lenses"));
    wrap.appendChild(head);
    if (!lenses.length) {
      /* L5: one quiet card, exact lines, no button. The creation path
         lives in the Filters sheet and the card says so. */
      var empty = el("div", "lens-empty");
      empty.appendChild(el("p", null, "No lenses yet. A Lens is a saved search you can reopen in one tap."));
      empty.appendChild(el("p", null, "Save one from Filters after any search."));
      wrap.appendChild(empty);
      return;
    }
    /* L4: past 12 lenses the rail rests as a vertical list. */
    var rail = el("div", lenses.length >= 13 ? "lens-list-vertical" : "rail lens-rail");
    var countJobs = [];
    lenses.forEach(function (lens, i) {
      var card = el("article", "card lens-card");
      card.setAttribute("role", "button");
      card.setAttribute("tabindex", "0");
      card.setAttribute("aria-label", "Apply lens " + lens.name);
      card.appendChild(el("h3", null, lens.name));
      card.appendChild(el("p", "summary", lensSummary(lens)));
      var count = el("p", "meta-row", "");
      card.appendChild(count);
      function go() { applyLens(lens); }
      card.addEventListener("click", go);
      card.addEventListener("keydown", function (ev) {
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); go(); }
      });
      rail.appendChild(card);
      if (i < 12) countJobs.push([lens, count]);
    });
    wrap.appendChild(rail);
    if (countJobs.length) {
      window.setTimeout(function () {
        countJobs.forEach(function (job) {
          lensResultCount(job[0]).then(function (n) {
            if (n != null) job[1].textContent = n + (n === 1 ? " result" : " results");
          });
        });
      }, 250);
    }
  });
}

/* T-16a for lenses: a delete from Mine is instant in the UI with a 5
   second Undo in the toast; the DELETE is sent only when the window
   lapses, or at once if the reader navigates away (route flushes). */
var pendingLensDeletes = {};
function performLensDelete(id) {
  return api("/api/me/lenses/" + id, { method: "DELETE" });
}
function flushPendingLensDeletes() {
  Object.keys(pendingLensDeletes).forEach(function (id) {
    var p = pendingLensDeletes[id];
    delete pendingLensDeletes[id];
    window.clearTimeout(p.timer);
    performLensDelete(id).catch(function () { /* view is gone; nothing to restore into */ });
  });
}

/* ---------- views: search ---------- */
/* Search, rebuilt to Nuance Addendum 3. The frozen /api/search payload
   (entrySummary) carries no per-entry correspondences, intentions,
   degree, rank, or timestamps, so three addendum asks are approximated
   honestly and noted in the phase report: filter option counts are the
   global facet counts (the primary "Show N results" count IS live and
   filter-accurate, from a limit=1 totals fetch); Most connected is the
   server's own connected sort; Recently added is not offered, because
   the payload carries no recency field to sort by. */
var FACET_DEFS = [
  { key: "volume", label: "Volume" }, { key: "intention", label: "Intention" },
  { key: "element", label: "Element" }, { key: "planet", label: "Planet" }, { key: "safety", label: "Safety level" }
];
var SEARCH_SORTS = [
  ["relevance", "Best match"], ["az", "A to Z"], ["volume", "Volume order"], ["connected", "Most connected"]
];
/* Result families. Search results grouped by family under Addendum 3
   S1 until Kyle's 2026-12-11 ruling moved Best match grouping to
   volumes; the map stays as the documented volume-to-family
   derivation other surfaces reason with. The corpus has no
   entry-type field: category holds intentions (Vol XVI) and form
   types (Vol XVII), never a type, so family derives from the volume,
   which IS the book's type system.
   Vol V (Natural World) lands in Other unless a future type field says
   otherwise; Vol VII timing joins Festivals & Timing; Vol XVIII spirits
   join Deities & Spirits; Vols I, XIV, XV are Foundations & Craft. */
var FAMILY_ORDER = ["Workings", "Formulas", "Plants", "Crystals & Minerals", "Deities & Spirits", "Animals", "Colors", "Symbols", "Divination", "Festivals & Timing", "Places", "Foundations & Craft", "Dreams", "Other"];
var FAMILY_BY_VOLUME = {
  1: "Foundations & Craft", 2: "Deities & Spirits", 3: "Plants", 4: "Crystals & Minerals",
  5: "Other", 6: "Colors", 7: "Festivals & Timing", 8: "Places", 9: "Animals",
  10: "Dreams", 11: "Festivals & Timing", 12: "Symbols", 13: "Divination",
  14: "Foundations & Craft", 15: "Foundations & Craft", 16: "Workings",
  17: "Formulas", 18: "Deities & Spirits"
};
function familyOf(e) { return FAMILY_BY_VOLUME[e.volume_number] || "Other"; }

/* Recent searches (S8): this device only, newest first, at most 5. */
var RECENT_KEY = "bos-recent-searches";
function recentSearches() {
  try {
    var a = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(a) ? a.filter(function (x) { return typeof x === "string" && x; }).slice(0, 5) : [];
  } catch (e) { return []; }
}
function pushRecentSearch(q) {
  q = String(q || "").trim();
  if (!q) return;
  try {
    var a = recentSearches().filter(function (x) { return x.toLowerCase() !== q.toLowerCase(); });
    a.unshift(q);
    localStorage.setItem(RECENT_KEY, JSON.stringify(a.slice(0, 5)));
  } catch (e) { /* private mode: history is a nicety */ }
}
function dropRecentSearch(q) {
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentSearches().filter(function (x) { return x !== q; }))); } catch (e) {}
}

/* Search result section states (Kyle's ruling, 2026-12-11): under
   Best match, results group BY VOLUME; the section holding the
   top-ranked result starts open and every other section starts
   collapsed. Open and show-all states live per search (query +
   facets) for the session and reset on a new search (G5). */
var searchSectionState = { key: "", open: null, showAll: {} };
function sectionStateFor(key, strongestVol) {
  if (searchSectionState.key !== key || !searchSectionState.open) {
    var open = {};
    open[strongestVol] = true;
    searchSectionState = { key: key, open: open, showAll: {} };
  }
  return searchSectionState;
}

/* Filter sheet group open states: first two groups open by default,
   remembered within the session (S4). */
function filterGroupStates() {
  var d = {};
  FACET_DEFS.forEach(function (f, i) { d[f.key] = i < 2; });
  try {
    var saved = JSON.parse(sessionStorage.getItem("bos-filter-groups") || "null");
    if (saved && typeof saved === "object") FACET_DEFS.forEach(function (f) { if (typeof saved[f.key] === "boolean") d[f.key] = saved[f.key]; });
  } catch (e) {}
  return d;
}
function saveFilterGroupStates(s) {
  try { sessionStorage.setItem("bos-filter-groups", JSON.stringify(s)); } catch (e) {}
}

function facetDisplayValue(key, value, volTitles) {
  if (key === "volume") {
    var n = parseInt(value, 10);
    if (n === 19) return "Other Sources";
    var t = volTitles && volTitles[n];
    return t ? toRoman(n) + " \u00B7 " + t : toRoman(n);
  }
  return String(value);
}

function viewSearch(params, opts) {
  opts = opts || {};
  var root = el("div");
  root.appendChild(el("h1", null, "Search the book"));
  var sort = params.get("sort") || "relevance";
  if (!SEARCH_SORTS.some(function (s) { return s[0] === sort; })) sort = "relevance";
  var facetKeys = FACET_DEFS.map(function (f) { return f.key; });
  function facetCount() { return facetKeys.filter(function (k) { return !!params.get(k); }).length; }

  var form = el("form", "form-grid"); form.setAttribute("role", "search");
  var qLabel = el("label", "field", "Words, names, or intentions");
  var q = el("input"); q.type = "search"; q.name = "q"; q.id = "searchInput"; q.value = params.get("q") || ""; q.placeholder = "Try rosemary, protection, or Venus";
  q.setAttribute("aria-autocomplete", "list"); q.setAttribute("aria-expanded", "false"); q.setAttribute("aria-controls", "searchSuggest");
  qLabel.appendChild(q); form.appendChild(qLabel);
  var suggestWrap = el("div", "search-field-wrap");
  var suggest = el("div", "suggest"); suggest.id = "searchSuggest"; suggest.hidden = true;
  suggestWrap.appendChild(suggest);
  form.appendChild(suggestWrap);
  attachAutocomplete(q, suggest);

  /* My lenses (L1): directly under the search input, before Recent
     searches. */
  var lensRailWrap = el("div", "lens-rail-wrap");
  form.appendChild(lensRailWrap);
  renderLensRail(lensRailWrap);

  /* Recent searches live under the input, only while no query is
     present (S8). */
  if (!params.get("q")) {
    var recents = recentSearches();
    if (recents.length) {
      var rBox = el("div", "recent-searches");
      var rHead = el("div", "recent-head");
      rHead.appendChild(el("h2", null, "Recent searches"));
      var rClear = el("button", "btn btn-quiet btn-small", "Clear"); rClear.type = "button";
      rClear.addEventListener("click", function () {
        try { localStorage.removeItem(RECENT_KEY); } catch (e) {}
        rBox.remove();
      });
      rHead.appendChild(rClear); rBox.appendChild(rHead);
      recents.forEach(function (term) {
        var row = el("div", "recent-row");
        var a = el("a", "recent-term", term); a.href = "#/search?q=" + encodeURIComponent(term);
        row.appendChild(a);
        var x = el("button", "recent-x", "\u00D7"); x.type = "button";
        x.setAttribute("aria-label", "Remove " + term + " from recent searches");
        x.addEventListener("click", function () {
          dropRecentSearch(term);
          row.remove();
          if (!rBox.querySelector(".recent-row")) rBox.remove();
        });
        row.appendChild(x); rBox.appendChild(row);
      });
      form.appendChild(rBox);
    }
  } else {
    pushRecentSearch(params.get("q"));
  }

  /* Controls row: Filters sheet button, sort, submit. */
  var controls = el("div", "search-controls");
  var filtersBtn = el("button", "btn", facetCount() ? "Filters \u00B7 " + facetCount() + " active" : "Filters");
  filtersBtn.type = "button";
  filtersBtn.setAttribute("aria-haspopup", "dialog");
  controls.appendChild(filtersBtn);
  var sLab = el("label", "field sort-field", "Sort results by");
  var sSel = el("select"); sSel.name = "sort"; sSel.setAttribute("aria-label", "Sort results by");
  SEARCH_SORTS.forEach(function (s) {
    var o = el("option", null, s[1]); o.value = s[0]; if (sort === s[0]) o.selected = true; sSel.appendChild(o);
  });
  sLab.appendChild(sSel); controls.appendChild(sLab);
  var go = el("button", "btn btn-primary", "Search"); go.type = "submit"; controls.appendChild(go);
  form.appendChild(controls);
  var sortNote = el("p", "sort-note", "Grouping applies to Best match");
  sortNote.hidden = sort === "relevance";
  form.appendChild(sortNote);
  root.appendChild(form);

  function navigate(mutate) {
    var p = new URLSearchParams(params);
    mutate(p);
    var qs = p.toString();
    location.hash = "#/search" + (qs ? "?" + qs : "");
  }
  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    navigate(function (p) {
      var v = q.value.trim();
      if (v) p.set("q", v); else p.delete("q");
      p.set("sort", sSel.value);
    });
  });
  sSel.addEventListener("change", function () {
    navigate(function (p) { p.set("sort", sSel.value); });
  });

  /* Applied filter chips (S5): URL order, "<Facet>: <Value>" labels,
     a 36px+ remove target inside the 44px chip, Clear all here too. */
  var volTitles = {};
  var chips = el("div", "chips"); chips.setAttribute("aria-label", "Filters in use");
  function renderChips() {
    chips.innerHTML = "";
    var any = false;
    params.forEach(function (value, key) {
      var def = FACET_DEFS.filter(function (f) { return f.key === key; })[0];
      if (!def || !value) return;
      any = true;
      var chip = el("span", "chip", def.label + ": " + facetDisplayValue(key, value, volTitles));
      var x = el("button", null, "\u00D7"); x.type = "button";
      x.setAttribute("aria-label", "Remove filter " + def.label + ": " + facetDisplayValue(key, value, volTitles));
      x.addEventListener("click", function () { navigate(function (p) { p.delete(key); }); });
      chip.appendChild(x); chips.appendChild(chip);
    });
    if (any) {
      var clear = el("button", "btn btn-small", "Clear all"); clear.type = "button";
      clear.addEventListener("click", function () {
        navigate(function (p) { facetKeys.forEach(function (k) { p.delete(k); }); });
      });
      chips.appendChild(clear);
      chips.hidden = false;
    } else chips.hidden = true;
  }
  renderChips();
  root.appendChild(chips);
  var volumesReady = getVolumes().then(function (vols) {
    vols.forEach(function (v) { volTitles[v.number] = v.title; });
    renderChips();
  });

  var countLine = el("p", "meta-row search-count");
  var resultsBox = el("div", "search-results");
  var status = el("p", "loading", "Searching...");
  resultsBox.appendChild(status);
  root.appendChild(countLine); root.appendChild(resultsBox);
  var skelList = el("ul", "card-list"); resultsBox.appendChild(skelList);
  skeletonCardList(3, skelList);
  setView(root, "Search");

  /* S2: the keyboard rises only when the reader arrived through the
     Search tab (or the header search button) with no query to run. */
  var wantFocus = false;
  try { wantFocus = sessionStorage.getItem("bos-focus-search") === "1"; sessionStorage.removeItem("bos-focus-search"); } catch (e) {}
  if (wantFocus && !params.get("q")) { try { q.focus({ preventScroll: true }); } catch (e) { q.focus(); } }

  /* ---------- results ---------- */
  var query = new URLSearchParams();
  ["q", "volume", "intention", "element", "planet", "safety", "sort"].forEach(function (k) { if (params.get(k)) query.set(k, params.get(k)); });
  var PAGE_SIZE = 200;
  query.set("limit", String(PAGE_SIZE));
  var displayTotal = null;
  /* Search paging (QA finding 1, Kyle approved 2026-12-12): the API
     total for a common word runs past one 200-row page (protection
     423), and those rows used to be unreachable. Two numbers are
     tracked separately on purpose: fetchedRaw counts API rows and
     is the offset basis for the next page (it includes rows the
     display drops), while allItems is the displayed set. DROP rule:
     duplicate-status entries never render in reader UI, so they are
     filtered here and the count line counts what is actually listed
     (G2); ids are also deduped across pages so an entry can never
     appear twice. A new query, new filters, a sort change or a Lens
     all rebuild this view, so paging always restarts at page 1. */
  var fetchedRaw = 0, lastPageRaw = 0, droppedTotal = 0, apiTotal = null;
  var allItems = [], seenIds = {}, firstData = null, moreWrap = null, moreBusy = false;
  function hasMore() {
    if (apiTotal != null) return fetchedRaw < apiTotal;
    return lastPageRaw === PAGE_SIZE;
  }
  function mergePage(data) {
    var rawItems = asArray(data, ["results", "entries", "items"]);
    fetchedRaw += rawItems.length;
    lastPageRaw = rawItems.length;
    if (data && data.total != null) apiTotal = data.total;
    rawItems.forEach(function (e) {
      var ne = normEntry(e);
      if (ne.status === "duplicate") { droppedTotal++; return; }
      if (ne.id != null) {
        if (seenIds[ne.id]) return;
        seenIds[ne.id] = true;
      }
      allItems.push(e);
    });
    if (apiTotal != null) {
      /* Whole set fetched: the honest total is the listed count.
         Larger sets: subtract the duplicates the pages carried. */
      displayTotal = apiTotal <= fetchedRaw ? allItems.length : Math.max(allItems.length, apiTotal - droppedTotal);
    } else displayTotal = allItems.length;
  }
  function paintResults() {
    renderSearchResults(resultsBox, countLine, firstData, allItems, displayTotal, params, sort, volTitles);
    paintMoreControl();
  }
  /* The Show more control lives at the foot of the list and exists
     only while unfetched results remain. Section open/show-all
     state survives an append because it lives in searchSectionState
     (keyed by query + facets), not in the DOM; sections that first
     appear on a later page are absent from that state and so start
     collapsed, while the strongest section was opened by the
     initial render and stays open. */
  function paintMoreControl() {
    if (moreWrap) { moreWrap.remove(); moreWrap = null; }
    if (!allItems.length || !hasMore()) return;
    moreWrap = el("div", "search-more");
    var b = el("button", "btn", "Show more results");
    b.type = "button";
    b.addEventListener("click", loadMore);
    moreWrap.appendChild(b);
    resultsBox.appendChild(moreWrap);
  }
  function loadMore() {
    if (moreBusy || !moreWrap) return;
    moreBusy = true;
    var b = moreWrap.querySelector("button");
    if (b) { b.disabled = true; b.textContent = "Loading..."; }
    var next = new URLSearchParams(query);
    next.set("offset", String(fetchedRaw));
    next.set("limit", String(PAGE_SIZE));
    api("/api/search?" + next.toString()).then(function (data) {
      moreBusy = false;
      var y = window.scrollY;
      mergePage(data);
      paintResults();
      /* Appending must not move the reader: the grouped re-render
         can grow open sections above the fold, so the scroll
         position is restored exactly. */
      window.scrollTo(0, y);
    }).catch(function () {
      moreBusy = false;
      /* Already-shown rows are untouched; the control itself
         carries the failure and offers the retry. */
      if (b && b.isConnected) { b.disabled = false; b.textContent = "Could not load more. Try again"; }
    });
  }
  api("/api/search?" + query.toString()).then(function (data) {
    firstData = data;
    mergePage(data);
    status.remove();
    /* Section headers carry volume titles, so the grouped render
       waits for the (snapshot-cached) volumes list rather than
       painting bare numerals and patching them later. */
    volumesReady.then(function () {
      paintResults();
      if (opts.restoreY != null) window.scrollTo(0, opts.restoreY);
    });
    buildFilterSheet();
  }).catch(function (err) {
    resultsBox.innerHTML = "";
    resultsBox.appendChild(errorBox("Search could not be completed", err, location.hash));
  });
  /* ---------- filters sheet (S4) ---------- */
  var sheetRefs = null;
  function buildFilterSheet() {
    if (sheetRefs) return;
    var backdrop = el("div", "sheet-backdrop"); backdrop.hidden = true;
    var sheet = el("div", "sheet filter-sheet"); sheet.hidden = true;
    sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-modal", "true"); sheet.setAttribute("aria-label", "Filters");
    sheet.appendChild(el("div", "sheet-handle"));
    var head = el("div", "sheet-head");
    head.appendChild(el("h2", null, "Filters"));
    var clearTop = el("button", "btn btn-quiet", "Clear all"); clearTop.type = "button";
    head.appendChild(clearTop); sheet.appendChild(head);
    var groupsBox = el("div"); sheet.appendChild(groupsBox);
    var foot = el("div", "sheet-foot");
    var applyBtn = el("button", "btn btn-primary glow-action", "Show " + (displayTotal != null ? displayTotal : 0) + " results");
    applyBtn.type = "button";
    foot.appendChild(applyBtn);
    /* L2: saving this view as a Lens lives in the Filters sheet
       footer, under the exact name. It captures the sheet's draft
       facets plus the current query and sort. */
    var lensBtn = el("button", "btn", "Save this view as a Lens");
    lensBtn.type = "button";
    foot.appendChild(lensBtn);
    var lensMsg = el("p", "lens-blocked", "");
    lensMsg.hidden = true;
    foot.appendChild(lensMsg);
    sheet.appendChild(foot);
    root.appendChild(backdrop); root.appendChild(sheet);

    var draft = {};
    facetKeys.forEach(function (k) { draft[k] = params.get(k) || ""; });
    var groupStates = filterGroupStates();
    var groupBodies = {};
    var optionLists = { volume: [], intention: [], element: [], planet: [], safety: [] };
    var nTimer = null, nSeq = 0;

    function draftParams() {
      var p = new URLSearchParams();
      if (params.get("q")) p.set("q", params.get("q"));
      facetKeys.forEach(function (k) { if (draft[k]) p.set(k, draft[k]); });
      p.set("limit", "1");
      return p;
    }
    function refreshN() {
      window.clearTimeout(nTimer);
      nTimer = window.setTimeout(function () {
        var mine = ++nSeq;
        apiSoft("/api/search?" + draftParams().toString()).then(function (d) {
          if (mine !== nSeq || !d || d.total == null) return;
          var shown = d.total;
          /* The totals fetch counts duplicates the list cannot show;
             with no draft filters it can reuse the listed total. */
          if (!facetKeys.some(function (k) { return draft[k]; }) && displayTotal != null) shown = displayTotal;
          applyBtn.textContent = "Show " + shown + " results";
        });
      }, 250);
    }
    function paintSelections() {
      Object.keys(groupBodies).forEach(function (key) {
        groupBodies[key].querySelectorAll(".facet-option").forEach(function (b) {
          var on = (b.getAttribute("data-value") || "") === (draft[key] || "");
          b.setAttribute("aria-pressed", String(on));
          b.classList.toggle("is-selected", on);
        });
      });
    }
    function buildGroup(def, options) {
      var wrap = el("div", "filter-group");
      var headBtn = el("button", "filter-group-head"); headBtn.type = "button";
      headBtn.appendChild(el("span", null, def.label));
      var chev = el("span", "group-chev", groupStates[def.key] ? "\u25BE" : "\u25B8");
      headBtn.appendChild(chev);
      headBtn.setAttribute("aria-expanded", String(!!groupStates[def.key]));
      var body = el("div", "filter-group-body");
      body.hidden = !groupStates[def.key];
      headBtn.addEventListener("click", function () {
        groupStates[def.key] = !groupStates[def.key];
        saveFilterGroupStates(groupStates);
        body.hidden = !groupStates[def.key];
        chev.textContent = groupStates[def.key] ? "\u25BE" : "\u25B8";
        headBtn.setAttribute("aria-expanded", String(groupStates[def.key]));
      });
      wrap.appendChild(headBtn); wrap.appendChild(body);
      groupBodies[def.key] = body;
      var anyBtn = el("button", "facet-option", "Any"); anyBtn.type = "button";
      anyBtn.setAttribute("data-value", "");
      anyBtn.addEventListener("click", function () { draft[def.key] = ""; paintSelections(); refreshN(); });
      body.appendChild(anyBtn);
      options.forEach(function (o) {
        var b = el("button", "facet-option"); b.type = "button";
        b.setAttribute("data-value", String(o.value));
        b.appendChild(el("span", "facet-option-name", o.display));
        if (o.count != null) b.appendChild(el("span", "facet-option-count", String(o.count)));
        if (o.count === 0) b.disabled = true;
        b.addEventListener("click", function () { draft[def.key] = String(o.value); paintSelections(); refreshN(); });
        body.appendChild(b);
      });
      if (!options.length) wrap.hidden = true;
      return wrap;
    }
    function renderGroups() {
      groupsBox.innerHTML = "";
      groupBodies = {};
      FACET_DEFS.forEach(function (def) { groupsBox.appendChild(buildGroup(def, optionLists[def.key])); });
      paintSelections();
    }
    renderGroups();

    /* Option sources. Volume counts and facet counts are the global
       catalog counts from /api/volumes and /api/facets: the frozen
       search payload carries no per-entry facet fields, so counts
       "with the other filters applied" cannot be computed client-side
       (the brief's documented fallback). Safety has no facet feed at
       all, so its options come from the query's own result pool. */
    getVolumes().then(function (vols) {
      optionLists.volume = vols.map(function (v) {
        return { value: v.number, display: "Volume " + toRoman(v.number) + " \u00B7 " + v.title, count: v.count };
      });
      renderGroups();
    });
    snapFirst("/api/facets", function (f) {
      if (!f) return;
      [["intention", f.intentions], ["element", f.elements], ["planet", f.planets]].forEach(function (pair) {
        optionLists[pair[0]] = asArray(pair[1]).map(function (v) {
          var name = typeof v === "string" ? v : (v.value || v.name || "");
          return { value: name, display: name, count: typeof v === "object" && v ? v.count : null };
        }).filter(function (o) { return o.value; });
      });
      renderGroups();
    });
    (function () {
      var qp = new URLSearchParams();
      if (params.get("q")) qp.set("q", params.get("q"));
      qp.set("limit", "200");
      apiSoft("/api/search?" + qp.toString()).then(function (d) {
        if (!d) return;
        var seen = {};
        asArray(d, ["results"]).forEach(function (e) {
          var lv = normEntry(e).safety_level;
          if (lv) seen[lv] = (seen[lv] || 0) + 1;
        });
        if (draft.safety && !seen[draft.safety]) seen[draft.safety] = 0;
        optionLists.safety = Object.keys(seen).sort().map(function (lv) {
          return { value: lv, display: titleCase(lv), count: seen[lv] };
        });
        renderGroups();
      });
    })();

    clearTop.addEventListener("click", function () {
      facetKeys.forEach(function (k) { draft[k] = ""; });
      paintSelections(); refreshN();
    });
    applyBtn.addEventListener("click", function () {
      closeSheet();
      navigate(function (p) {
        facetKeys.forEach(function (k) { p.delete(k); });
        facetKeys.forEach(function (k) { if (draft[k]) p.set(k, draft[k]); });
      });
    });

    /* The Lens name sheet (L2/L3): asks only for a name, prefilled
       with the auto-summary. When the name matches an existing Lens,
       the primary action becomes Replace and saving updates that
       Lens instead of duplicating it. */
    function draftLensFilters() {
      var f = {};
      facetKeys.forEach(function (k) { if (draft[k]) f[k] = draft[k]; });
      f.sort = sort;
      return f;
    }
    lensBtn.addEventListener("click", function () {
      var hasFacet = facetKeys.some(function (k) { return draft[k]; });
      if (!params.get("q") && !hasFacet) {
        lensMsg.textContent = "Add a search or a filter first.";
        lensMsg.hidden = false;
        return;
      }
      lensMsg.hidden = true;
      apiSoft("/api/me/lenses").then(function (data) {
        var existing = data ? asArray(data, ["lenses", "results"]) : [];
        openLensNameSheet(existing);
      });
    });
    function openLensNameSheet(existing) {
      var bd = el("div", "sheet-backdrop sheet-top-backdrop");
      var sh = el("div", "sheet lens-sheet sheet-top");
      sh.setAttribute("role", "dialog"); sh.setAttribute("aria-modal", "true"); sh.setAttribute("aria-label", "Save as a Lens");
      sh.appendChild(el("div", "sheet-handle"));
      sh.appendChild(el("h2", null, "Save as a Lens"));
      var err = el("p", "my-error"); err.hidden = true; err.setAttribute("role", "alert");
      sh.appendChild(err);
      var filters = draftLensFilters();
      var lab = el("label", "field", "Lens name");
      var inp = el("input"); inp.type = "text";
      inp.value = lensSummary({ query: params.get("q") || null, filters: filters });
      lab.appendChild(inp); sh.appendChild(lab);
      var saveBtn = el("button", "btn btn-primary glow-action", "Save Lens"); saveBtn.type = "button";
      sh.appendChild(saveBtn);
      function matchFor() {
        var name = inp.value.trim().toLowerCase();
        if (!name) return null;
        return existing.filter(function (l) { return String(l.name || "").trim().toLowerCase() === name; })[0] || null;
      }
      function paintSave() {
        var m = matchFor();
        saveBtn.textContent = m ? "Replace '" + m.name + "'" : "Save Lens";
      }
      inp.addEventListener("input", paintSave);
      paintSave();
      function closeName() { bd.remove(); sh.remove(); }
      bd.addEventListener("click", closeName);
      sh.addEventListener("keydown", function (ev) { if (ev.key === "Escape") { ev.stopPropagation(); closeName(); } });
      saveBtn.addEventListener("click", function () {
        var name = inp.value.trim();
        if (!name) { err.textContent = "Give the Lens a name first."; err.hidden = false; return; }
        var m = matchFor();
        var payload = { name: name, query: params.get("q") || null, filters: filters };
        var call = m
          ? api("/api/me/lenses/" + m.id, { method: "PUT", body: payload })
          : api("/api/me/lenses", { method: "POST", body: payload });
        call.then(function (res) {
          if (!(res && res.__queued)) toast("Lens saved.");
          closeName();
          closeSheet();
          /* Land on the view that was just saved, and repaint the
             rail: when the saved view equals the current URL the
             navigation is a no-op and nothing else would refresh it. */
          renderLensRail(lensRailWrap);
          navigate(function (p) {
            facetKeys.forEach(function (k) { p.delete(k); });
            facetKeys.forEach(function (k) { if (draft[k]) p.set(k, draft[k]); });
          });
        }).catch(function (e2) {
          /* T-13: the server's own reason, verbatim, inline. */
          err.textContent = e2 && e2.fromServer ? e2.serverMessage : "That Lens could not be saved.";
          err.hidden = false;
        });
      });
      document.body.appendChild(bd);
      document.body.appendChild(sh);
      inp.focus();
      inp.select();
    }
    function openSheet() {
      facetKeys.forEach(function (k) { draft[k] = params.get(k) || ""; });
      paintSelections(); refreshN();
      backdrop.hidden = false; sheet.hidden = false;
      filtersBtn.setAttribute("aria-expanded", "true");
      var first = sheet.querySelector(".filter-group-head");
      if (first) first.focus();
    }
    function closeSheet() {
      backdrop.hidden = true; sheet.hidden = true;
      filtersBtn.setAttribute("aria-expanded", "false");
      filtersBtn.focus();
    }
    filtersBtn.addEventListener("click", openSheet);
    backdrop.addEventListener("click", closeSheet);
    sheet.addEventListener("keydown", function (ev) { if (ev.key === "Escape") { ev.stopPropagation(); closeSheet(); } });
    sheetRefs = { open: openSheet, close: closeSheet };
  }
}

/* Render the result set. Under Best match the results group BY
   VOLUME into collapsible sections (Kyle's ruling, 2026-12-11,
   superseding the Addendum 3 family grouping): sections appear in
   the order their first result ranks, the section holding the
   top-ranked result starts open, and every other section starts
   collapsed with its rows unrendered. A single-volume set is one
   open section with its header and count. Every other sort renders
   one flat list. */
function renderSearchResults(box, countLine, data, items, displayTotal, params, sort, volTitles) {
  box.innerHTML = "";
  var facetKeys = FACET_DEFS.map(function (f) { return f.key; });
  var m = facetKeys.filter(function (k) { return !!params.get(k); }).length;
  /* Truncation honesty (QA 2026-12-11): one page fetches 200 rows
     while the API total for a common word now runs to hundreds or
     thousands (protection 423, moon 3,783). The line used to print
     the API total while the sections below summed to the 200 listed,
     breaking the finish-pass rule that counts sum to what is shown.
     While pages remain unfetched the line names both numbers
     ("200 of 423 results"); the caller pages the remainder in via
     Show more (QA finding 1, Kyle approved 2026-12-12), and once
     the whole set is listed the plain whole-set form returns. */
  var countText = displayTotal > items.length
    ? items.length + " of " + displayTotal + " results"
    : displayTotal + (displayTotal === 1 ? " result" : " results");
  countLine.textContent = countText + (m ? " \u00B7 " + m + (m === 1 ? " filter" : " filters") + " on" : "");
  if (!items.length) {
    var zeroList = el("ul", "card-list");
    zeroList.appendChild(noResultsItem(data, params));
    box.appendChild(zeroList);
    return;
  }
  if (sort !== "relevance") { box.appendChild(flatResultList(items)); return; }
  var key = (params.get("q") || "") + "|" + facetKeys.map(function (k) { return params.get(k) || ""; }).join("|");
  var byVol = {}, volOrder = [];
  items.forEach(function (e) {
    var n = normEntry(e).volume_number;
    if (!byVol[n]) { byVol[n] = []; volOrder.push(n); }
    byVol[n].push(e);
  });
  var state = sectionStateFor(key, normEntry(items[0]).volume_number);
  volOrder.forEach(function (n) {
    /* Other Sources (Part 4): Volume 19 results group under their
       own "Other Sources" header, never a volume numeral, and the
       section carries the distinct visual mark. */
    if (Number(n) === 19) {
      box.appendChild(volumeResultSection("Other Sources", byVol[n], n, state, { other: true }));
      return;
    }
    var label = "Volume " + toRoman(n) + (volTitles && volTitles[n] ? " \u00B7 " + volTitles[n] : "");
    box.appendChild(volumeResultSection(label, byVol[n], n, state));
  });
}
function flatResultList(items) {
  var list = el("ul", "card-list");
  items.forEach(function (e) {
    var li = el("li"); li.appendChild(entryCard(e, { oneLine: true })); list.appendChild(li);
  });
  return list;
}
/* One collapsible volume section of search results (Kyle's ruling,
   2026-12-11). The whole header is the toggle (44px+, aria-expanded,
   chevron state). A collapsed section renders NO rows, so a broad
   search stays light; opening paints the rows in place under the
   header, which never moves because only content below it changes.
   Inside an open section the first 25 rows render, with a
   "Show all N in Volume X" expander past that (this replaces the
   old G1 show-more inside search sections). */
var SEARCH_SECTION_CAP = 25;
function volumeResultSection(label, items, volNum, state, opts) {
  opts = opts || {};
  var sec = el("section", "result-group" + (opts.other ? " result-group-other" : ""));
  var head = el("h2", "result-group-head");
  var hb = el("button", "group-toggle"); hb.type = "button";
  hb.appendChild(el("span", "group-name", label));
  hb.appendChild(el("span", "count-badge", String(items.length)));
  var chev = el("span", "group-chev", "\u25B8");
  hb.appendChild(chev);
  head.appendChild(hb);
  sec.appendChild(head);
  var body = el("div", "result-group-body");
  sec.appendChild(body);
  function isOpen() { return !!state.open[volNum]; }
  function paint() {
    hb.setAttribute("aria-expanded", String(isOpen()));
    chev.textContent = isOpen() ? "\u25BE" : "\u25B8";
    body.innerHTML = "";
    if (!isOpen()) return;
    var showAll = !!state.showAll[volNum];
    var shown = (items.length > SEARCH_SECTION_CAP && !showAll) ? items.slice(0, SEARCH_SECTION_CAP) : items;
    var list = el("ul", "card-list");
    shown.forEach(function (e) {
      var li = el("li"); li.appendChild(entryCard(e, { oneLine: true })); list.appendChild(li);
    });
    body.appendChild(list);
    if (items.length > SEARCH_SECTION_CAP) {
      var sb = el("button", "btn btn-quiet group-show-all", showAll ? "Show fewer" : "Show all " + items.length + " in " + (opts.other ? "Other Sources" : "Volume " + toRoman(volNum)));
      sb.type = "button";
      sb.addEventListener("click", function () {
        if (showAll) delete state.showAll[volNum]; else state.showAll[volNum] = true;
        paint();
      });
      body.appendChild(sb);
    }
  }
  hb.addEventListener("click", function () {
    if (isOpen()) delete state.open[volNum]; else state.open[volNum] = true;
    paint();
  });
  paint();
  return sec;
}
function noResultsItem(data, params) {
  var li = el("li");
  var box = el("div", "card");
  box.appendChild(el("h2", null, "Nothing matched, but the book is still open"));
  box.appendChild(el("p", null, "Try a shorter word, a folk name, or one of these doors instead. There is always another way in."));
  /* The API's zero-result suggestions are {entries, intentions}:
     nearby entries to open, intentions to follow. */
  var sugg = data && data.suggestions;
  var sEntries = sugg ? asArray(sugg.entries) : [];
  var sIntentions = sugg ? asArray(sugg.intentions) : [];
  if (sEntries.length) {
    box.appendChild(el("h3", null, "Nearest entries"));
    var ul = el("ul", "card-list");
    sEntries.forEach(function (e) {
      var li2 = el("li"); li2.appendChild(entryCard(e, { oneLine: true })); ul.appendChild(li2);
    });
    box.appendChild(ul);
  }
  if (sIntentions.length) {
    box.appendChild(el("h3", null, "Intentions close to your words"));
    var row = el("p", "chip-row");
    sIntentions.forEach(function (s) {
      var name = typeof s === "string" ? s : (s.intention || s.name || "");
      if (!name) return;
      var a = el("a", "tag", name + (s.count != null ? " (" + s.count + ")" : ""));
      a.href = "#/intention/" + encodeURIComponent(name);
      row.appendChild(a); row.appendChild(document.createTextNode(" "));
    });
    box.appendChild(row);
  }
  var doors = el("div", "exit-cards");
  var i1 = el("a", "btn", "Browse by intention"); i1.href = "#/intentions";
  var i2 = el("a", "btn", "Browse by volume"); i2.href = "#/browse";
  doors.appendChild(i1); doors.appendChild(i2);
  box.appendChild(doors);
  li.appendChild(box);
  return li;
}
/* ---------- autocomplete (grouped) ---------- */
/* S3: groups Entries / Intentions / Materials with headings whenever a
   group has items; at most 6 shown per group (the frozen API caps its
   groups lower still: 4 entries, 2 intentions, 2 materials). The first
   suggestion is never auto-selected: arrow keys move the highlight,
   Enter with no highlight runs the typed query, and tapping outside
   dismisses the list without touching the input. */
function attachAutocomplete(input, box) {
  var timer = null, seq = 0, active = -1;
  function options() { return Array.prototype.slice.call(box.querySelectorAll("button[role='option']")); }
  function setActive(i) {
    var opts = options();
    active = opts.length ? ((i % opts.length) + opts.length) % opts.length : -1;
    opts.forEach(function (b, j) { b.setAttribute("aria-selected", String(j === active)); });
    if (active >= 0) input.setAttribute("aria-activedescendant", opts[active].id);
    else input.removeAttribute("aria-activedescendant");
  }
  function dismiss() {
    box.hidden = true;
    input.setAttribute("aria-expanded", "false");
    setActive(-1);
  }
  input.addEventListener("input", function () {
    var q = input.value.trim();
    window.clearTimeout(timer);
    if (q.length < 2) { box.innerHTML = ""; dismiss(); return; }
    timer = window.setTimeout(function () {
      var mine = ++seq;
      apiSoft("/api/autocomplete?q=" + encodeURIComponent(q)).then(function (data) {
        if (mine !== seq || !data) return;
        active = -1;
        renderSuggest(box, data, input);
      });
    }, 180);
  });
  input.addEventListener("keydown", function (ev) {
    if (box.hidden) return;
    if (ev.key === "ArrowDown") { ev.preventDefault(); setActive(active + 1); }
    else if (ev.key === "ArrowUp") { ev.preventDefault(); setActive(active - 1); }
    else if (ev.key === "Enter" && active >= 0) {
      ev.preventDefault();
      var opts = options();
      if (opts[active]) opts[active].click();
    } else if (ev.key === "Escape") { dismiss(); }
  });
  input.addEventListener("blur", function () { window.setTimeout(dismiss, 180); });
  document.addEventListener("pointerdown", function (ev) {
    if (box.hidden) return;
    if (ev.target === input || box.contains(ev.target)) return;
    dismiss();
  });
}
function renderSuggest(box, data, input) {
  box.innerHTML = "";
  var groups = [
    { title: "Entries", items: asArray(data.entries || data.results, []) },
    { title: "Intentions", items: asArray(data.intentions, []) },
    { title: "Materials", items: asArray(data.materials, []) }
  ];
  var any = false, n = 0;
  var baseId = (input && input.id ? input.id : "suggest") + "-opt-";
  groups.forEach(function (g) {
    if (!g.items.length) return;
    any = true;
    box.appendChild(el("h3", null, g.title));
    g.items.slice(0, 6).forEach(function (item) {
      var b = el("button"); b.type = "button"; b.setAttribute("role", "option");
      b.id = baseId + (n++);
      b.setAttribute("aria-selected", "false");
      var name = typeof item === "string" ? item : (item.name || item.title || "");
      b.appendChild(el("span", null, name));
      var meta = typeof item === "object" && item ? (item.volume_number != null ? "Volume " + item.volume_number : (item.category || "")) : "";
      if (meta) b.appendChild(el("span", "s-meta", meta));
      b.addEventListener("click", function () {
        box.hidden = true;
        if (input) input.setAttribute("aria-expanded", "false");
        if (g.title === "Entries" && item.id) location.hash = "#/entry/" + escId(item.id);
        else if (g.title === "Intentions") location.hash = "#/intention/" + encodeURIComponent(name);
        else location.hash = "#/search?q=" + encodeURIComponent(name);
      });
      box.appendChild(b);
    });
  });
  box.hidden = !any;
  if (input) input.setAttribute("aria-expanded", String(any));
}

/* ---------- views: intentions and materials ---------- */
/* I1: intentions are grouped by family on the index. The family
   assignment is editorial, not data: a keyword map over the intention
   name, checked in the family order below, with anything unmapped
   falling to Other. Edit INTENTION_FAMILY_KEYS to reassign a family;
   the counts themselves come from /api/intentions. */
var INTENTION_FAMILY_ORDER = ["Protection & Banishing", "Healing", "Love", "Prosperity & Work", "Luck", "Dreams & Divination", "Home & Hearth", "Travel", "Justice", "Other"];
var INTENTION_FAMILY_KEYS = [
  ["Protection & Banishing", /protect|banish|cleans|ward|shield|curse|hex|bind|exorcis|uncross|revers/],
  ["Healing", /heal|health|recover|pain|illness|wellness|soothe/],
  ["Love", /love|romance|attract|desire|passion|friend|reconcil|sweeten/],
  ["Prosperity & Work", /prosper|money|wealth|abundan|success|work|career|business|job|debt|employ/],
  ["Luck", /luck|fortune|chance|gambl/],
  ["Dreams & Divination", /dream|divin|scry|omen|prophe|vision|psychic|intuition|sleep/],
  ["Home & Hearth", /home|hearth|house|family|fertil|garden|ancestor/],
  ["Travel", /travel|journey|road|voyage|passage/],
  ["Justice", /justice|truth|court|legal|law/]
];
function intentionFamily(name) {
  var n = String(name || "").toLowerCase();
  for (var i = 0; i < INTENTION_FAMILY_KEYS.length; i++) {
    if (INTENTION_FAMILY_KEYS[i][1].test(n)) return INTENTION_FAMILY_KEYS[i][0];
  }
  return "Other";
}

function viewIntentions() {
  var root = el("div");
  root.appendChild(el("h1", null, "Start from an intention"));
  root.appendChild(el("p", "measure", "Say what you want the working to do. Each intention gathers the workings, materials, and timing that serve it."));
  /* T-2: intention rows are navigation rows; the first tap acts. */
  root.addEventListener("pointerdown", function (ev) {
    var t = ev.target.closest ? ev.target.closest("[data-nav-row]") : null;
    if (t) ev.preventDefault();
  });
  var filterWrap = el("div", "filter-wrap");
  var filter = el("input", "filter-input");
  filter.type = "search";
  filter.placeholder = "Filter intentions by name";
  filter.setAttribute("aria-label", "Filter intentions by name");
  filterWrap.appendChild(filter);
  root.appendChild(filterWrap);
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Loading intentions..."));
  root.appendChild(wrap);
  setView(root, "Intentions");
  api("/api/intentions").then(function (data) {
    var items = asArray(data, ["intentions", "results"]).map(function (it) {
      if (typeof it === "string") return { name: it, count: null };
      var name = it.intention || it.name || it.title || "";
      return { name: name, count: it.count != null ? it.count : null };
    }).filter(function (it) { return !!it.name; });
    wrap.innerHTML = "";
    if (!items.length) {
      wrap.appendChild(indexBuildingBlock("The intention index is still being built, so no intentions are gathered here yet. The book itself is open: browse it by volume, or search for what you need."));
      return;
    }
    /* I1/I2: families in the fixed order, all expanded, A-Z within a
       family. The count badge counts every entry serving the
       intention, full and catalog combined; this index is the one
       place a combined count is allowed, because the intention page
       breaks the same total out (I3). */
    var byFamily = {};
    items.forEach(function (it) {
      var f = intentionFamily(it.name);
      (byFamily[f] = byFamily[f] || []).push(it);
    });
    var sections = [];
    INTENTION_FAMILY_ORDER.forEach(function (fam) {
      var rows = byFamily[fam];
      if (!rows || !rows.length) return;
      rows.sort(function (a, b) { return a.name.localeCompare(b.name); });
      var sec = el("section", "intention-family");
      sec.appendChild(el("h2", null, fam));
      var ul = el("ul", "row-list");
      rows.forEach(function (it) {
        var li = el("li");
        var a = el("a", "intention-row");
        a.href = "#/intention/" + encodeURIComponent(it.name);
        a.setAttribute("data-nav-row", "");
        a.appendChild(el("span", "row-name", titleCase(it.name)));
        if (it.count != null) a.appendChild(el("span", "count-badge", String(it.count)));
        li.appendChild(a);
        ul.appendChild(li);
        sec._rows = sec._rows || [];
        sec._rows.push({ li: li, name: it.name.toLowerCase() });
      });
      sec.appendChild(ul);
      wrap.appendChild(sec);
      sections.push(sec);
    });
    var zero = el("div", "intention-zero");
    zero.hidden = true;
    var zeroLine = el("p", "empty-note", "");
    zero.appendChild(zeroLine);
    var zeroBtn = el("button", "btn", "Search the whole book instead");
    zeroBtn.type = "button";
    zeroBtn.addEventListener("click", function () {
      location.hash = "#/search?q=" + encodeURIComponent(filter.value.trim());
    });
    zero.appendChild(zeroBtn);
    wrap.appendChild(zero);
    filter.addEventListener("input", function () {
      var q = filter.value.trim().toLowerCase();
      var anyVisible = false;
      sections.forEach(function (sec) {
        var secVisible = false;
        sec._rows.forEach(function (r) {
          var show = !q || r.name.indexOf(q) >= 0;
          r.li.hidden = !show;
          if (show) secVisible = true;
        });
        sec.hidden = !secVisible;
        if (secVisible) anyVisible = true;
      });
      zero.hidden = anyVisible;
      if (!anyVisible) zeroLine.textContent = "No intentions match '" + filter.value.trim() + "'.";
    });
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("Intentions could not be loaded", err, "#/intentions")); });
}

/* I3: the intention page is a curated index, not a search dump. Its
   entries come from /api/search with the intention filter and the
   server's connected sort, so full entries arrive in degree order
   (the frozen summary payload carries no degree field of its own);
   catalog entries are then re-sorted A-Z behind them. Merged
   (duplicate) entries are filtered out, as everywhere in the book. */
var INTENTION_SECTIONS = [
  { label: "Workings", volumes: [16] },
  { label: "Formulas", volumes: [17] },
  { label: "Plants", volumes: [3] },
  { label: "Crystals & Minerals", volumes: [4] },
  { label: "Colors & Timing", volumes: [6, 7, 11] },
  { label: "Deities & Spirits", volumes: [2, 18] },
  { label: "Other materials", volumes: null }
];
function viewIntention(name) {
  var root = el("div");
  root.appendChild(el("h1", null, titleCase(name)));
  var countsLine = el("p", "intention-counts", "");
  root.appendChild(countsLine);
  root.appendChild(el("p", "measure", "Everything in the book that serves " + name + "."));
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Gathering what serves this intention..."));
  root.appendChild(wrap);
  setView(root, "Intention: " + titleCase(name));
  var collected = [];
  function page(offset) {
    var p = new URLSearchParams();
    p.set("intention", name); p.set("sort", "connected"); p.set("limit", "200"); p.set("offset", String(offset));
    return api("/api/search?" + p.toString()).then(function (d) {
      var rows = asArray(d, ["results"]);
      collected = collected.concat(rows);
      if (rows.length === 200 && collected.length < (d.total || 0)) return page(offset + 200);
      return collected;
    });
  }
  page(0).then(function (rows) {
    /* Part 4: intention pages are a core-book derivation, so Other
       Sources entries are excluded here (they keep their own area);
       the header counts below derive from this same filtered set. */
    var entries = rows.map(normEntry).filter(function (e) { return e && e.status !== "duplicate" && !isOtherSources(e); });
    var full = entries.filter(function (e) { return e.status === "built"; });
    var catalog = entries.filter(function (e) { return e.status === "catalog"; });
    function noun(n, sing, plur) { return n + " " + (n === 1 ? sing : plur); }
    countsLine.textContent = noun(full.length, "full entry", "full entries") + " \u00B7 " + noun(catalog.length, "catalog entry", "catalog entries");
    wrap.innerHTML = "";
    if (!entries.length) {
      wrap.appendChild(el("p", "empty-note", "No entries serve this intention yet."));
      var sb = el("button", "btn", "Search the whole book instead"); sb.type = "button";
      sb.addEventListener("click", function () { location.hash = "#/search?q=" + encodeURIComponent(name); });
      wrap.appendChild(sb);
      return;
    }
    var claimed = {};
    INTENTION_SECTIONS.forEach(function (secDef) {
      var inSection = entries.filter(function (e) {
        if (claimed[e.id]) return false;
        var hit = secDef.volumes ? secDef.volumes.indexOf(e.volume_number) >= 0 : true;
        if (hit) claimed[e.id] = true;
        return hit;
      });
      if (!inSection.length) return;
      var fullFirst = inSection.filter(function (e) { return e.status === "built"; });
      var catAZ = inSection.filter(function (e) { return e.status !== "built"; })
        .sort(function (a, b) { return a.name.localeCompare(b.name); });
      var ordered = fullFirst.concat(catAZ);
      var sec = el("section", "intention-section");
      var head = el("h2", "section-head");
      head.appendChild(el("span", null, secDef.label));
      head.appendChild(el("span", "count-badge", String(ordered.length)));
      sec.appendChild(head);
      sec.appendChild(g1List(ordered, function (e) {
        var card = entryCard(e, { oneLine: true });
        var a = card.querySelector("a[data-preview]");
        if (a) a.href = "#/entry/" + escId(e.id) + "?via=intention:" + encodeURIComponent(name);
        return card;
      }, "Show all " + ordered.length));
      wrap.appendChild(sec);
    });
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("This intention could not be loaded", err, "#/intention/" + encodeURIComponent(name))); });
}
/* M1: the Materials door is a class picker. Class membership is
   derived, and the derivation is documented here because the frozen
   payloads carry no material-class field:
     Herb          = Volume III entries (plants)
     Stone         = Volume IV entries whose category does not say metal
     Color & Candle = Volume VI entries
     Day           = the facets payload's day values, when it carries any
     Moon Phase    = the facets payload's moon values, when it carries any
     Food & Kitchen = Volume XVII entries in food or kitchen categories
                      (category text matching tea, brew, food, kitchen,
                      cook, feast, or honey), plus Volume III edibles if
                      a category ever types them (none do today)
     Metal         = Volume IV entries whose category says metal
     Animal        = Volume IX entries
     Symbol        = Volume XII entries
   A class renders only when it has items in the data (M4: an empty
   class state cannot occur). Volume lists are fetched whole (paged
   at the API's 200 cap) and cached per volume, so a tile's count is
   exactly the length of the list it opens; merged (duplicate)
   entries are filtered out, as everywhere in the book. */
var MATERIAL_CLASSES = [
  { key: "herb", label: "Herb", volume: 3 },
  { key: "stone", label: "Stone", volume: 4, excludeCategory: /metal/i },
  { key: "color-candle", label: "Color & Candle", volume: 6 },
  { key: "day", label: "Day", facetKeys: ["days", "weekdays"] },
  { key: "moon-phase", label: "Moon Phase", facetKeys: ["moon_phases", "moons", "moonPhases"] },
  { key: "food-kitchen", label: "Food & Kitchen", volume: 17, category: /tea|brew|food|kitchen|cook|feast|honey/i },
  { key: "metal", label: "Metal", volume: 4, category: /metal/i },
  { key: "animal", label: "Animal", volume: 9 },
  { key: "symbol", label: "Symbol", volume: 12 }
];
function materialClass(key) {
  return MATERIAL_CLASSES.filter(function (c) { return c.key === key; })[0] || null;
}
var volumeEntriesCache = {};
function fetchVolumeEntries(vol) {
  if (volumeEntriesCache[vol]) return volumeEntriesCache[vol];
  var collected = [];
  function page(offset) {
    var p = new URLSearchParams();
    p.set("volume", String(vol)); p.set("sort", "az"); p.set("limit", "200"); p.set("offset", String(offset));
    return api("/api/search?" + p.toString()).then(function (d) {
      var rows = asArray(d, ["results"]);
      collected = collected.concat(rows);
      if (rows.length === 200 && collected.length < (d.total || 0)) return page(offset + 200);
      return collected.map(normEntry).filter(function (e) { return e && e.status !== "duplicate"; });
    });
  }
  volumeEntriesCache[vol] = page(0);
  return volumeEntriesCache[vol];
}
function classEntries(cls) {
  return fetchVolumeEntries(cls.volume).then(function (entries) {
    return entries.filter(function (e) {
      /* Part 4: material classes are core-book derivations; Other
         Sources entries never join them. (Classes key on core
         volumes, so this is a belt-and-braces guard.) */
      if (isOtherSources(e)) return false;
      if (cls.category) return cls.category.test(e.category || "");
      if (cls.excludeCategory) return !cls.excludeCategory.test(e.category || "");
      return true;
    });
  });
}
function facetValues(f, keys) {
  if (!f) return [];
  for (var i = 0; i < keys.length; i++) {
    var v = f[keys[i]];
    if (Array.isArray(v) && v.length) {
      return v.map(function (item) {
        if (typeof item === "string") return { value: item, count: null };
        return { value: item.value || item.name || "", count: item.count != null ? item.count : null };
      }).filter(function (x) { return !!x.value; });
    }
  }
  return [];
}

function viewMaterials(classKey) {
  if (classKey) return viewMaterialClass(classKey);
  var root = el("div");
  root.appendChild(el("h1", null, "Start from a material"));
  root.appendChild(el("p", "measure", "Begin with what is in your hands. Pick a kind of material, then the thing itself, and see what it is used in."));
  root.addEventListener("pointerdown", function (ev) {
    var t = ev.target.closest ? ev.target.closest("[data-nav-row]") : null;
    if (t) ev.preventDefault();
  });
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Gathering materials..."));
  root.appendChild(wrap);
  setView(root, "Materials");
  var jobs = MATERIAL_CLASSES.map(function (cls) {
    if (cls.facetKeys) {
      return apiSoft("/api/facets").then(function (f) {
        var vals = facetValues(f, cls.facetKeys);
        return vals.length ? { cls: cls, count: vals.length, values: vals } : null;
      });
    }
    return classEntries(cls).then(function (entries) {
      return entries.length ? { cls: cls, count: entries.length } : null;
    }).catch(function () { return null; });
  });
  Promise.all(jobs).then(function (found) {
    var present = found.filter(Boolean);
    wrap.innerHTML = "";
    if (!present.length) {
      wrap.appendChild(indexBuildingBlock("The material index is still being built, so nothing is gathered here yet. The book itself is open: browse it by volume, or search for the name of what you have."));
      return;
    }
    var grid = el("div", "material-tiles");
    present.forEach(function (p) {
      var a = el("a", "material-tile");
      a.href = "#/materials/" + p.cls.key;
      a.setAttribute("data-nav-row", "");
      a.appendChild(el("span", "material-tile-name", p.cls.label));
      a.appendChild(el("span", "material-tile-count", p.count + (p.count === 1 ? " item" : " items")));
      grid.appendChild(a);
    });
    wrap.appendChild(grid);
  });
}

function viewMaterialClass(classKey) {
  var cls = materialClass(classKey);
  var root = el("div");
  var back = el("a", "btn btn-quiet", "All material classes");
  back.href = "#/materials";
  root.appendChild(back);
  root.appendChild(el("h1", null, cls ? cls.label : "Materials"));
  root.addEventListener("pointerdown", function (ev) {
    var t = ev.target.closest ? ev.target.closest("[data-nav-row]") : null;
    if (t) ev.preventDefault();
  });
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Gathering..."));
  root.appendChild(wrap);
  setView(root, cls ? cls.label + " materials" : "Materials");
  if (!cls) {
    wrap.innerHTML = "";
    wrap.appendChild(el("p", "empty-note", "That kind of material is not in the book."));
    return;
  }
  if (cls.facetKeys) {
    /* Facet-value classes (Day, Moon Phase): the list is the facet
       values themselves. The frozen search has no day or moon facet
       parameter, so a value opens a text search for that value;
       that is the filtered search the frozen API can honestly run. */
    apiSoft("/api/facets").then(function (f) {
      var vals = facetValues(f, cls.facetKeys);
      wrap.innerHTML = "";
      if (!vals.length) { wrap.appendChild(el("p", "empty-note", "Nothing is gathered here yet.")); return; }
      var ul = el("ul", "row-list");
      vals.forEach(function (v) {
        var li = el("li");
        var a = el("a", "material-row");
        a.href = "#/search?q=" + encodeURIComponent(v.value);
        a.setAttribute("data-nav-row", "");
        a.appendChild(el("span", "row-name", v.value));
        if (v.count != null) a.appendChild(el("span", "count-badge", String(v.count)));
        li.appendChild(a);
        ul.appendChild(li);
      });
      wrap.appendChild(ul);
    });
    return;
  }
  classEntries(cls).then(function (entries) {
    wrap.innerHTML = "";
    if (!entries.length) {
      wrap.appendChild(el("p", "empty-note", "Nothing is gathered here yet."));
      return;
    }
    /* M2: the class list is A-Z. The use-count badge ("in N
       workings") is omitted: the frozen list payload (entrySummary)
       carries no edges, and the brief forbids fetching per item to
       invent it. Zero-use rows therefore read exactly like used
       ones, which the same rule blesses. */
    var sorted = entries.slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    var ul = el("ul", "row-list");
    sorted.forEach(function (e) {
      var li = el("li");
      var a = el("a", "material-row");
      a.href = "#/entry/" + escId(e.id) + "?from=materials";
      a.setAttribute("data-nav-row", "");
      a.appendChild(el("span", "row-name", e.name));
      if (e.status === "built") a.appendChild(el("span", "pill pill-built pill-small", "Full entry"));
      else if (e.status === "catalog") a.appendChild(el("span", "pill pill-catalog pill-small", "Catalog entry"));
      li.appendChild(a);
      ul.appendChild(li);
    });
    wrap.appendChild(ul);
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("This material class could not be loaded", err, "#/materials/" + classKey)); });
}

/* ---------- views: connections map (route stays #/atlas/) ---------- */
/* Addendum 2 governs this view. The user-facing name is Connections
   map; the word Atlas survives only in the route and in code. One
   neighbourhood model feeds both the List and the Map form, so the
   two forms always hold the same entries (A4 parity). The graph API
   is frozen: GET /api/entries/:id/graph?depth=1 returns center,
   nodes (each with degree and hub), edges (source/target), and a
   ranked overflow list past its 50-node cap. Branch expansion (A3)
   takes the route the frozen API supports: one depth-1 graph request
   centred on the branch entry, merged into the model. There is no
   global depth toggle any more; depth 2 exists only as expanded
   branches, and branches expand one level past the seed's direct
   neighbours, mirroring the API's own depth cap. */

var CMAP_QUADRANTS = ["rulers", "correspondences", "uses", "ingredients", "mentioned"];
var CMAP_QUADRANT_LABEL = {
  rulers: "Ruled by and governs",
  correspondences: "Corresponds to",
  uses: "Used in",
  ingredients: "Ingredient of",
  mentioned: "Mentioned in"
};
var CMAP_CAP = 50;      /* rendered pills, center and overflow pills included (A2) */
var CMAP_QUAD_CAP = 12; /* pills per quadrant before its overflow pill (A2) */
var CMAP_ZOOMS = [0.7, 0.85, 1, 1.2, 1.45];
var CMAP_FORM_KEY = "bos-cmap-form";    /* last form used, any seed (A1) */
var CMAP_STATE_KEY = "bos-cmap-states"; /* per-seed session state (A8) */

function cmapGroupKey(type, dir) { return (type || "see_also") + "|" + (dir || "out"); }
/* Mentioned in is the backlink group: incoming see_also edges, where
   another entry points back at this one as a cross-reference. It is
   the one group that starts OFF (A1). In this view its heading reads
   "Mentioned in"; the grouping itself (partition and order) is
   exactly the entry page's, via connGroupRank and edgeVerb. */
function cmapIsMentioned(key) { return key === "see_also|in"; }
function cmapChipLabel(key) {
  if (cmapIsMentioned(key)) return "Mentioned in";
  var p = key.split("|");
  return edgeVerb(p[0], p[1]);
}
function cmapGroupHeading(key) {
  if (cmapIsMentioned(key)) return "Mentioned in";
  var p = key.split("|");
  return edgeVerb(p[0], p[1]) + (p[1] === "in" ? " (links here)" : "");
}
/* Quadrants (A2): rulers above, correspondences right, uses below,
   ingredients left. Mentioned in pills, when that filter is on, sit
   in a fifth arc in the bottom-left cell (A2 allows a fifth arc or
   row; bottom-left keeps the four primary quadrants on their
   compass points). */
function cmapQuadrantFor(type, dir) {
  if (type === "governs") return "rulers";
  if (type === "ingredient_of") return "ingredients";
  if (type === "used_in") return "uses";
  if (type === "see_also" && dir === "in") return "mentioned";
  return "correspondences";
}
function cmapQuadrantOfKey(key) {
  var p = key.split("|");
  return cmapQuadrantFor(p[0], p[1]);
}
function cmapSortKeys(keys) {
  return keys.slice().sort(function (a, b) {
    var pa = a.split("|"), pb = b.split("|");
    var d = connGroupRank(pa[0], pa[1]) - connGroupRank(pb[0], pb[1]);
    if (d) return d;
    return a < b ? -1 : 1;
  });
}

/* ----- neighbourhood model ----- */
function cmapNode(raw) {
  var n = normEntry(raw) || {};
  return {
    id: String(n.id || (raw && raw.id) || ""),
    name: n.name || String((raw && raw.id) || "Entry"),
    summary: n.summary || "",
    volume_number: n.volume_number != null ? n.volume_number : null,
    corpus: n.corpus || null,
    status: n.status || "",
    degree: raw && raw.degree != null ? raw.degree : null,
    hub: !!(raw && raw.hub)
  };
}
function cmapEmptyModel(centerId) {
  return {
    centerId: String(centerId),
    nodes: {}, parent: {}, depth: {}, treeKey: {}, treeContext: {},
    order: [], edges: [], edgeKeys: {},
    overflow: [], overflowIds: {}, unlistedOverflow: 0
  };
}
function cmapRegisterNode(m, raw, parentId) {
  var n = cmapNode(raw);
  if (!n.id) return null;
  if (m.nodes[n.id]) {
    if (raw && raw.degree != null) m.nodes[n.id].degree = raw.degree;
    if (raw && raw.hub != null) m.nodes[n.id].hub = !!raw.hub;
    return m.nodes[n.id];
  }
  m.nodes[n.id] = n;
  m.order.push(n.id);
  if (n.id === m.centerId) {
    m.depth[n.id] = 0;
    m.parent[n.id] = null;
  } else {
    var pd = parentId != null ? m.depth[String(parentId)] : null;
    m.depth[n.id] = (pd != null ? pd : 0) + 1;
    m.parent[n.id] = parentId != null ? String(parentId) : null;
  }
  if (m.overflowIds[n.id]) {
    /* Reached through a branch after all: it leaves the overflow. */
    delete m.overflowIds[n.id];
    m.overflow = m.overflow.filter(function (o) { return o.id !== n.id; });
  }
  return n;
}
function cmapAddEdge(m, source, target, type, context) {
  var a = String(source), b = String(target);
  if (a === b || !m.nodes[a] || !m.nodes[b]) return;
  var ek = a + "|" + b + "|" + type;
  if (m.edgeKeys[ek]) return;
  m.edgeKeys[ek] = true;
  /* The group key reads from the shallower endpoint (the parent
     side): the edge is "out" when it points away from that side,
     "in" when it points into it. A tie (a cross edge between two
     depth-1 nodes) reads from the source side. The child is the
     deeper endpoint, the neighbour this edge accounts for. */
  var da = m.depth[a] != null ? m.depth[a] : 99;
  var db = m.depth[b] != null ? m.depth[b] : 99;
  m.edges.push({
    a: a, b: b, type: type, context: context || "",
    key: cmapGroupKey(type, da <= db ? "out" : "in"),
    child: da <= db ? b : a
  });
}
function cmapIngest(m, data, parentId, isBase) {
  parentId = String(parentId);
  var rawEdges = asArray(data && data.edges, ["edges"]).map(function (ed) {
    return {
      source: String(ed.source_entry_id || ed.source_id || ed.source || ""),
      target: String(ed.target_entry_id || ed.target_id || ed.target || ""),
      type: ed.relationship_type || ed.type || "see_also",
      context: ed.context || ""
    };
  });
  if (data && data.center && typeof data.center === "object") cmapRegisterNode(m, data.center, parentId);
  asArray(data && data.nodes, ["nodes"]).forEach(function (rn) { cmapRegisterNode(m, rn, parentId); });
  /* Tree links: a new node's tree edge is its direct edge to the node
     this response is centred on. */
  rawEdges.forEach(function (e) {
    var other = e.source === parentId ? e.target : (e.target === parentId ? e.source : null);
    if (other && m.parent[other] === parentId && !m.treeKey[other]) {
      m.treeKey[other] = cmapGroupKey(e.type, e.source === parentId ? "out" : "in");
      m.treeContext[other] = e.context || "";
    }
  });
  Object.keys(m.nodes).forEach(function (nid) {
    if (nid !== m.centerId && m.parent[nid] === parentId && !m.treeKey[nid]) {
      m.treeKey[nid] = cmapGroupKey("see_also", "out");
      m.treeContext[nid] = "";
    }
  });
  rawEdges.forEach(function (e) { cmapAddEdge(m, e.source, e.target, e.type, e.context); });
  var ov = asArray(data && data.overflow, ["overflow"]);
  ov.forEach(function (o) {
    if (!o || o.id == null) return;
    var oid = String(o.id);
    if (m.nodes[oid] || m.overflowIds[oid]) return;
    m.overflowIds[oid] = true;
    m.overflow.push({ id: oid, name: o.name || oid, degree: o.degree != null ? o.degree : null });
  });
  if (isBase && data && data.overflow_count != null) {
    m.unlistedOverflow = Math.max(0, data.overflow_count - ov.length);
  }
}

/* ----- structural pass: grouping and the pill budget ----- */
function cmapPriority(m, a, b) {
  var da = m.depth[a] || 0, db = m.depth[b] || 0;
  if (da !== db) return da - db;
  var qa = CMAP_QUADRANTS.indexOf(cmapQuadrantOfKey(m.treeKey[a] || "see_also|out"));
  var qb = CMAP_QUADRANTS.indexOf(cmapQuadrantOfKey(m.treeKey[b] || "see_also|out"));
  if (qa !== qb) return qa - qb;
  var ga = m.nodes[a].degree || 0, gb = m.nodes[b].degree || 0;
  if (ga !== gb) return gb - ga;
  var na = m.nodes[a].name, nb = m.nodes[b].name;
  if (na !== nb) return na < nb ? -1 : 1;
  return a < b ? -1 : 1;
}
function cmapStructural(m) {
  /* Deterministic pass over the full model (filters are a view lens
     applied afterwards): every neighbour is either grouped under its
     tree-edge group or sits in the overflow. The pill budget counts
     the center, one pill per grouped neighbour up to each quadrant's
     cap, one overflow pill per over-cap quadrant, and the global
     overflow pill, against CMAP_CAP (A2). Quadrant sizes here are
     unfiltered, the largest case, so the cap holds in every filter
     state. Lowest-priority subtrees are cut to the overflow until
     the budget fits. */
  var ids = Object.keys(m.nodes).filter(function (nid) { return nid !== m.centerId; });
  ids.sort(function (a, b) { return cmapPriority(m, a, b); });
  var grouped = {};
  var cut = [];
  var alive = {};
  alive[m.centerId] = true;
  ids.forEach(function (nid) {
    var p = m.parent[nid];
    if (p !== m.centerId && !alive[p]) { cut.push(nid); return; }
    alive[nid] = true;
    grouped[nid] = cmapQuadrantOfKey(m.treeKey[nid] || "see_also|out");
  });
  function pillTotal() {
    var qc = {};
    Object.keys(grouped).forEach(function (nid) { var q = grouped[nid]; qc[q] = (qc[q] || 0) + 1; });
    var pills = 1, quadPills = 0;
    Object.keys(qc).forEach(function (q) {
      pills += Math.min(CMAP_QUAD_CAP, qc[q]);
      if (qc[q] > CMAP_QUAD_CAP) quadPills += 1;
    });
    var overflowAny = cut.length > 0 || m.overflow.length > 0 || m.unlistedOverflow > 0;
    return pills + quadPills + (overflowAny ? 1 : 0);
  }
  var guard = 0;
  while (pillTotal() > CMAP_CAP && guard++ < 1000) {
    var victim = null;
    for (var i = ids.length - 1; i >= 0; i--) { if (grouped[ids[i]]) { victim = ids[i]; break; } }
    if (!victim) break;
    ids.forEach(function (nid) {
      if (!grouped[nid]) return;
      var cur = nid, isDesc = false;
      while (cur && cur !== m.centerId) { if (cur === victim) { isDesc = true; break; } cur = m.parent[cur]; }
      if (isDesc) { delete grouped[nid]; cut.push(nid); }
    });
  }
  var overflowList = m.overflow.slice();
  cut.forEach(function (nid) {
    var n = m.nodes[nid];
    overflowList.push({ id: nid, name: n.name, degree: n.degree });
  });
  overflowList.sort(function (a, b) {
    var ga = a.degree || 0, gb = b.degree || 0;
    if (ga !== gb) return gb - ga;
    return a.name < b.name ? -1 : 1;
  });
  return { grouped: grouped, overflow: overflowList, overflowTotal: overflowList.length + m.unlistedOverflow };
}
function cmapVisibleIds(m, structural, off) {
  /* A neighbour shows when its own group is on and every ancestor up
     to the center shows too. m.order is topological (a parent is
     always ingested before its children). */
  var vis = {};
  m.order.forEach(function (nid) {
    if (nid === m.centerId || !structural.grouped[nid]) return;
    var p = m.parent[nid];
    var parentVis = p === m.centerId || !!vis[p];
    vis[nid] = parentVis && !off[m.treeKey[nid]];
  });
  return vis;
}
function cmapGroupCounts(m, structural) {
  /* Chip counts (A5): edges of each group whose neighbour endpoint
     is grouped in the current neighbourhood model. Recomputed on
     every render, so branch expansions update them. */
  var counts = {};
  m.edges.forEach(function (e) {
    if (!structural.grouped[e.child]) return;
    counts[e.key] = (counts[e.key] || 0) + 1;
  });
  return counts;
}

/* ----- per-seed session state (A8) ----- */
function cmapLoadStates() {
  try { return JSON.parse(sessionStorage.getItem(CMAP_STATE_KEY) || "{}") || {}; } catch (e) { return {}; }
}
function cmapSaveState(seedId, st) {
  try {
    var all = cmapLoadStates();
    all[seedId] = { form: st.form, off: st.off.slice(), expanded: st.expanded.slice() };
    sessionStorage.setItem(CMAP_STATE_KEY, JSON.stringify(all));
  } catch (e) { /* session state is a nicety; never break the view for it */ }
}

function viewAtlas(id, params) {
  var seedId = String(id);
  var root = el("div");
  var bc = el("nav", "breadcrumb");
  var back = el("a", null, "Back to the entry");
  back.href = "#/entry/" + escId(seedId);
  bc.appendChild(back);
  root.appendChild(bc);
  root.appendChild(el("h1", null, "Connections map"));
  var countLine = el("p", "cmap-count", "");
  root.appendChild(countLine);
  root.appendChild(el("p", "measure", "Only this entry and the entries it connects to. The whole book is never drawn at once, because at that size the picture stops being readable."));
  var trail = trailStrip();
  if (trail) root.appendChild(trail);
  var tools = el("div", "cmap-tools");
  var seg = el("div", "segmented");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "List or map view");
  var segList = el("button", null, "List"); segList.type = "button";
  var segMap = el("button", null, "Map"); segMap.type = "button";
  seg.appendChild(segList); seg.appendChild(segMap);
  tools.appendChild(seg);
  var chipsRow = el("div", "cmap-chips");
  tools.appendChild(chipsRow);
  root.appendChild(tools);
  var content = el("div", "cmap-content");
  var status = el("p", "loading", "Gathering the connections...");
  content.appendChild(status);
  root.appendChild(content);
  setView(root, "Connections map");

  var saved = cmapLoadStates()[seedId] || null;
  var state = {
    form: saved ? saved.form : null, /* decided after load when null (A1, A7) */
    off: saved ? saved.off.slice() : ["see_also|in"], /* A1 defaults */
    expanded: saved ? saved.expanded.slice() : [],
    quad: null,     /* transient: list filtered to one quadrant (A2) */
    hubView: null,  /* transient: a hub's own neighbourhood as a list (A3) */
    zoom: 2,        /* index into CMAP_ZOOMS; 1 is the middle value */
    newIds: {}      /* pills added by the latest expansion (A10 fade) */
  };
  var baseData = null;
  var model = null;

  function persistForm() {
    try { localStorage.setItem(CMAP_FORM_KEY, state.form); } catch (e) {}
  }
  function rebuild() {
    model = cmapEmptyModel(seedId);
    var centerRaw = (baseData && baseData.center && typeof baseData.center === "object")
      ? baseData.center : { id: seedId, name: seedId };
    cmapRegisterNode(model, centerRaw, seedId);
    cmapIngest(model, baseData, seedId, true);
    var wanted = state.expanded.slice();
    state.expanded = [];
    var chain = Promise.resolve();
    wanted.forEach(function (bid) {
      chain = chain.then(function () {
        var node = model.nodes[bid];
        if (!node || node.hub) return null;
        return api("/api/entries/" + escId(bid) + "/graph?depth=1").then(function (bd) {
          cmapIngest(model, bd, bid, false);
          state.expanded.push(bid);
        }).catch(function () { /* that branch stays collapsed */ });
      });
    });
    return chain;
  }

  api("/api/entries/" + escId(seedId) + "/graph?depth=1").then(function (data) {
    baseData = data;
    return rebuild();
  }).then(function () {
    if (!state.form) {
      /* A1: the last form used for any seed wins; A7: with 1 to 3
         neighbours the List is the forced default on a fresh visit,
         whatever the remembered preference says. A per-seed state
         restored from this session (A8) outranks both. */
      var neighbours = Object.keys(model.nodes).length - 1 + model.overflow.length + model.unlistedOverflow;
      var remembered = null;
      try { remembered = localStorage.getItem(CMAP_FORM_KEY); } catch (e) {}
      state.form = neighbours <= 3 ? "list" : (remembered === "map" ? "map" : "list");
    }
    render();
  }).catch(function (err) {
    status.replaceWith(errorBox("The connections map could not be drawn", err, "#/atlas/" + escId(seedId)));
  });

  segList.addEventListener("click", function () {
    if (!model || state.hubView) return;
    if (state.form !== "list") { state.form = "list"; persistForm(); cmapSaveState(seedId, state); render(); }
  });
  segMap.addEventListener("click", function () {
    if (!model) return;
    state.hubView = null;
    if (state.form !== "map") { state.form = "map"; persistForm(); cmapSaveState(seedId, state); }
    render();
  });

  function chipFor(key, count, groupKeys) {
    var chip = el("button", "cmap-chip");
    chip.type = "button";
    var isOff = state.off.indexOf(key) >= 0;
    chip.setAttribute("aria-pressed", String(!isOff));
    chip.appendChild(el("span", null, cmapChipLabel(key)));
    chip.appendChild(el("span", "cmap-chip-count", String(count)));
    chip.addEventListener("click", function () {
      if (isOff) {
        state.off = state.off.filter(function (k) { return k !== key; });
      } else {
        var remaining = groupKeys.filter(function (k) { return k !== key && state.off.indexOf(k) < 0; });
        if (!remaining.length) {
          /* A5: the last ON type cannot be turned off. Everything
             re-enables except Mentioned in; if Mentioned in is the
             only group there is, it simply stays on. */
          var nonMentioned = groupKeys.filter(function (k) { return !cmapIsMentioned(k); });
          state.off = nonMentioned.length ? groupKeys.filter(function (k) { return cmapIsMentioned(k); }) : [];
          toast("At least one connection type stays on");
        } else {
          state.off.push(key);
        }
      }
      cmapSaveState(seedId, state);
      render();
    });
    return chip;
  }

  function render() {
    if (!model) return;
    var structural = cmapStructural(model);
    var counts = cmapGroupCounts(model, structural);
    var groupKeys = cmapSortKeys(Object.keys(counts));
    var center = model.nodes[seedId];
    var totalNeighbours = Object.keys(model.nodes).length - 1 + model.overflow.length + model.unlistedOverflow;
    countLine.textContent = (center ? center.name : seedId) + " \u00B7 " + totalNeighbours + " connections";
    var effForm = state.hubView ? "list" : state.form;
    segList.setAttribute("aria-pressed", String(effForm === "list"));
    segMap.setAttribute("aria-pressed", String(effForm === "map"));
    chipsRow.innerHTML = "";
    if (!state.hubView) groupKeys.forEach(function (key) { chipsRow.appendChild(chipFor(key, counts[key], groupKeys)); });
    content.innerHTML = "";
    if (state.hubView) { renderHubView(); return; }
    var off = {};
    state.off.forEach(function (k) { off[k] = true; });
    var vis = cmapVisibleIds(model, structural, off);
    if (state.form === "map") renderMap(structural, vis);
    else renderListInto(content, model, structural, vis, {
      memPrefix: "cmap:" + seedId, quad: state.quad, overflow: true,
      modelEmpty: !groupKeys.length && !structural.overflow.length,
      onClearQuad: function () { state.quad = null; render(); }
    });
  }

  /* ----- list form ----- */
  function renderListInto(container, m, structural, vis, opts) {
    var groups = {};
    m.order.forEach(function (nid) {
      if (nid === m.centerId || !vis[nid]) return;
      var key = m.treeKey[nid] || "see_also|out";
      if (opts.quad && cmapQuadrantOfKey(key) !== opts.quad) return;
      (groups[key] = groups[key] || []).push(nid);
    });
    var keys = cmapSortKeys(Object.keys(groups));
    if (opts.quad) {
      var notice = el("div", "cmap-notice");
      notice.appendChild(el("span", null, "Showing the " + CMAP_QUADRANT_LABEL[opts.quad] + " group from the map."));
      var clear = el("button", "btn btn-small", "Show all groups");
      clear.type = "button";
      clear.addEventListener("click", opts.onClearQuad);
      notice.appendChild(clear);
      container.appendChild(notice);
    }
    /* While a quadrant filter is active the list is only that verb
       group (A2), so the overflow group waits for the unfiltered
       list. */
    var showOverflow = opts.overflow && !opts.quad && structural.overflow.length;
    if (!keys.length && !showOverflow) {
      var line = opts.quad ? "No connections in this group."
        : (opts.modelEmpty ? "No connections recorded yet." : "Nothing to show with the current filters.");
      container.appendChild(el("p", "empty-note", line));
    }
    keys.forEach(function (key) { container.appendChild(listGroup(m, key, groups[key], opts)); });
    if (showOverflow) container.appendChild(overflowGroup(structural, opts));
  }
  function listGroup(m, key, ids, opts) {
    var g = el("div", "conn-group");
    g.appendChild(el("h3", null, cmapGroupHeading(key)));
    var ul = el("ul");
    /* G1 collapse law, remembered per seed and group for the
       session, exactly as on the entry page. */
    var memKey = opts.memPrefix + "|" + key;
    var expanded = !!connExpandMemory[memKey];
    var dir = key.split("|")[1];
    ids.forEach(function (nid, idx) {
      var node = m.nodes[nid];
      var li = el("li", "conn-row");
      if (idx >= 6 && !expanded) li.hidden = true;
      var nameLink = el("a", "entry-link", node.name);
      nameLink.href = "#/entry/" + escId(nid);
      nameLink.setAttribute("data-nav-row", "");
      li.appendChild(nameLink);
      if (node.status === "catalog") li.appendChild(el("span", "pill pill-catalog pill-small", "Catalog entry"));
      var nbTag = boundaryTagFor(m.nodes[m.centerId], node);
      if (nbTag) li.appendChild(el("span", "pill pill-other pill-small", nbTag));
      if (node.hub) li.appendChild(el("span", "claim-note", " \u00B7 " + (node.degree != null ? node.degree : "many") + " connections"));
      var pv = el("button", "btn btn-small conn-preview", "Preview");
      pv.type = "button";
      pv.addEventListener("click", function () {
        openPreview(nid, pv, { verb: edgeVerb(key.split("|")[0], dir), context: ctx || "", dir: dir });
      });
      li.appendChild(pv);
      if (node.summary) li.appendChild(mdContextP(node.summary));
      var ctx = m.treeContext[nid] || "";
      if (!ctx && (m.depth[nid] || 0) > 1 && m.parent[nid] && m.nodes[m.parent[nid]]) {
        ctx = "Via " + m.nodes[m.parent[nid]].name;
      }
      if (ctx) {
        if (dir === "in" && ctx.length > 140) li.appendChild(el("p", "conn-context", mdPlain(ctx.slice(0, 140).replace(/\s+$/, "")) + "\u2026"));
        else li.appendChild(mdContextP(ctx));
      }
      ul.appendChild(li);
    });
    g.appendChild(ul);
    if (ids.length > 6) {
      var moreBtn = el("button", "btn btn-small", expanded ? "Show fewer" : "Show all " + ids.length);
      moreBtn.type = "button";
      moreBtn.setAttribute("aria-expanded", String(expanded));
      moreBtn.addEventListener("click", function () {
        expanded = !expanded;
        connExpandMemory[memKey] = expanded;
        ul.querySelectorAll("li").forEach(function (li, i) { li.hidden = !expanded && i >= 6; });
        moreBtn.textContent = expanded ? "Show fewer" : "Show all " + ids.length;
        moreBtn.setAttribute("aria-expanded", String(expanded));
      });
      g.appendChild(moreBtn);
    }
    return g;
  }
  function overflowGroup(structural, opts) {
    var g = el("div", "conn-group");
    g.id = "cmap-more";
    g.appendChild(el("h3", null, "More connections"));
    if (structural.overflowTotal > structural.overflow.length) {
      g.appendChild(el("p", "claim-note", "The most connected " + structural.overflow.length + " of " + structural.overflowTotal + " are listed here."));
    }
    var ul = el("ul");
    var memKey = opts.memPrefix + "|overflow";
    var expanded = !!connExpandMemory[memKey];
    structural.overflow.forEach(function (o, idx) {
      var li = el("li");
      if (idx >= 6 && !expanded) li.hidden = true;
      li.appendChild(entryLinkBtn({ id: o.id, name: o.name || o.id }));
      if (o.degree != null) li.appendChild(el("span", "claim-note", " " + o.degree + " connections"));
      ul.appendChild(li);
    });
    g.appendChild(ul);
    if (structural.overflow.length > 6) {
      var moreBtn = el("button", "btn btn-small", expanded ? "Show fewer" : "Show all " + structural.overflow.length);
      moreBtn.type = "button";
      moreBtn.setAttribute("aria-expanded", String(expanded));
      moreBtn.addEventListener("click", function () {
        expanded = !expanded;
        connExpandMemory[memKey] = expanded;
        ul.querySelectorAll("li").forEach(function (li, i) { li.hidden = !expanded && i >= 6; });
        moreBtn.textContent = expanded ? "Show fewer" : "Show all " + structural.overflow.length;
        moreBtn.setAttribute("aria-expanded", String(expanded));
      });
      g.appendChild(moreBtn);
    }
    return g;
  }

  /* ----- hub view: a hub's own neighbourhood, as a list (A3) ----- */
  function openHubView(hubId) {
    api("/api/entries/" + escId(hubId) + "/graph?depth=1").then(function (hd) {
      var hm = cmapEmptyModel(hubId);
      var hc = (hd && hd.center && typeof hd.center === "object") ? hd.center : { id: hubId, name: (model.nodes[hubId] || {}).name || hubId };
      cmapRegisterNode(hm, hc, hubId);
      cmapIngest(hm, hd, hubId, true);
      state.hubView = { id: hubId, model: hm };
      render();
    }).catch(function () { toast("That list could not be loaded."); });
  }
  function renderHubView() {
    var hv = state.hubView;
    var hm = hv.model;
    var structural = cmapStructural(hm);
    var hubNode = hm.nodes[hv.id];
    var head = el("div", "cmap-notice");
    var backBtn = el("button", "btn btn-small", "Back to " + (model.nodes[seedId] ? model.nodes[seedId].name : "the map"));
    backBtn.type = "button";
    backBtn.addEventListener("click", function () { state.hubView = null; render(); });
    head.appendChild(backBtn);
    head.appendChild(el("span", null, (hubNode ? hubNode.name : hv.id) + " \u00B7 " + (Object.keys(hm.nodes).length - 1 + hm.overflow.length + hm.unlistedOverflow) + " connections"));
    content.appendChild(head);
    var vis = cmapVisibleIds(hm, structural, {});
    renderListInto(content, hm, structural, vis, {
      memPrefix: "cmap:hub:" + hv.id, quad: null, overflow: true,
      modelEmpty: !Object.keys(hm.nodes).length, onClearQuad: function () {}
    });
  }

  /* ----- map form ----- */
  function hiddenCount(nid) {
    var node = model.nodes[nid];
    if (!node || node.degree == null) return 0;
    var incident = 0;
    model.edges.forEach(function (e) { if (e.a === nid || e.b === nid) incident++; });
    return Math.max(0, node.degree - incident);
  }
  function expandBranch(nid) {
    api("/api/entries/" + escId(nid) + "/graph?depth=1").then(function (bd) {
      var before = {};
      Object.keys(model.nodes).forEach(function (k) { before[k] = true; });
      cmapIngest(model, bd, nid, false);
      state.newIds = {};
      Object.keys(model.nodes).forEach(function (k) { if (!before[k]) state.newIds[k] = true; });
      if (state.expanded.indexOf(nid) < 0) state.expanded.push(nid);
      cmapSaveState(seedId, state);
      render();
    }).catch(function () { toast("Those connections could not be loaded."); });
  }
  function pillIcon(node) {
    return el("span", "cmap-pill-icon", node.volume_number != null ? toRoman(node.volume_number) : "\u2022");
  }
  function pillFor(nid) {
    var node = model.nodes[nid];
    if (node.hub) {
      /* A3: a hub pill never carries a + badge; its badge is the
         count itself, and tapping it opens the filtered list of
         the hub's own neighbours. */
      var hb = el("button", "cmap-pill cmap-pill-hub" + (state.newIds[nid] ? " cmap-pill-new" : ""));
      hb.type = "button";
      hb.setAttribute("aria-label", "Show the connections of " + node.name + " as a list");
      hb.appendChild(pillIcon(node));
      hb.appendChild(el("span", "cmap-pill-name", node.name));
      hb.appendChild(el("span", "cmap-pill-count", (node.degree != null ? node.degree : "many") + " connections"));
      hb.addEventListener("click", function () { openHubView(nid); });
      return hb;
    }
    var pill = el("div", "cmap-pill" + (state.newIds[nid] ? " cmap-pill-new" : ""));
    var main = el("button", "cmap-pill-main");
    main.type = "button";
    main.setAttribute("aria-label", "Preview " + node.name);
    main.appendChild(pillIcon(node));
    main.appendChild(el("span", "cmap-pill-name", node.name));
    main.addEventListener("click", function () {
      var k = model.treeKey[nid] || "see_also|out";
      var kd = k.split("|");
      openPreview(nid, main, { cmap: true, verb: edgeVerb(kd[0], kd[1]), context: model.treeContext[nid] || "", dir: kd[1] });
    });
    pill.appendChild(main);
    /* Branch expansion stops one level past the seed's neighbours,
       so only depth-1 pills carry the +N badge. */
    var hidden = (model.depth[nid] || 0) < 2 ? hiddenCount(nid) : 0;
    if (hidden > 0 && state.expanded.indexOf(nid) < 0) {
      var badge = el("button", "cmap-pill-badge", "+" + hidden);
      badge.type = "button";
      badge.setAttribute("aria-label", "Show " + hidden + " more connections of " + node.name);
      badge.addEventListener("click", function () { expandBranch(nid); });
      pill.appendChild(badge);
      /* Finish pass: in the narrow quadrant columns the 44px badge
         beside the name left the name ~36px and split single words
         mid-word ("Sam/igina"). A badged pill stacks instead: the
         name takes the pill's full width and the badge sits on its
         own line under it, the same treatment hub pills already use
         for their counts. */
      pill.classList.add("cmap-pill-stacked");
    }
    return pill;
  }
  function renderMap(structural, vis) {
    var byQuad = {};
    CMAP_QUADRANTS.forEach(function (q) { byQuad[q] = []; });
    Object.keys(vis).forEach(function (nid) { if (vis[nid]) byQuad[structural.grouped[nid]].push(nid); });
    CMAP_QUADRANTS.forEach(function (q) {
      byQuad[q].sort(function (a, b) {
        var ga = model.nodes[a].degree || 0, gb = model.nodes[b].degree || 0;
        if (ga !== gb) return gb - ga;
        var na = model.nodes[a].name, nb = model.nodes[b].name;
        if (na !== nb) return na < nb ? -1 : 1;
        return a < b ? -1 : 1;
      });
    });
    var grid = el("div", "cmap-grid");
    grid.style.zoom = String(CMAP_ZOOMS[state.zoom]);
    /* Geometry: the map is a stack of bands, each a 3-column grid on
       one shared column template, so the compass positions hold
       (rulers above, ingredients left, correspondences right, uses
       below) while every lane keeps its own row. A single 3x3 grid
       squeezed the center column to ~76px at phone width, narrower
       than the center pill itself, which then overflowed over the
       neighbouring quadrant labels. Hub pills leave their lane and
       render full width in a strip beside their band: a hub name
       cannot wrap to two lines inside a ~117px side lane, and its
       count badge split mid-phrase there. */
    function quadCell(q) {
      var cell = el("div", "cmap-quad cmap-quad-" + q);
      cell.appendChild(el("span", "cmap-quad-label", CMAP_QUADRANT_LABEL[q]));
      var pills = el("div", "cmap-pills");
      byQuad[q].slice(0, CMAP_QUAD_CAP).forEach(function (nid) {
        if (model.nodes[nid].hub) return; /* hubs render in the strip */
        pills.appendChild(pillFor(nid));
      });
      if (byQuad[q].length > CMAP_QUAD_CAP) {
        var more = el("button", "cmap-pill cmap-pill-more", "+" + (byQuad[q].length - CMAP_QUAD_CAP) + " more");
        more.type = "button";
        more.addEventListener("click", function () {
          state.quad = q;
          state.form = "list";
          persistForm();
          cmapSaveState(seedId, state);
          render();
        });
        pills.appendChild(more);
      }
      cell.appendChild(pills);
      return cell;
    }
    function hubStrip(quads) {
      var hubs = [];
      quads.forEach(function (q) {
        byQuad[q].slice(0, CMAP_QUAD_CAP).forEach(function (nid) {
          if (model.nodes[nid].hub) hubs.push(nid);
        });
      });
      if (!hubs.length) return null;
      var strip = el("div", "cmap-hubstrip");
      hubs.forEach(function (nid) {
        var hp = pillFor(nid);
        hp.classList.add("cmap-pill-wide");
        strip.appendChild(hp);
      });
      return strip;
    }
    function band(cells) {
      var b = el("div", "cmap-band");
      cells.forEach(function (c) { b.appendChild(c || el("div", "cmap-cell-empty")); });
      return b;
    }
    var centerCell = el("div", "cmap-center");
    var centerNode = model.nodes[seedId];
    var cp = el("div", "cmap-center-pill");
    cp.appendChild(el("span", "cmap-pill-name", centerNode ? centerNode.name : seedId));
    centerCell.appendChild(cp);
    if (state.expanded.length) {
      /* A3: one Collapse control beside the center label returns
         every expanded branch to depth 1. */
      var collapse = el("button", "btn btn-small btn-quiet", "Collapse");
      collapse.type = "button";
      collapse.addEventListener("click", function () {
        state.expanded = [];
        state.newIds = {};
        cmapSaveState(seedId, state);
        rebuild().then(render);
      });
      centerCell.appendChild(collapse);
    }
    grid.appendChild(band([null, quadCell("rulers"), null]));
    var topHubs = hubStrip(["rulers"]);
    if (topHubs) grid.appendChild(topHubs);
    grid.appendChild(band([quadCell("ingredients"), centerCell, quadCell("correspondences")]));
    var sideHubs = hubStrip(["ingredients", "correspondences"]);
    if (sideHubs) grid.appendChild(sideHubs);
    grid.appendChild(band([quadCell("mentioned"), quadCell("uses"), null]));
    var bottomHubs = hubStrip(["mentioned", "uses"]);
    if (bottomHubs) grid.appendChild(bottomHubs);
    content.appendChild(grid);
    var zrow = el("div", "cmap-zoomrow");
    var zOut = el("button", "btn btn-small", "\u2212");
    zOut.type = "button"; zOut.setAttribute("aria-label", "Zoom out");
    var zIn = el("button", "btn btn-small", "+");
    zIn.type = "button"; zIn.setAttribute("aria-label", "Zoom in");
    var zReset = el("button", "btn btn-small", "Reset");
    zReset.type = "button"; zReset.setAttribute("aria-label", "Reset zoom");
    function syncZoom() {
      grid.style.zoom = String(CMAP_ZOOMS[state.zoom]);
      zOut.disabled = state.zoom <= 0;
      zIn.disabled = state.zoom >= CMAP_ZOOMS.length - 1;
    }
    zOut.addEventListener("click", function () { if (state.zoom > 0) { state.zoom--; syncZoom(); } });
    zIn.addEventListener("click", function () { if (state.zoom < CMAP_ZOOMS.length - 1) { state.zoom++; syncZoom(); } });
    zReset.addEventListener("click", function () { state.zoom = 2; syncZoom(); });
    syncZoom();
    zrow.appendChild(zOut); zrow.appendChild(zIn); zrow.appendChild(zReset);
    content.appendChild(zrow);
    var anyHub = Object.keys(vis).some(function (nid) { return vis[nid] && model.nodes[nid].hub; });
    if (anyHub) {
      content.appendChild(el("p", "claim-note cmap-hubline", "Hubs open as lists. A hub connects to many entries, so a list reads better than spokes."));
    }
    if (structural.overflow.length || model.unlistedOverflow) {
      var row = el("button", "btn cmap-overflow-row", "+" + structural.overflowTotal + " more in list");
      row.type = "button";
      row.addEventListener("click", function () {
        state.quad = null;
        state.form = "list";
        persistForm();
        cmapSaveState(seedId, state);
        render();
        var g = document.getElementById("cmap-more");
        if (g && g.scrollIntoView) g.scrollIntoView();
      });
      content.appendChild(row);
    }
    state.newIds = {};
  }
}


/* ---------- views: favorites ---------- */
/* N2 + T-16a: removing a favorite is instant in the UI with a 5
   second Undo in the toast; the DELETE is held for the window and
   flushed at once if the reader navigates away. */
var pendingFavoriteDeletes = {};
function performFavoriteDelete(id) {
  return api("/api/me/favorites/" + escId(id), { method: "DELETE" });
}
function flushPendingFavoriteDeletes() {
  Object.keys(pendingFavoriteDeletes).forEach(function (id) {
    var p = pendingFavoriteDeletes[id];
    delete pendingFavoriteDeletes[id];
    window.clearTimeout(p.timer);
    performFavoriteDelete(id).catch(function () { /* view is gone; nothing to restore into */ });
  });
}

function viewFavorites() {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "My favorites"));
  root.appendChild(el("p", "measure", "Entries you saved for quick return, grouped by volume. Only you see this list."));
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Loading favorites..."));
  root.appendChild(wrap);
  setView(root, "Favorites");
  Promise.all([api("/api/me/favorites"), getVolumes()]).then(function (res) {
    var data = res[0], vols = res[1] || [];
    var volTitles = {};
    vols.forEach(function (v) { volTitles[v.number] = v.title; });
    var items = asArray(data, ["favorites", "entries", "results"])
      .map(function (raw) { return normEntry(raw.entry || raw); })
      .filter(function (e) { return e && e.id; });
    wrap.innerHTML = "";
    if (!items.length) {
      wrap.appendChild(el("p", "empty-note", "No favorites yet. Open any entry and choose Save as favorite."));
      var browse = el("a", "btn", "Browse by volume"); browse.href = "#/browse";
      wrap.appendChild(browse);
      return;
    }
    var listBox = el("div");
    /* N2: search-within appears only once the list is long enough to
       need it (10 or more favorites). */
    if (items.length >= 10) {
      var filterWrap = el("div", "filter-wrap");
      var filter = el("input", "filter-input");
      filter.type = "search";
      filter.placeholder = "Search within favorites";
      filter.setAttribute("aria-label", "Search within favorites");
      filter.addEventListener("input", function () { paint(filter.value.trim().toLowerCase()); });
      filterWrap.appendChild(filter);
      wrap.appendChild(filterWrap);
    }
    wrap.appendChild(listBox);
    function paint(q) {
      listBox.innerHTML = "";
      var shown = q ? items.filter(function (e) { return e.name.toLowerCase().indexOf(q) >= 0; }) : items;
      if (!shown.length) {
        listBox.appendChild(el("p", "empty-note", "No favorites match that search."));
        return;
      }
      var byVol = {}, order = [];
      shown.forEach(function (e) {
        var v = e.volume_number != null ? e.volume_number : 0;
        if (!byVol[v]) { byVol[v] = []; order.push(v); }
        byVol[v].push(e);
      });
      order.sort(function (a, b) { return a - b; });
      order.forEach(function (v) {
        var group = byVol[v].slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
        var sec = el("section", "fav-group");
        var head = el("h2", "section-head");
        head.appendChild(el("span", null, v ? "Volume " + toRoman(v) + (volTitles[v] ? " \u00B7 " + volTitles[v] : "") : "Elsewhere in the book"));
        head.appendChild(el("span", "count-badge", String(group.length)));
        sec.appendChild(head);
        sec.appendChild(g1List(group, function (e) {
          var remove = el("button", "btn btn-small btn-danger", "Remove"); remove.type = "button";
          remove.addEventListener("click", function () {
            var li = remove.closest("li");
            var sec = remove.closest("section");
            var badge = sec ? sec.querySelector(".count-badge") : null;
            if (li) li.remove();
            /* G2: the group badge keeps counting what is actually
               listed after the removal. */
            if (badge) badge.textContent = String(Math.max(0, parseInt(badge.textContent, 10) - 1));
            var pending = { timer: null };
            pendingFavoriteDeletes[e.id] = pending;
            pending.timer = window.setTimeout(function () {
              delete pendingFavoriteDeletes[e.id];
              performFavoriteDelete(e.id).catch(function (err) {
                toast(serverReason(err, "That favorite could not be removed."));
                if ((location.hash || "").indexOf("#/favorites") === 0) viewFavorites();
              });
            }, 5000);
            toast("Removed from favorites.", {
              actionLabel: "Undo",
              duration: 5000,
              onAction: function () {
                window.clearTimeout(pending.timer);
                delete pendingFavoriteDeletes[e.id];
                if ((location.hash || "").indexOf("#/favorites") === 0) viewFavorites();
              }
            });
          });
          var card = entryCard(e, { extra: remove });
          var fdot = wqDot("fav:" + e.id);
          if (fdot) { var fh = card.querySelector("h2, h3"); (fh || card).appendChild(fdot); }
          return card;
        }, "Show all " + group.length));
        listBox.appendChild(sec);
      });
    }
    paint("");
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("Favorites could not be loaded", err, "#/favorites")); });
}

/* ---------- views: collections ---------- */
/* N3: the collections surface is a list page plus a page per
   collection. The list sorts most recently modified first; the
   frozen payload carries no updated_at for collections (nor any
   item timestamp to derive one from), so the sort falls back to
   created_at descending, which is also the API's own order. */
function viewCollections(params) {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "My collections"));
  root.appendChild(el("p", "measure", "Groups you build yourself: a working in progress, a season, a study list. Open one to read it in order or reorder it."));
  var createForm = el("form", "form-grid");
  var lab = el("label", "field", "Name a new collection");
  var inp = el("input"); inp.type = "text"; inp.name = "name"; inp.required = true; inp.placeholder = "For example: Protection working, shopping list";
  lab.appendChild(inp); createForm.appendChild(lab);
  var lab2 = el("label", "field", "Description (optional)");
  var inp2 = el("input"); inp2.type = "text"; inp2.name = "description";
  lab2.appendChild(inp2); createForm.appendChild(lab2);
  var cBtn = el("button", "btn btn-primary", "Create collection"); cBtn.type = "submit"; createForm.appendChild(cBtn);
  createForm.addEventListener("submit", function (ev) {
    ev.preventDefault();
    api("/api/me/collections", { method: "POST", body: { name: inp.value, description: inp2.value } })
      .then(function () { toast("Collection created."); viewCollections(params); })
      .catch(function (err) { toast(serverReason(err, "That collection could not be created.")); });
  });
  root.appendChild(createForm);
  var wrap = el("div"); wrap.appendChild(el("p", "loading", "Loading collections...")); root.appendChild(wrap);
  setView(root, "Collections");
  api("/api/me/collections").then(function (data) {
    var cols = asArray(data, ["collections", "results"]).slice()
      .sort(function (a, b) { return String(b.created_at || "").localeCompare(String(a.created_at || "")); });
    wrap.innerHTML = "";
    if (!cols.length) { wrap.appendChild(el("p", "empty-note", "No collections yet. Create your first one above.")); return; }
    var ul = el("ul", "row-list");
    cols.forEach(function (c) {
      var li = el("li");
      var a = el("a", "collection-row");
      a.href = "#/collection/" + c.id;
      a.setAttribute("data-nav-row", "");
      var main = el("span", "mine-row-main");
      main.appendChild(el("span", "mine-row-title", c.name || "Collection"));
      if (c.description) main.appendChild(el("span", "mine-row-desc", c.description));
      a.appendChild(main);
      if (c.item_count != null) a.appendChild(el("span", "count-badge", String(c.item_count)));
      li.appendChild(a);
      ul.appendChild(li);
    });
    wrap.appendChild(ul);
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("Collections could not be loaded", err, "#/collections")); });
}

function viewCollection(id) {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  var back = el("a", "btn btn-quiet", "All collections"); back.href = "#/collections";
  root.appendChild(back);
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Loading this collection..."));
  root.appendChild(wrap);
  setView(root, "Collection");
  function reload() { viewCollection(id); }
  api("/api/me/collections/" + id).then(function (data) {
    var c = data && data.collection ? data.collection : data;
    if (!c) { wrap.innerHTML = ""; wrap.appendChild(errorBox("This collection could not be loaded", null, "#/collections")); return; }
    wrap.innerHTML = "";
    document.title = (c.name || "Collection") + " | The Ultimate Book of Shadows";
    wrap.appendChild(el("h1", null, c.name || "Collection"));
    if (c.description) wrap.appendChild(el("p", "measure", c.description));
    var items = asArray(c.items, ["items", "entries"]).slice()
      .sort(function (a, b) { return (a.position || 0) - (b.position || 0); });
    var topActions = el("div", "my-actions");
    if (items.length) {
      var first = items[0].entry || items[0];
      var readBtn = el("a", "btn btn-primary", "Read in order");
      readBtn.href = "#/entry/" + escId(first.id) + "?via=collection:" + c.id;
      topActions.appendChild(readBtn);
    }
    var expBtn = el("a", "btn", "Export this collection");
    expBtn.href = "#/collection/" + c.id + "/print";
    topActions.appendChild(expBtn);
    wrap.appendChild(topActions);
    if (!items.length) {
      wrap.appendChild(el("p", "empty-note", "This collection is empty. Open any entry and choose Add to a collection."));
    } else {
      var list = el("ul", "card-list");
      items.forEach(function (item, idx) {
        var e = normEntry(item.entry || item);
        var controls = el("div", "my-actions");
        controls.appendChild(el("span", "position-num", String(idx + 1)));
        var up = el("button", "btn btn-small", "Move up"); up.type = "button"; up.disabled = idx === 0;
        var down = el("button", "btn btn-small", "Move down"); down.type = "button"; down.disabled = idx === items.length - 1;
        var rm = el("button", "btn btn-small btn-danger", "Remove"); rm.type = "button";
        function reorder(newIdx) {
          var ids = items.map(function (x) { return (x.entry || x).id; });
          var moved = ids.splice(idx, 1)[0]; ids.splice(newIdx, 0, moved);
          api("/api/me/collections/" + c.id + "/items/reorder", { method: "POST", body: { order: ids, entry_ids: ids } })
            .then(reload)
            .catch(function () {
              /* Fallback: upsert each item with its new position. */
              Promise.all(ids.map(function (eid, pos) {
                return api("/api/me/collections/" + c.id + "/items", { method: "POST", body: { entry_id: eid, position: pos } }).catch(function () {});
              })).then(reload);
            });
        }
        up.addEventListener("click", function () { reorder(idx - 1); });
        down.addEventListener("click", function () { reorder(idx + 1); });
        rm.addEventListener("click", function () {
          var li = rm.closest("li");
          if (li) li.remove();
          holdDelete("colitem:" + c.id + ":" + e.id, function () {
            return api("/api/me/collections/" + c.id + "/items/" + escId(e.id), { method: "DELETE" });
          }, {
            toastText: "Item removed.",
            onUndo: function () { if ((location.hash || "").indexOf("#/collection/") === 0) reload(); },
            onFail: function (err) {
              toast(serverReason(err, "That item could not be removed."));
              if ((location.hash || "").indexOf("#/collection/") === 0) reload();
            }
          });
        });
        controls.appendChild(up); controls.appendChild(down); controls.appendChild(rm);
        if (item.note) controls.appendChild(el("span", "claim-note", item.note));
        var li = el("li"); li.appendChild(entryCard(e, { extra: controls })); list.appendChild(li);
      });
      wrap.appendChild(list);
    }
    var del = el("button", "btn btn-small btn-danger", "Delete this collection"); del.type = "button";
    del.addEventListener("click", function () {
      api("/api/me/collections/" + c.id, { method: "DELETE" }).then(function () { toast("Collection deleted."); location.hash = "#/collections"; })
        .catch(function (err) { toast(serverReason(err, "That collection could not be deleted.")); });
    });
    wrap.appendChild(del);
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("This collection could not be loaded", err, "#/collections")); });
}

/* N3 print view: the collection as a clean list (title, item names,
   one-line summaries). Personal notes join the list only when the
   reader turns "Include my notes" on here; it rests off. The Print
   button is the reader's own action; print CSS strips the app chrome. */
function viewCollectionPrint(id, params) {
  var root = el("div", "print-view");
  var controls = el("div", "print-actions");
  var back = el("a", "btn btn-quiet", "Back to the collection"); back.href = "#/collection/" + id;
  controls.appendChild(back);
  var includeNotes = params.get("notes") === "1";
  var tog = el("label", "toggle-row");
  var cb = el("input"); cb.type = "checkbox"; cb.checked = includeNotes;
  cb.addEventListener("change", function () {
    location.hash = "#/collection/" + id + "/print" + (cb.checked ? "?notes=1" : "");
  });
  tog.appendChild(cb);
  tog.appendChild(el("span", null, "Include my notes"));
  controls.appendChild(tog);
  var printBtn = el("button", "btn btn-primary", "Print"); printBtn.type = "button";
  printBtn.addEventListener("click", function () { window.print(); });
  controls.appendChild(printBtn);
  var dl = el("a", "btn", "Download JSON");
  dl.href = "/api/me/collections/" + id + "/export"; dl.setAttribute("download", "");
  controls.appendChild(dl);
  root.appendChild(controls);
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Preparing the list..."));
  root.appendChild(wrap);
  setView(root, "Print collection");
  api("/api/me/collections/" + id).then(function (data) {
    var c = data && data.collection ? data.collection : data;
    if (!c) { wrap.innerHTML = ""; wrap.appendChild(errorBox("This collection could not be loaded", null, "#/collections")); return; }
    var items = asArray(c.items, ["items", "entries"]).slice()
      .sort(function (a, b) { return (a.position || 0) - (b.position || 0); });
    function paint(notesByEntry) {
      wrap.innerHTML = "";
      wrap.appendChild(el("h1", null, c.name || "Collection"));
      if (c.description) wrap.appendChild(el("p", "measure", c.description));
      var ol = el("ol", "print-list");
      items.forEach(function (item) {
        var e = normEntry(item.entry || item);
        var li = el("li", "print-item");
        var a = el("a", null, e.name); a.href = "#/entry/" + escId(e.id);
        li.appendChild(a);
        if (e.summary) { var isum = el("p", "summary"); mdInline(isum, e.summary); li.appendChild(isum); }
        if (item.note) li.appendChild(el("p", "claim-note", item.note));
        if (notesByEntry && notesByEntry[e.id]) {
          notesByEntry[e.id].forEach(function (n) {
            li.appendChild(el("p", "print-note", n.body || n.text || ""));
          });
        }
        ol.appendChild(li);
      });
      wrap.appendChild(ol);
      if (!items.length) wrap.appendChild(el("p", "empty-note", "This collection is empty."));
    }
    if (includeNotes) {
      apiSoft("/api/me/notes?limit=200").then(function (nd) {
        var byEntry = {};
        asArray(nd, ["notes", "results"]).forEach(function (n) {
          (byEntry[n.entry_id] = byEntry[n.entry_id] || []).push(n);
        });
        paint(byEntry);
      });
    } else {
      paint(null);
    }
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("This collection could not be loaded", err, "#/collection/" + id)); });
}

/* ---------- views: journal ---------- */
/* J2 + T-14: Results-due membership is a derived fact, recomputed at
   every render from the entry's own fields: results empty AND the
   check-back date (the payload's results_due field) is today or
   past, by the reader's local date. Nothing is stored or flagged. */
function journalIsDue(j, todayStr) {
  var noResults = !(j.results && String(j.results).trim());
  return noResults && !!j.results_due && j.results_due <= todayStr;
}
function addDaysStr(dateStr, n) {
  var d = new Date(dateStr + "T12:00:00");
  if (isNaN(d.getTime())) return dateStr;
  d.setDate(d.getDate() + n);
  return localDateStr(d);
}
function journalLinks(j) {
  return asArray(j.entry_links || j.entries || j.links, []).map(function (l) { return l.entry || l; })
    .filter(function (e) { return e && e.id; });
}

function viewJournal(params) {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "Practice journal"));
  /* J1 section order: Results due (when non-empty), the New entry
     button row, then the entries list. Nothing else. Results due is
     the answer-owed surface, so it lands first (T-11). */
  var dueWrap = el("div"); root.appendChild(dueWrap);
  var newRow = el("div", "journal-new-row"); root.appendChild(newRow);
  var chipRow = el("div", "kind-chips"); root.appendChild(chipRow);
  var listWrap = el("div"); listWrap.appendChild(el("p", "loading", "Loading your journal...")); root.appendChild(listWrap);
  var patternsWrap = el("div"); root.appendChild(patternsWrap);
  var editorWrap = el("div"); root.appendChild(editorWrap);
  setView(root, "Journal");
  var todayStr = localDateStr(new Date());
  var kindFilter = "all";
  function reload() { viewJournal(new URLSearchParams()); }
  api("/api/me/journal?limit=200").then(function (data) {
    var items = asArray(data, ["journal_entries", "journal", "entries", "results"]);
    items.sort(function (a, b) {
      var d = String(b.entry_date || "").localeCompare(String(a.entry_date || ""));
      return d !== 0 ? d : (b.id || 0) - (a.id || 0);
    });
    listWrap.innerHTML = "";
    if (!items.length && !wqPendingJournals().length) {
      /* J6: the empty journal is one exact line and one action. */
      newRow.innerHTML = "";
      chipRow.innerHTML = "";
      listWrap.appendChild(el("p", "empty-note", "No journal entries yet. A spell describes what was meant to happen. The journal records what answered."));
      var start = el("button", "btn btn-primary", "Start your first entry"); start.type = "button";
      start.addEventListener("click", function () { renderJournalEditor(editorWrap, null, reload); editorWrap.scrollIntoView(); });
      listWrap.appendChild(start);
      return;
    }
    var newBtn = el("button", "btn btn-primary", "New entry"); newBtn.type = "button";
    newBtn.addEventListener("click", function () { renderJournalEditor(editorWrap, null, reload); editorWrap.scrollIntoView(); });
    newRow.appendChild(newBtn);

    function paintDue() {
      dueWrap.innerHTML = "";
      var due = items.filter(function (j) { return journalIsDue(j, todayStr); });
      /* J2: most overdue first; ties go to the newest entry. */
      due.sort(function (a, b) {
        var d = String(a.results_due).localeCompare(String(b.results_due));
        if (d !== 0) return d;
        var e = String(b.entry_date || "").localeCompare(String(a.entry_date || ""));
        return e !== 0 ? e : (b.id || 0) - (a.id || 0);
      });
      if (!due.length) return;
      var sec = el("section", "results-due");
      sec.appendChild(el("h2", null, "Results due"));
      due.forEach(function (j) { sec.appendChild(journalCard(j, { due: true, editorWrap: editorWrap, reload: reload, onRemind: remind })); });
      dueWrap.appendChild(sec);
    }
    function remind(j) {
      var newDate = addDaysStr(j.results_due, 7);
      api("/api/me/journal/" + j.id, { method: "PUT", body: { results_due: newDate } }).then(function (res) {
        j.results_due = newDate;
        if (!(res && res.__queued)) toast("Check-back moved to " + newDate);
        paintDue();
      }).catch(function (err) {
        toast(serverReason(err, "That change could not be saved."));
      });
    }
    function paintChips() {
      chipRow.innerHTML = "";
      var kinds = [["all", "All"], ["practice", "Practice"], ["divination", "Divination"], ["dream", "Dream"]];
      kinds.forEach(function (pair) {
        var n = pair[0] === "all" ? items.length : items.filter(function (j) { return j.kind === pair[0]; }).length;
        var b = el("button", "kind-chip" + (kindFilter === pair[0] ? " kind-chip-on" : ""), pair[1] + " (" + n + ")");
        b.type = "button";
        b.setAttribute("aria-pressed", String(kindFilter === pair[0]));
        b.addEventListener("click", function () { kindFilter = pair[0]; paintChips(); paintList(); });
        chipRow.appendChild(b);
      });
    }
    function paintList() {
      listWrap.innerHTML = "";
      var ctx = { editorWrap: editorWrap, reload: reload };
      /* Queued new entries wait at the top of the list: they are
         not in the server's list yet, and this card is the only
         place they exist until the flush lands them. */
      wqPendingJournals().filter(function (j) { return kindFilter === "all" || j.kind === kindFilter; })
        .forEach(function (j) { listWrap.appendChild(journalCard(j, ctx)); });
      if (kindFilter !== "all") {
        /* J3: choosing a kind drops the month grouping for one flat
           newest-first list, the same rule as Search S1. */
        items.filter(function (j) { return j.kind === kindFilter; })
          .forEach(function (j) { listWrap.appendChild(journalCard(j, ctx)); });
        return;
      }
      var months = [], byMonth = {};
      items.forEach(function (j) {
        var key = j.entry_date ? j.entry_date.slice(0, 7) : "";
        if (!byMonth[key]) { byMonth[key] = []; months.push(key); }
        byMonth[key].push(j);
      });
      months.forEach(function (key) {
        var group = byMonth[key];
        var label = "No date", monthName = "";
        if (key) {
          var y = key.slice(0, 4), m = parseInt(key.slice(5, 7), 10);
          monthName = MONTH_NAMES[m - 1] || "";
          label = monthName + " " + y;
        }
        var sec = el("section", "journal-month");
        sec.appendChild(el("h2", "month-head", label));
        sec.appendChild(g1List(group, function (j) { return journalCard(j, ctx); },
          "Show all " + group.length + " in " + (monthName || "this group")));
        listWrap.appendChild(sec);
      });
    }
    paintDue();
    paintChips();
    paintList();
    /* P6-2: the Patterns room exists only once the journal holds 3
       or more entries. Below that there is no link, not even a
       greyed one. The link itself is quiet and sits under the list. */
    if (items.length >= 3) {
      var prow = el("p", "patterns-link-row");
      var pl = el("a", "btn btn-quiet", "Patterns in your journal");
      pl.href = "#/journal/patterns";
      prow.appendChild(pl);
      patternsWrap.appendChild(prow);
    }
    var editId = params.get("edit");
    if (editId) {
      var found = items.filter(function (j) { return String(j.id) === String(editId); })[0];
      if (found) { renderJournalEditor(editorWrap, found, reload); editorWrap.scrollIntoView(); }
    }
  }).catch(function (err) { listWrap.innerHTML = ""; listWrap.appendChild(errorBox("Your journal could not be loaded", err, "#/journal")); });
}

function journalCard(j, ctx) {
  ctx = ctx || {};
  var card = el("article", "card journal-card");
  card.appendChild(el("h3", null, j.title || titleCase(j.kind || "practice") + " entry"));
  var meta = el("div", "meta-row");
  if (j.entry_date) meta.appendChild(el("span", null, j.entry_date));
  /* J4: the kind pill wording is exactly the kind's own name. */
  if (j.kind) meta.appendChild(el("span", "pill kind-pill", titleCase(j.kind)));
  if (ctx.due && j.results_due) meta.appendChild(el("span", "badge badge-due", "Due " + j.results_due));
  if (j.__pending) meta.appendChild(syncDotEl());
  else if (j.id != null) { var jdot = wqDot("journal:" + j.id); if (jdot) meta.appendChild(jdot); }
  card.appendChild(meta);
  /* J4: the moon line exists only when the entry recorded a phase;
     it never renders an unknown placeholder. */
  if (j.moon_phase) {
    card.appendChild(el("p", "meta-row", "Moon: " + j.moon_phase + (j.moon_sign ? " in " + j.moon_sign : "")));
  }
  if (j.materials) card.appendChild(el("p", null, "Materials: " + j.materials));
  if (j.narrative) card.appendChild(el("p", "summary" + (ctx.due ? " clamp-2" : ""), j.narrative));
  var links = journalLinks(j);
  if (links.length) {
    var row = el("p", "chip-row");
    links.forEach(function (e) { row.appendChild(entryLinkBtn({ id: e.id, name: e.name || e.id })); row.appendChild(document.createTextNode(" ")); });
    card.appendChild(row);
  }
  var res = el("div", "results-box");
  if (j.results && String(j.results).trim()) {
    res.classList.add("results-filled");
    var rt = el("p", "results-text clamp-3", j.results);
    res.appendChild(rt);
    if (String(j.results).length > 160) {
      var more = el("button", "btn btn-quiet btn-small", "Read more"); more.type = "button";
      more.addEventListener("click", function () {
        var open = rt.classList.toggle("clamp-3");
        more.textContent = open ? "Read more" : "Read less";
      });
      res.appendChild(more);
    }
  } else {
    res.appendChild(el("p", "results-tocome", "Results still to come."));
  }
  card.appendChild(res);
  /* A waiting entry offers no actions: it has no server id to edit
     or remind against until it has synced. */
  if (j.__pending) return card;
  var actions = el("div", "my-actions");
  if (ctx.due) {
    var add = el("button", "btn btn-small btn-primary", "Add results"); add.type = "button";
    add.addEventListener("click", function () {
      renderJournalEditor(ctx.editorWrap, j, ctx.reload, { focusResults: true });
      ctx.editorWrap.scrollIntoView();
    });
    actions.appendChild(add);
    var rem = el("button", "btn btn-small", "Remind me in a week"); rem.type = "button";
    rem.addEventListener("click", function () { if (ctx.onRemind) ctx.onRemind(j); });
    actions.appendChild(rem);
  }
  var edit = el("button", "btn btn-small", "Edit"); edit.type = "button";
  edit.addEventListener("click", function () { renderJournalEditor(ctx.editorWrap, j, ctx.reload); ctx.editorWrap.scrollIntoView(); });
  actions.appendChild(edit);
  card.appendChild(actions);
  return card;
}
/* ---------- journal patterns (P6-2) ----------
   Patterns is a quiet room off the Journal home, present only once
   the journal holds 3 or more entries. Everything on it is counted
   from the reader's own entries at render time (T-14): nothing is
   stored, and nothing on the page claims a cause or a forecast.
   Headers are plain descriptions of what was counted.
   Intentions are not a section: the journal payload's linked entries
   carry id, name, and volume only, so their intentions cannot be
   counted from what the payload holds. Materials are counted from
   the entry's materials text, split on commas, the shape the editor
   writes. */
var MOON_PHASE_ORDER = ["New Moon", "Waxing Crescent", "First Quarter", "Waxing Gibbous", "Full Moon", "Waning Gibbous", "Last Quarter", "Waning Crescent"];
function journalPatternsData(items) {
  var materials = {}, matKeys = [];
  var phases = {}, extraPhases = [];
  MOON_PHASE_ORDER.forEach(function (p) { phases[p] = 0; });
  var withResults = 0;
  items.forEach(function (j) {
    if (j.results && String(j.results).trim()) withResults++;
    if (j.moon_phase) {
      if (!(j.moon_phase in phases)) { phases[j.moon_phase] = 0; extraPhases.push(j.moon_phase); }
      phases[j.moon_phase]++;
    }
    if (j.materials) {
      String(j.materials).split(",").forEach(function (piece) {
        var name = piece.trim();
        if (!name) return;
        var key = name.toLowerCase();
        if (!materials[key]) { materials[key] = { name: name, count: 0 }; matKeys.push(key); }
        materials[key].count++;
      });
    }
  });
  var recurring = matKeys.map(function (k) { return materials[k]; })
    .filter(function (m) { return m.count >= 2; })
    .sort(function (a, b) { return (b.count - a.count) || a.name.localeCompare(b.name); });
  return {
    recurring: recurring,
    phases: phases,
    phaseNames: MOON_PHASE_ORDER.concat(extraPhases),
    withResults: withResults,
    total: items.length
  };
}
function viewJournalPatterns() {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "Patterns"));
  root.appendChild(el("p", "measure", "Counts from your journal, as recorded. Nothing here claims a cause or a forecast; it is a record of what you have done, gathered in one place."));
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Counting your journal..."));
  root.appendChild(wrap);
  var back = el("a", "btn btn-quiet", "Back to the journal"); back.href = "#/journal"; root.appendChild(back);
  setView(root, "Patterns");
  api("/api/me/journal?limit=200").then(function (data) {
    var items = asArray(data, ["journal_entries", "journal", "entries", "results"]);
    wrap.innerHTML = "";
    if (items.length < 3) {
      /* The room only exists at 3 or more entries; a direct visit
         below that says so plainly and points back. */
      wrap.appendChild(el("p", "empty-note", "Patterns appear once your journal holds three or more entries."));
      return;
    }
    var d = journalPatternsData(items);
    var secM = el("section", "card my-layer patterns-sec");
    secM.appendChild(el("h2", null, "Recurring materials"));
    if (d.recurring.length) {
      var ul = el("ul", "patterns-list");
      d.recurring.forEach(function (m) {
        var li = el("li", "patterns-row");
        li.appendChild(el("span", null, m.name));
        li.appendChild(el("span", "count-badge", "x" + m.count));
        ul.appendChild(li);
      });
      secM.appendChild(ul);
    } else {
      secM.appendChild(el("p", "empty-note", "No material appears twice yet."));
    }
    wrap.appendChild(secM);
    var secP = el("section", "card my-layer patterns-sec");
    secP.appendChild(el("h2", null, "Workings by moon phase"));
    var ul2 = el("ul", "patterns-list");
    d.phaseNames.forEach(function (p) {
      /* Zero-count phases stay listed, muted: the gap is part of the
         record. This is the spec's deliberate exception. */
      var li = el("li", "patterns-row" + (d.phases[p] ? "" : " patterns-zero"));
      li.appendChild(el("span", null, p));
      li.appendChild(el("span", "count-badge", String(d.phases[p])));
      ul2.appendChild(li);
    });
    secP.appendChild(ul2);
    wrap.appendChild(secP);
    var secR = el("section", "card my-layer patterns-sec");
    secR.appendChild(el("h2", null, "Results recorded"));
    secR.appendChild(el("p", null, d.withResults + " of " + d.total + " entries have results"));
    wrap.appendChild(secR);
  }).catch(function (err) {
    wrap.innerHTML = "";
    wrap.appendChild(errorBox("Patterns could not be counted", err, "#/journal/patterns"));
  });
}

function renderJournalEditor(wrap, j, reload, opts) {
  opts = opts || {};
  wrap.innerHTML = "";
  var form = el("form", "form-grid my-layer");
  form.appendChild(el("h2", null, j ? "Edit journal entry" : "New journal entry"));
  /* T-13: save and delete failures surface the server's reason in
     this inline error area. */
  var errArea = el("p", "my-error");
  errArea.setAttribute("role", "alert");
  errArea.hidden = true;
  form.appendChild(errArea);
  function showError(err, fallback) {
    errArea.textContent = serverReason(err, fallback);
    errArea.hidden = false;
  }
  function field(labelText, input, hint) {
    var lab = el("label", "field", labelText);
    if (hint) lab.appendChild(el("span", "hint", hint));
    lab.appendChild(input); form.appendChild(lab); return input;
  }
  function textInput(val) { var i = el("input"); i.type = "text"; i.value = val || ""; return i; }
  var todayStr = localDateStr(new Date());
  var kind = el("select");
  ["practice", "divination", "dream"].forEach(function (k) { var o = el("option", null, titleCase(k)); o.value = k; kind.appendChild(o); });
  kind.value = j && j.kind ? j.kind : "practice";
  field("Kind", kind);
  var title = field("Title", textInput(j && j.title));
  var date = el("input"); date.type = "date"; date.value = (j && j.entry_date) || todayStr;
  field("Date", date);
  var moon = textInput(j && j.moon_phase);
  var moonLab = el("label", "field", "Moon phase");
  var moonHint = el("span", "hint", "Moon fields fill automatically for today's entries.");
  moonLab.appendChild(moonHint);
  moonLab.appendChild(moon);
  form.appendChild(moonLab);
  var sign = field("Moon sign", textInput(j && j.moon_sign));
  /* J5 materials: the free-text field stays, and when the entry is
     linked to book entries, a chip picker above it offers the
     materials those entries name (their own names and correspondence
     values), linked entries first. Tapping a chip toggles the term
     in the field. */
  var materials = textInput(j && j.materials);
  var links = j ? journalLinks(j) : [];
  if (links.length) {
    var chipBox = el("div", "mat-chips");
    chipBox.appendChild(el("span", "hint", "From your linked entries:"));
    var chipRow = el("p", "chip-row");
    chipBox.appendChild(chipRow);
    form.appendChild(chipBox);
    links.forEach(function (le) {
      apiSoft("/api/entries/" + escId(le.id)).then(function (raw) {
        if (!raw) return;
        var le2 = normEntry(raw);
        var terms = [le2.name];
        corrPairs(le2).forEach(function (p) { terms.push(splitQualifier(p.value).value); });
        var seen = {};
        terms.forEach(function (term) {
          if (!term || seen[term]) return;
          seen[term] = true;
          var chip = el("button", "tag", term); chip.type = "button";
          chip.addEventListener("click", function () {
            var parts = materials.value.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
            var ix = parts.indexOf(term);
            if (ix >= 0) parts.splice(ix, 1); else parts.push(term);
            materials.value = parts.join(", ");
          });
          chipRow.appendChild(chip);
          chipRow.appendChild(document.createTextNode(" "));
        });
      });
    });
  }
  field("Materials used", materials);
  var narrative = el("textarea"); narrative.value = (j && j.narrative) || "";
  field("What I did, changed, and felt", narrative);
  var resultsBox = el("div", "results-box");
  resultsBox.appendChild(el("p", "results-pending", "Results come later. Leave this blank now and complete it when you know what happened."));
  var results = el("textarea"); results.value = (j && j.results) || ""; results.placeholder = "Complete later...";
  var rLab = el("label", "field", "Results"); rLab.appendChild(results); resultsBox.appendChild(rLab);
  var due = el("input"); due.type = "date";
  /* J5: the check-back default is 7 days from the ENTRY date, not
     from whenever the entry happens to be saved. */
  due.value = j ? (j.results_due || "") : addDaysStr(date.value || todayStr, 7);
  var dLab = el("label", "field", "Check back on"); dLab.appendChild(due); resultsBox.appendChild(dLab);
  form.appendChild(resultsBox);
  var save = el("button", "btn btn-primary", j ? "Save changes" : "Save entry"); save.type = "submit"; form.appendChild(save);
  if (j) {
    /* J5: delete sits at the editor foot, danger styled, with an
       inline one-step confirm (no modal). Journal deletes keep this
       confirm; the T-16a Undo treatment is for instant list actions. */
    var delZone = el("div", "my-actions");
    var del = el("button", "btn btn-danger", "Delete entry"); del.type = "button";
    del.addEventListener("click", function () {
      delZone.innerHTML = "";
      delZone.appendChild(el("span", "lens-confirm-label", "Delete?"));
      var yes = el("button", "btn btn-small btn-danger", "Yes"); yes.type = "button";
      yes.addEventListener("click", function () {
        api("/api/me/journal/" + j.id, { method: "DELETE" }).then(function () { toast("Journal entry deleted."); reload(); })
          .catch(function (err) { showError(err, "That entry could not be deleted."); });
      });
      var keep = el("button", "btn btn-small", "Keep"); keep.type = "button";
      keep.addEventListener("click", function () { renderJournalEditor(wrap, j, reload, opts); });
      delZone.appendChild(yes); delZone.appendChild(keep);
    });
    delZone.appendChild(del);
    form.appendChild(delZone);
  }
  /* J5 moon rule: auto-fill only when the entry date is today. A
     backdated entry keeps blank moon fields (the sky differed) and
     shows the hint instead. Values this session auto-filled are
     withdrawn if the date moves off today; anything the reader
     typed is left alone. */
  var moonAuto = { phase: "", sign: "" };
  function syncMoon() {
    var isToday = date.value === todayStr;
    moonHint.hidden = isToday;
    if (!isToday) {
      if (moon.value && moon.value === moonAuto.phase) moon.value = "";
      if (sign.value && sign.value === moonAuto.sign) sign.value = "";
      moonAuto = { phase: "", sign: "" };
      return;
    }
    apiSoft("/api/today").then(function (t) {
      if (!t || date.value !== todayStr) return;
      if (!moon.value || moon.value === moonAuto.phase) { moon.value = t.moon_phase || ""; moonAuto.phase = moon.value; }
      if (!sign.value || sign.value === moonAuto.sign) { sign.value = t.moon_sign || ""; moonAuto.sign = sign.value; }
    });
  }
  var dueDirty = false;
  due.addEventListener("input", function () { dueDirty = true; });
  date.addEventListener("change", function () {
    if (!j && !dueDirty && date.value) due.value = addDaysStr(date.value, 7);
    syncMoon();
  });
  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    errArea.hidden = true;
    var body = { kind: kind.value, title: title.value, entry_date: date.value, moon_phase: moon.value, moon_sign: sign.value, materials: materials.value, narrative: narrative.value, results: results.value, results_due: due.value || null };
    if (j) {
      var ids = journalLinks(j).map(function (e) { return e.id; });
      if (j.entry_ids) ids = j.entry_ids;
      if (ids.length) body.entry_ids = ids;
    }
    var call = j ? api("/api/me/journal/" + j.id, { method: "PUT", body: body }) : api("/api/me/journal", { method: "POST", body: body });
    call.then(function (res) {
      if (res && res.__queued) {
        /* Queued on this device: the sync toast already told the
           story. Close the editor; the entry waits at the top of
           the journal list (or dots its card) once the list next
           loads from the server. */
        wrap.innerHTML = "";
        return;
      }
      toast("Journal saved."); reload();
    })
      .catch(function (err) { showError(err, "That entry could not be saved."); });
  });
  wrap.appendChild(form);
  syncMoon();
  if (opts.focusResults) {
    /* J2: Add results lands the reader in the Results field itself:
       scrolled to it and focused, not at the top of the form. */
    results.scrollIntoView({ block: "center" });
    results.focus();
  } else {
    var first = form.querySelector("input, select, textarea"); if (first) first.focus();
  }
}

/* ---------- views: mine (personal hub) and my notes ---------- */
function exportPersonalLayer() {
  fetch("/api/me/export").then(function (res) {
    if (!res.ok) throw new Error("export failed");
    return res.blob();
  }).then(function (blob) {
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "book-of-shadows-my-layer.json";
    document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
    toast("Your personal layer was downloaded. Keep it somewhere safe.");
  }).catch(function () { toast("Export could not be completed just now."); });
}

/* One lens row in Mine. Apply here never POSTs /use: the Mine list
   order is the reader's own business (T-15), while Search-rail taps
   are what feed most-recently-used. Delete asks inline (L4), then
   follows the held-delete Undo pattern (T-16a). */
function mineLensRow(lens) {
  var row = el("div", "mine-lens-row");
  var main = el("span", "mine-row-main");
  var lensTitle = el("span", "mine-row-title", lens.name);
  var ld = wqDot("lens:" + lens.id);
  if (ld) lensTitle.appendChild(ld);
  main.appendChild(lensTitle);
  main.appendChild(el("span", "mine-row-desc", lensSummary(lens)));
  row.appendChild(main);
  var acts = el("div", "my-actions");
  row.appendChild(acts);
  function paintActions() {
    acts.innerHTML = "";
    var apply = el("button", "btn btn-small", "Apply"); apply.type = "button";
    apply.addEventListener("click", function () { applyLens(lens, { touch: false }); });
    acts.appendChild(apply);
    var del = el("button", "btn btn-small btn-danger", "Delete"); del.type = "button";
    del.addEventListener("click", function () {
      acts.innerHTML = "";
      acts.appendChild(el("span", "lens-confirm-label", "Delete?"));
      var yes = el("button", "btn btn-small btn-danger", "Yes"); yes.type = "button";
      yes.addEventListener("click", function () { startLensDelete(lens, row); });
      var keep = el("button", "btn btn-small", "Keep"); keep.type = "button";
      keep.addEventListener("click", paintActions);
      acts.appendChild(yes); acts.appendChild(keep);
    });
    acts.appendChild(del);
  }
  paintActions();
  return row;
}
function startLensDelete(lens, row) {
  row.remove();
  var pending = { timer: null };
  pendingLensDeletes[lens.id] = pending;
  pending.timer = window.setTimeout(function () {
    delete pendingLensDeletes[lens.id];
    performLensDelete(lens.id).catch(function (err) {
      toast(err && err.fromServer ? err.serverMessage : "That Lens could not be removed.");
      if ((location.hash || "").indexOf("#/mine") === 0) viewMine();
    });
  }, 5000);
  toast("Lens removed.", {
    actionLabel: "Undo",
    duration: 5000,
    onAction: function () {
      window.clearTimeout(pending.timer);
      delete pendingLensDeletes[lens.id];
      /* The delete was never sent, so the Lens simply stays; only
         repaint when Mine is still the surface on screen. */
      if ((location.hash || "").indexOf("#/mine") === 0) viewMine();
    }
  });
}

/* N1: Mine is a dashboard, not a menu of links. Sections in order:
   Favorites preview, Collections preview, Notes preview, Reading,
   Lenses, Export. Every preview shows real content from the reader's
   own layer, and every preview header carries its total count. */
function mineSection(title, seeAllHref) {
  var sec = el("section", "mine-section");
  var head = el("div", "mine-section-head");
  head.appendChild(el("h2", null, title));
  var badge = el("span", "count-badge", "");
  badge.hidden = true;
  head.appendChild(badge);
  if (seeAllHref) {
    var all = el("a", "see-all", "See all");
    all.href = seeAllHref;
    head.appendChild(all);
  }
  sec.appendChild(head);
  var body = el("div", "mine-section-body");
  body.appendChild(el("p", "loading", "Loading..."));
  sec.appendChild(body);
  sec._badge = badge;
  sec._body = body;
  return sec;
}
function minePreviewRow(href, titleText, descText) {
  var a = el("a", "mine-preview-row");
  a.href = href;
  a.setAttribute("data-nav-row", "");
  var main = el("span", "mine-row-main");
  main.appendChild(el("span", "mine-row-title", titleText));
  if (descText) main.appendChild(el("span", "mine-row-desc", descText));
  a.appendChild(main);
  return a;
}

function viewMine() {
  var root = el("div", "mine-hub");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "Mine"));
  root.appendChild(el("p", "measure", "Everything in your layer: the entries you saved, the collections you built, your journal, and your notes. Only you see any of this. It is kept apart from the sourced entries."));
  root.addEventListener("pointerdown", function (ev) {
    var t = ev.target.closest ? ev.target.closest("[data-nav-row]") : null;
    if (t) ev.preventDefault();
  });

  var favSec = mineSection("Favorites", "#/favorites");
  root.appendChild(favSec);
  apiSoft("/api/me/favorites").then(function (data) {
    var body = favSec._body;
    body.innerHTML = "";
    if (!data) { body.appendChild(el("p", "empty-note", "Your favorites could not be loaded.")); return; }
    var items = asArray(data, ["favorites", "entries", "results"])
      .map(function (raw) { return normEntry(raw.entry || raw); }).filter(function (e) { return e && e.id; });
    favSec._badge.hidden = false;
    favSec._badge.textContent = String(items.length);
    if (!items.length) { body.appendChild(el("p", "empty-note", "No favorites yet. Open any entry and choose Save as favorite.")); return; }
    items.slice(0, 5).forEach(function (e) {
      var prow = minePreviewRow("#/entry/" + escId(e.id), e.name,
        (e.volume_number != null ? "Volume " + e.volume_number : "") + (e.status === "built" ? " \u00B7 Full entry" : e.status === "catalog" ? " \u00B7 Catalog entry" : ""));
      var pd = wqDot("fav:" + e.id);
      if (pd) prow.querySelector(".mine-row-title").appendChild(pd);
      body.appendChild(prow);
    });
  });

  var colSec = mineSection("Collections", "#/collections");
  root.appendChild(colSec);
  apiSoft("/api/me/collections").then(function (data) {
    var body = colSec._body;
    body.innerHTML = "";
    if (!data) { body.appendChild(el("p", "empty-note", "Your collections could not be loaded.")); return; }
    var cols = asArray(data, ["collections", "results"]).slice()
      .sort(function (a, b) { return String(b.created_at || "").localeCompare(String(a.created_at || "")); });
    colSec._badge.hidden = false;
    colSec._badge.textContent = String(cols.length);
    if (!cols.length) { body.appendChild(el("p", "empty-note", "No collections yet. Create one from the Collections page.")); return; }
    cols.slice(0, 3).forEach(function (c) {
      var crow = minePreviewRow("#/collection/" + c.id, c.name || "Collection",
        c.item_count != null ? c.item_count + (c.item_count === 1 ? " entry" : " entries") : (c.description || ""));
      var cd = wqDot("collection:" + c.id);
      if (cd) crow.querySelector(".mine-row-title").appendChild(cd);
      body.appendChild(crow);
    });
  });

  var noteSec = mineSection("My notes", "#/notes");
  root.appendChild(noteSec);
  apiSoft("/api/me/notes?limit=200").then(function (data) {
    var body = noteSec._body;
    body.innerHTML = "";
    if (!data) { body.appendChild(el("p", "empty-note", "Your notes could not be loaded.")); return; }
    var notes = asArray(data, ["notes", "results"]);
    noteSec._badge.hidden = false;
    noteSec._badge.textContent = String(notes.length);
    if (!notes.length) { body.appendChild(el("p", "empty-note", "No notes yet. Open any entry and write one in its My layer section.")); return; }
    notes.slice(0, 3).forEach(function (n) {
      var when = n.updated_at || n.created_at;
      var nrow = minePreviewRow("#/entry/" + escId(n.entry_id),
        (n.body || n.text || "").split("\n")[0].slice(0, 80),
        when ? String(when).slice(0, 10) : "");
      var nd2 = wqDot("note:" + n.id);
      if (nd2) nrow.querySelector(".mine-row-title").appendChild(nd2);
      body.appendChild(nrow);
    });
  });

  /* Reading: the progress summary itself is the preview content, and
     the section leads to the full Reading page (N5). */
  var readSec = mineSection("Reading", "#/reading");
  root.appendChild(readSec);
  apiSoft("/api/me/progress").then(function (data) {
    var body = readSec._body;
    body.innerHTML = "";
    if (!data || !data.global) { body.appendChild(el("p", "empty-note", "Your reading progress could not be loaded.")); return; }
    readSec._badge.hidden = false;
    readSec._badge.textContent = String(data.global.total_read);
    body.appendChild(minePreviewRow("#/reading",
      data.global.total_read + " of " + data.global.total_built + " full entries read (" + data.global.percent_read + "%)",
      "Where you left off, and how much of each volume you have read."));
  });

  /* Lenses in Mine (L4): the management home. Rows apply WITHOUT the
     /use touch (T-15), and Delete is an inline confirm followed by
     the T-16a held-delete Undo treatment. */
  var lensSec = el("section", "mine-lenses");
  lensSec.appendChild(el("h2", null, "My lenses"));
  var lensBox = el("div");
  lensBox.appendChild(el("p", "loading", "Loading your lenses..."));
  lensSec.appendChild(lensBox);
  root.appendChild(lensSec);
  apiSoft("/api/me/lenses").then(function (data) {
    lensBox.innerHTML = "";
    if (!data) { lensBox.appendChild(el("p", "empty-note", "Your lenses could not be loaded.")); return; }
    var lenses = asArray(data, ["lenses", "results"]);
    if (!lenses.length) {
      lensBox.appendChild(el("p", "empty-note", "No lenses yet. A Lens is a saved search you can reopen in one tap. Save one from Filters after any search."));
      return;
    }
    lenses.forEach(function (lens) { lensBox.appendChild(mineLensRow(lens)); });
  });

  var exportBox = el("div", "mine-export");
  exportBox.appendChild(el("p", null, "Your notes can never be stranded here. Export any time."));
  var expBtn = el("button", "btn", "Download my personal layer (JSON)"); expBtn.type = "button";
  expBtn.addEventListener("click", exportPersonalLayer);
  exportBox.appendChild(expBtn);
  root.appendChild(exportBox);
  setView(root, "Mine");
}

/* ---------- views: reading (N5 + T-15) ---------- */
/* Per-volume read progress and the Continue list. Read state is a
   derived fact (T-14): both sections read it fresh from the API, and
   Mark as unread removes the row outright rather than flagging it. */
function viewReading() {
  var root = el("div", "mine-hub");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "Reading"));
  root.appendChild(el("p", "measure", "What you have opened, where you left off, and how much of each volume you have read. Only you see this."));

  var contSec = el("section");
  contSec.appendChild(el("h2", null, "Continue reading"));
  var contBox = el("div");
  contBox.appendChild(el("p", "loading", "Loading your place in the book..."));
  contSec.appendChild(contBox);
  root.appendChild(contSec);

  var progSec = el("section");
  progSec.appendChild(el("h2", null, "Progress by volume"));
  var progBox = el("div");
  progBox.appendChild(el("p", "loading", "Loading your progress..."));
  progSec.appendChild(progBox);
  root.appendChild(progSec);
  setView(root, "Reading");

  function loadContinue() {
    api("/api/me/continue").then(function (data) {
      var items = asArray(data, ["recently_read", "entries", "items", "results"]);
      contBox.innerHTML = "";
      if (!items.length) {
        contBox.appendChild(el("p", "empty-note", "Nothing in progress. Open any entry and it will wait for you here."));
        return;
      }
      items.forEach(function (raw) {
        var e = normEntry(raw.entry || raw);
        if (!e || !e.id) return;
        var row = el("article", "card reading-row");
        var h = el("h3");
        var a = el("a", null, e.name);
        a.href = "#/entry/" + escId(e.id) + "?resume=1";
        h.appendChild(a); row.appendChild(h);
        var meta = el("div", "meta-row");
        if (e.volume_number != null) meta.appendChild(el("span", null, "Volume " + e.volume_number + (e.volume_title ? ": " + e.volume_title : "")));
        if (raw.read_at) meta.appendChild(el("span", null, "Last read " + String(raw.read_at).slice(0, 10)));
        if (typeof raw.scroll_fraction === "number") meta.appendChild(el("span", null, "Left off at " + Math.round(raw.scroll_fraction * 100) + "%"));
        if (meta.children.length) row.appendChild(meta);
        var rdot = wqDot("read:" + e.id);
        if (rdot) row.querySelector("h3").appendChild(rdot);
        var acts = el("div", "my-actions");
        var un = el("button", "btn btn-small", "Mark as unread"); un.type = "button";
        un.addEventListener("click", function () {
          api("/api/me/read/" + escId(e.id), { method: "DELETE" }).then(function (res) {
            if (res && res.__queued) {
              /* Queued on this device: the row leaves the list now;
                 the counts catch up when the flush lands. */
              row.remove();
              return;
            }
            toast("Marked as unread.");
            loadContinue();
            loadProgress();
          }).catch(function (err) {
            /* T-13: the server's reason, not a generic line. */
            toast(err && err.fromServer ? err.serverMessage : "That change could not be saved.");
          });
        });
        acts.appendChild(un);
        row.appendChild(acts);
        contBox.appendChild(row);
      });
    }).catch(function (err) { contBox.innerHTML = ""; contBox.appendChild(errorBox("Continue reading could not be loaded", err, "#/reading")); });
  }

  function loadProgress() {
    api("/api/me/progress").then(function (data) {
      var vols = asArray(data, ["volumes", "results"]);
      progBox.innerHTML = "";
      if (data && data.global) {
        progBox.appendChild(el("p", null, data.global.total_read + " of " + data.global.total_built + " full entries read across the book (" + data.global.percent_read + "%)."));
      }
      if (!vols.length) { progBox.appendChild(el("p", "empty-note", "No reading progress yet.")); return; }
      vols.forEach(function (v) {
        var row = el("div", "progress-row");
        var top = el("div", "progress-top");
        top.appendChild(el("span", "progress-title", "Volume " + toRoman(v.volume_number) + " \u00B7 " + v.title));
        /* N5: the count line says "read"; the Browse bar says "built".
           The labels keep the two bars from being mistaken for each
           other. */
        top.appendChild(el("span", "progress-count", v.read_entries + " of " + v.built_entries + " read"));
        row.appendChild(top);
        var bar = el("div", "read-bar");
        bar.setAttribute("role", "img");
        bar.setAttribute("aria-label", v.percent_read + "% read of Volume " + toRoman(v.volume_number));
        var fill = el("div", "read-bar-fill");
        fill.style.width = v.percent_read + "%";
        bar.appendChild(fill);
        row.appendChild(bar);
        progBox.appendChild(row);
      });
    }).catch(function (err) { progBox.innerHTML = ""; progBox.appendChild(errorBox("Your progress could not be loaded", err, "#/reading")); });
  }

  loadContinue();
  loadProgress();
}

/* N4: the notes aggregate is grouped by entry. The API returns
   notes newest first (updated_at desc), so grouping by first
   appearance orders the entry groups by their most recent note and
   keeps each group's notes newest first, with no extra sorting. */
function viewNotes() {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "My notes"));
  root.appendChild(el("p", "measure", "Every note in your layer, gathered under the entry it belongs to. Tap a note to read it in full, change it, or remove it."));
  var errArea = el("p", "my-error");
  errArea.setAttribute("role", "alert");
  errArea.hidden = true;
  root.appendChild(errArea);
  function showError(err, fallback) {
    errArea.textContent = serverReason(err, fallback);
    errArea.hidden = false;
  }
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Loading your notes..."));
  root.appendChild(wrap);
  setView(root, "My notes");
  api("/api/me/notes?limit=200").then(function (data) {
    var notes = asArray(data, ["notes", "results"]);
    /* Queued new notes join their entry's group at the head, marked
       waiting; an entry with only a waiting note gets a group too. */
    var pendingByEntry = {};
    wqRead().filter(function (it) { return it.method === "POST" && it.path === "/api/me/notes" && it.body && it.body.entry_id; })
      .forEach(function (it) {
        var eid = it.body.entry_id;
        if (!pendingByEntry[eid]) pendingByEntry[eid] = [];
        pendingByEntry[eid].push({ id: it.id, entry_id: eid, body: it.body.body || "", created_at: new Date(it.ts).toISOString(), __pending: true });
      });
    wrap.innerHTML = "";
    if (!notes.length && !Object.keys(pendingByEntry).length) {
      wrap.appendChild(el("p", "empty-note", "No notes yet. Open any entry and write your first note in its My layer section."));
      var browse = el("a", "btn", "Browse by volume"); browse.href = "#/browse";
      wrap.appendChild(browse);
      return;
    }
    var groups = [], byEntry = {};
    notes.forEach(function (n) {
      if (!byEntry[n.entry_id]) { byEntry[n.entry_id] = []; groups.push(n.entry_id); }
      byEntry[n.entry_id].push(n);
    });
    Object.keys(pendingByEntry).forEach(function (eid) {
      if (!byEntry[eid]) { byEntry[eid] = []; groups.unshift(eid); }
      byEntry[eid] = pendingByEntry[eid].concat(byEntry[eid]);
    });
    /* Entry names for the group headers, capped so a long history
       does not fan out into hundreds of requests. */
    var names = {};
    var nameJobs = groups.slice(0, 24).map(function (eid) {
      return apiSoft("/api/entries/" + escId(eid)).then(function (raw) {
        var e = raw ? normEntry(raw) : null;
        if (e && e.name) names[eid] = e.name;
      });
    });
    var listBox = el("div");
    if (notes.length >= 10) {
      var filterWrap = el("div", "filter-wrap");
      var filter = el("input", "filter-input");
      filter.type = "search";
      filter.placeholder = "Search within notes";
      filter.setAttribute("aria-label", "Search within notes");
      filter.addEventListener("input", function () { paint(filter.value.trim().toLowerCase()); });
      filterWrap.appendChild(filter);
      wrap.appendChild(filterWrap);
    }
    wrap.appendChild(listBox);
    function noteRow(n) {
      var item = el("div", "note-item mine-note");
      var bodyText = n.body || n.text || "";
      var when = n.updated_at || n.created_at;
      var head = el("button", "note-toggle"); head.type = "button";
      head.setAttribute("aria-expanded", "false");
      if (when) head.appendChild(el("time", null, String(when).slice(0, 10)));
      var preview = el("span", "note-preview clamp-2", bodyText);
      head.appendChild(preview);
      if (n.__pending) head.appendChild(syncDotEl());
      else { var nd = wqDot("note:" + n.id); if (nd) head.appendChild(nd); }
      item.appendChild(head);
      var full = el("div", "note-full");
      full.hidden = true;
      full.appendChild(el("p", null, bodyText));
      var acts = el("div", "my-actions");
      var editBtn = el("button", "btn btn-small", "Edit"); editBtn.type = "button";
      editBtn.addEventListener("click", function () {
        full.innerHTML = "";
        var ta = el("textarea");
        ta.value = bodyText;
        ta.setAttribute("aria-label", "Edit note");
        full.appendChild(ta);
        var editRow = el("div", "my-actions");
        var saveBtn = el("button", "btn btn-small btn-primary", "Save"); saveBtn.type = "button";
        var cancelBtn = el("button", "btn btn-small btn-quiet", "Cancel"); cancelBtn.type = "button";
        cancelBtn.addEventListener("click", function () { viewNotes(); });
        saveBtn.addEventListener("click", function () {
          api("/api/me/notes/" + n.id, { method: "PUT", body: { body: ta.value } }).then(function (res) {
            if (res && res.__queued) {
              /* Queued on this device: the words change here at
                 once, and the row's dot carries the waiting state
                 until the flush lands the edit. */
              n.body = ta.value;
              preview.textContent = ta.value;
              full.innerHTML = "";
              full.appendChild(el("p", null, ta.value));
              full.appendChild(acts);
              var qd = wqDot("note:" + n.id);
              if (qd) head.appendChild(qd);
              return;
            }
            toast("Note updated.");
            viewNotes();
          }).catch(function (err) { showError(err, "That note could not be saved."); });
        });
        editRow.appendChild(saveBtn); editRow.appendChild(cancelBtn);
        full.appendChild(editRow);
        ta.focus();
      });
      var delBtn = el("button", "btn btn-small btn-danger", "Delete"); delBtn.type = "button";
      delBtn.addEventListener("click", function () {
        /* T-16a, on the shared note-delete machinery: instant in the
           UI, the DELETE held for the Undo window. */
        item.remove();
        var pending = { timer: null };
        pendingNoteDeletes[n.id] = pending;
        pending.timer = window.setTimeout(function () {
          delete pendingNoteDeletes[n.id];
          performNoteDelete(n.id).catch(function (err) {
            showError(err, "That note could not be deleted.");
            if ((location.hash || "").indexOf("#/notes") === 0) viewNotes();
          });
        }, 5000);
        toast("Note removed.", {
          actionLabel: "Undo",
          duration: 5000,
          onAction: function () {
            window.clearTimeout(pending.timer);
            delete pendingNoteDeletes[n.id];
            if ((location.hash || "").indexOf("#/notes") === 0) viewNotes();
          }
        });
      });
      acts.appendChild(editBtn); acts.appendChild(delBtn);
      /* A waiting note has no server id yet: text only, no actions. */
      if (!n.__pending) full.appendChild(acts);
      item.appendChild(full);
      head.addEventListener("click", function () {
        var open = full.hidden;
        full.hidden = !open;
        preview.classList.toggle("clamp-2", !open);
        head.setAttribute("aria-expanded", String(open));
      });
      return item;
    }
    function paint(q) {
      listBox.innerHTML = "";
      var anyShown = false;
      groups.forEach(function (eid) {
        var groupNotes = byEntry[eid].filter(function (n) {
          if (!q) return true;
          var inBody = (n.body || n.text || "").toLowerCase().indexOf(q) >= 0;
          var inName = (names[eid] || "").toLowerCase().indexOf(q) >= 0;
          return inBody || inName;
        });
        if (!groupNotes.length) return;
        anyShown = true;
        var sec = el("section", "notes-group");
        var head = el("h2", "section-head");
        var link = el("a", null, names[eid] || "Open the entry");
        link.href = "#/entry/" + escId(eid);
        head.appendChild(link);
        head.appendChild(el("span", "count-badge", String(groupNotes.length)));
        sec.appendChild(head);
        groupNotes.forEach(function (n) { sec.appendChild(noteRow(n)); });
        listBox.appendChild(sec);
      });
      if (!anyShown) listBox.appendChild(el("p", "empty-note", "No notes match that search."));
    }
    Promise.all(nameJobs).then(function () { paint(""); });
    paint("");
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("Your notes could not be loaded", err, "#/notes")); });
}

/* ---------- global chrome: top bar, bottom nav, reader sheet, offline ---------- */
var readerReturnFocus = null;
function openReaderSheet() {
  var panel = document.getElementById("readerPanel");
  var backdrop = document.getElementById("readerBackdrop");
  readerReturnFocus = document.activeElement;
  panel.hidden = false;
  backdrop.hidden = false;
  var first = panel.querySelector("input");
  if (first) first.focus();
}
function closeReaderSheet() {
  var panel = document.getElementById("readerPanel");
  var backdrop = document.getElementById("readerBackdrop");
  if (panel.hidden) return;
  panel.hidden = true;
  backdrop.hidden = true;
  if (readerReturnFocus && readerReturnFocus.focus) readerReturnFocus.focus();
}
function initChrome() {
  applySettings();
  /* S2: arriving through the Search tab (or the header search button)
     with no query is the one arrival that raises the keyboard. The tab
     click plants a flag the search view consumes; if the reader is
     already on the search view, focus moves straight away. */
  document.querySelectorAll('a[href="#/search"]').forEach(function (a) {
    a.addEventListener("click", function () {
      try { sessionStorage.setItem("bos-focus-search", "1"); } catch (e) {}
      var input = document.getElementById("searchInput");
      if (input && !parseHash().params.get("q")) { try { input.focus({ preventScroll: true }); } catch (e) { input.focus(); } }
    });
  });
  /* T-4 (AGENTS.md, Android lane PRs #912/#914): Android WebView below
     Chromium 140 returns env(safe-area-inset-bottom) as 0 while
     edge-to-edge is mandatory, so the bottom nav and sheets consume
     the --bos-safe-bottom variable instead of env() directly. When
     env() reports 0 on an Android WebView or Chrome user agent, the
     variable is set from the measured viewport shortfall. The test rig
     cannot prove this class; it closes on Kyle's real phone. */
  (function () {
    var ua = navigator.userAgent || "";
    if (!/Android/.test(ua) || !(/; wv\)/.test(ua) || /Chrome\//.test(ua))) return;
    var probe = document.createElement("div");
    probe.style.cssText = "position:fixed;left:0;bottom:0;width:0;height:0;padding-bottom:env(safe-area-inset-bottom);visibility:hidden;pointer-events:none;";
    document.body.appendChild(probe);
    var envVal = probe.getBoundingClientRect().height;
    probe.remove();
    if (envVal > 0) return;
    var vv = window.visualViewport;
    var measured = vv ? Math.round(window.innerHeight - vv.height) : 0;
    if (measured > 0) document.documentElement.style.setProperty("--bos-safe-bottom", measured + "px");
  })();
  var panel = document.getElementById("readerPanel");
  document.getElementById("readerBtn").addEventListener("click", openReaderSheet);
  document.getElementById("readerClose").addEventListener("click", closeReaderSheet);
  document.getElementById("readerBackdrop").addEventListener("click", closeReaderSheet);
  panel.addEventListener("change", function (ev) {
    var n = ev.target.name;
    if (n === "theme" || n === "font" || n === "fontsize") { settings[n] = ev.target.value; applySettings(); }
  });
  document.getElementById("previewClose").addEventListener("click", closePreview);
  document.addEventListener("keydown", function (ev) { if (ev.key === "Escape") { closePreview(); closeReaderSheet(); } });

  var strip = document.getElementById("offlineStrip");
  function setOffline() { paintSyncStrip(); }
  window.addEventListener("online", function () { setOffline(); wqFlush(); });
  window.addEventListener("offline", setOffline);
  /* The strip transports, never transacts (T-12): tapping it is
     the reader asking for the sync attempt itself. */
  strip.addEventListener("click", function () { wqFlush(); });
  setOffline();

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("/sw.js").catch(function () { /* app still works online */ });
    });
  }
}

/* Bottom nav: which tab owns the current route. Entry and atlas pages are
   book content reached through Browse or Search, so they light Browse;
   the intention and material doors light Home, where the doors live. */
function tabForRoute(p) {
  if (!p.length) return "home";
  switch (p[0]) {
    case "browse": case "volume": case "entry": case "atlas": return "browse";
    case "search": return "search";
    case "journal": return "journal";
    case "mine": case "favorites": case "collections": case "collection": case "notes": case "reading": return "mine";
    default: return "home";
  }
}
function updateBottomNav(p) {
  var active = tabForRoute(p);
  document.querySelectorAll(".bottom-nav .tab").forEach(function (t) {
    if (t.getAttribute("data-tab") === active) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  });
}

/* ---------- scroll memory (G5 / E10) ----------
   Scroll positions are remembered per route (query stripped) in
   sessionStorage. Entry pages restore on a return visit: browser Back
   (popstate) or coming back from that entry's own atlas. Fresh direct
   opens always start at the top. */
var lastHashSeen = "";
var navWasPop = false;
window.addEventListener("popstate", function () { navWasPop = true; });
function scrollKeyFor(hash) { return String(hash || "").split("?")[0]; }
function saveScrollFor(hash) {
  if (!hash) return;
  try {
    var m = JSON.parse(sessionStorage.getItem("bos-scroll") || "{}");
    m[scrollKeyFor(hash)] = window.scrollY;
    sessionStorage.setItem("bos-scroll", JSON.stringify(m));
  } catch (e) { /* memory is a nicety */ }
}
function savedScrollFor(hash) {
  try {
    var m = JSON.parse(sessionStorage.getItem("bos-scroll") || "{}");
    var v = m[scrollKeyFor(hash)];
    return typeof v === "number" ? v : null;
  } catch (e) { return null; }
}

/* ---------- router ---------- */
function parseHash() {
  var raw = location.hash.replace(/^#/, "") || "/";
  var qi = raw.indexOf("?");
  var path = qi >= 0 ? raw.slice(0, qi) : raw;
  var params = new URLSearchParams(qi >= 0 ? raw.slice(qi + 1) : "");
  var parts = path.split("/").filter(function (s) { return s.length; }).map(function (s) { return decodeURIComponent(s); });
  return { parts: parts, params: params };
}
function route() {
  flushPendingNoteDeletes();
  flushPendingLensDeletes();
  flushPendingFavoriteDeletes();
  flushHeldDeletes();
  /* The Today sheet and the Lens name sheet live on document.body;
     a navigation ends them. */
  document.querySelectorAll(".today-sheet, .today-backdrop, .lens-sheet, .sheet-top-backdrop").forEach(function (n) { n.remove(); });
  saveScrollFor(lastHashSeen);
  var wasPop = navWasPop;
  navWasPop = false;
  closePreview();
  var r = parseHash();
  var p = r.parts;
  updateBottomNav(p);
  var thisHash = location.hash;
  if (p[0] === "entry" && p[1]) {
    var eid = p.slice(1).join("/");
    var fromOwnAtlas = lastHashSeen.indexOf("#/atlas/") === 0
      && decodeURIComponent(lastHashSeen.slice(8).split("?")[0]) === eid;
    var restoreY = (wasPop || fromOwnAtlas) ? savedScrollFor("#/entry/" + eid) : null;
    lastHashSeen = thisHash;
    return viewEntry(eid, r.params, { restoreY: restoreY });
  }
  lastHashSeen = thisHash;
  if (!p.length) return viewHome();
  if (p[0] === "browse") return viewBrowse();
  if (p[0] === "volume" && p[1]) return viewVolume(p[1], r.params, { restoreY: wasPop ? savedScrollFor("#/volume/" + p[1]) : null });
  if (p[0] === "search") return viewSearch(r.params, { restoreY: wasPop ? savedScrollFor("#/search") : null });
  if (p[0] === "intentions") return viewIntentions();
  if (p[0] === "intention" && p[1]) return viewIntention(p[1]);
  if (p[0] === "materials") return viewMaterials(p[1]);
  if (p[0] === "atlas" && p[1]) return viewAtlas(p.slice(1).join("/"), r.params);
  if (p[0] === "mine") return viewMine();
  if (p[0] === "reading") return viewReading();
  if (p[0] === "notes") return viewNotes();
  if (p[0] === "favorites") return viewFavorites();
  if (p[0] === "collections") return viewCollections(r.params);
  if (p[0] === "collection" && p[1] && p[2] === "print") return viewCollectionPrint(p[1], r.params);
  if (p[0] === "collection" && p[1]) return viewCollection(p[1]);
  if (p[0] === "journal" && p[1] === "patterns") return viewJournalPatterns();
  if (p[0] === "journal") return viewJournal(r.params);
  if (p[0] === "trail" && p[1]) return viewTrail(p[1]);
  var root = el("div");
  root.appendChild(el("h1", null, "That page is not in this book"));
  root.appendChild(el("p", null, "The link may be old, or the page may not be written yet."));
  var a = el("a", "btn btn-primary", "Back to the home doors"); a.href = "#/"; root.appendChild(a);
  setView(root, "Not found");
}
window.addEventListener("hashchange", route);
initChrome();
route();
/* Anything this device queued while away gets its first replay
   attempt as the book opens. */
wqFlush();
