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
function toast(msg) {
  var t = document.getElementById("toast");
  t.textContent = msg; t.hidden = false;
  window.clearTimeout(toast._h);
  toast._h = window.setTimeout(function () { t.hidden = true; }, 3400);
}
function api(path, opts) {
  opts = opts || {};
  var init = { method: opts.method || "GET", headers: { "Accept": "application/json" } };
  if (opts.body != null) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(opts.body); }
  return fetch(path, init).then(function (res) {
    if (!res.ok) throw new Error("Request failed (" + res.status + ") for " + path);
    if (res.status === 204) return null;
    var ct = res.headers.get("content-type") || "";
    return ct.indexOf("json") >= 0 ? res.json() : res.text();
  });
}
function apiSoft(path) { return api(path).catch(function () { return null; }); }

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
var settings = { theme: "light", font: "serif", fontsize: "medium" };
try {
  var saved = JSON.parse(localStorage.getItem("bos-settings") || "null");
  if (saved) settings = Object.assign(settings, saved);
  else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) settings.theme = "dark";
} catch (e) { /* keep defaults */ }
function applySettings() {
  var h = document.documentElement;
  h.setAttribute("data-theme", settings.theme);
  h.setAttribute("data-font", settings.font);
  h.setAttribute("data-fontsize", settings.fontsize);
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", settings.theme === "dark" ? "#171a16" : "#f7f1e3");
  try { localStorage.setItem("bos-settings", JSON.stringify(settings)); } catch (e) {}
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
    count: v.count != null ? v.count : (v.entry_count != null ? v.entry_count : v.total)
  };
}
function normEntry(raw) {
  if (!raw) return null;
  var e = raw.entry && typeof raw.entry === "object" ? Object.assign({}, raw.entry) : Object.assign({}, raw);
  e.correspondences = parseMaybe(e.correspondences != null ? e.correspondences : e.correspondences_json, {});
  e.safety = parseMaybe(e.safety != null ? e.safety : e.safety_json, {});
  e.aliases = parseMaybe(e.aliases != null ? e.aliases : e.aliases_json, []);
  e.sections = parseMaybe(e.sections != null ? e.sections : e.sections_json, {});
  if (!Array.isArray(e.aliases)) e.aliases = e.aliases ? [String(e.aliases)] : [];
  e.images = raw.images || e.images || [];
  e.claims = raw.claims || e.claims || [];
  e.sources = raw.sources || e.sources || [];
  e.my = raw.my || e.my || null;
  e.prev = raw.prev || e.prev || null;
  e.next = raw.next || e.next || null;
  e.volume_number = e.volume_number != null ? e.volume_number : e.volume;
  e.volume_title = e.volume_title || (raw.volume ? raw.volume.title : null);
  e.edges_out = normEdges(raw.edges_out || e.edges_out, "out");
  e.edges_in = normEdges(raw.edges_in || e.edges_in, "in");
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
      id: other.id || item.target_entry_id || item.source_entry_id || "",
      name: other.name || other.title || item.target_entry_id || item.source_entry_id || "Entry",
      summary: other.summary || "",
      volume_number: other.volume_number != null ? other.volume_number : other.volume,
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
function safetyInfo(e) {
  var s = e.safety || {};
  var parts = [];
  ["toxicity", "pets", "pregnancy", "internal_use", "lookalikes", "notes", "allergies", "handling"].forEach(function (k) {
    if (s[k]) parts.push({ label: titleCase(k), value: String(s[k]) });
  });
  Object.keys(s).forEach(function (k) {
    if (parts.some(function (p) { return p.label === titleCase(k); })) return;
    if (s[k]) parts.push({ label: titleCase(k), value: Array.isArray(s[k]) ? s[k].join(", ") : String(s[k]) });
  });
  var level = e.safety_level || (parts.length ? "caution" : null);
  if (!parts.length && (!level || level === "none")) return null;
  return { level: level || "caution", parts: parts };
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
function corrLink(pair) {
  var a = el("a", "tag", pair.value);
  var facetKeys = { element: "element", planet: "planet", intention: "intention" };
  var q = {};
  if (facetKeys[pair.key]) q[facetKeys[pair.key]] = pair.value; else q.q = pair.value;
  a.href = "#/search?" + new URLSearchParams(q).toString();
  a.title = titleCase(pair.key) + ": " + pair.value;
  return a;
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
  var card = el("article", "card" + (opts.clampSummary ? " card-clamp" : ""));
  var h = el("h3");
  var a = el("a", null, e.name);
  a.href = "#/entry/" + escId(e.id);
  a.setAttribute("data-preview", e.id);
  h.appendChild(a); card.appendChild(h);
  var meta = el("div", "meta-row");
  if (!opts.hideVolume && e.volume_number != null) meta.appendChild(el("span", null, "Volume " + e.volume_number + (e.volume_title ? ": " + e.volume_title : "")));
  if (e.category) meta.appendChild(el("span", null, e.category));
  if (e.latin_name) { var li = el("span", null, e.latin_name); li.style.fontStyle = "italic"; meta.appendChild(li); }
  var badge = safetyBadge(e.safety_level);
  if (badge) { var b = el("span", "safety-icon", badge); meta.appendChild(b); }
  if (meta.children.length) card.appendChild(meta);
  if (e.summary) card.appendChild(el("p", "summary", e.summary));
  var pairs = corrPairs(e, 3);
  if (pairs.length) {
    var row = el("p");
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
    volumesCachePromise = apiSoft("/api/volumes").then(function (data) {
      return asArray(data, ["volumes", "results"]).map(normVolume);
    });
  }
  return volumesCachePromise;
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
function openPreview(id, fromEl) {
  previewReturnFocus = fromEl || document.activeElement;
  var pc = document.getElementById("previewCard");
  var body = document.getElementById("previewBody");
  body.innerHTML = ""; body.appendChild(el("p", "loading", "Loading preview..."));
  pc.hidden = false;
  document.getElementById("previewClose").focus();
  api("/api/entries/" + escId(id)).then(function (raw) {
    var e = normEntry(raw);
    body.innerHTML = "";
    var h = el("h2", null, e.name); h.id = "previewTitle"; body.appendChild(h);
    var meta = el("div", "meta-row");
    if (e.volume_number != null) meta.appendChild(el("span", null, "Volume " + e.volume_number));
    if (e.category) meta.appendChild(el("span", null, e.category));
    var badge = safetyBadge(e.safety_level);
    if (badge) meta.appendChild(el("span", "safety-icon", badge));
    body.appendChild(meta);
    if (e.summary) body.appendChild(el("p", null, e.summary));
    var pairs = corrPairs(e, 4);
    if (pairs.length) {
      var row = el("p");
      pairs.forEach(function (p) { row.appendChild(corrLink(p)); row.appendChild(document.createTextNode(" ")); });
      body.appendChild(row);
    }
    var open = el("a", "btn btn-primary", "Open this entry");
    open.href = "#/entry/" + escId(e.id);
    open.addEventListener("click", closePreview);
    body.appendChild(open);
  }).catch(function () {
    body.innerHTML = "";
    body.appendChild(el("p", null, "This preview could not be loaded. You can still open the entry directly."));
    var open = el("a", "btn btn-primary", "Open this entry");
    open.href = "#/entry/" + escId(id);
    open.addEventListener("click", closePreview);
    body.appendChild(open);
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

/* ---------- views: home ---------- */
function viewHome() {
  var root = el("div");
  root.appendChild(el("h1", null, "The Ultimate Book of Shadows"));
  var intro = el("p", "lead-summary measure", "Four doors into the same book. Browse it in order, start from what you need, start from what you have, or search the whole text.");
  root.appendChild(intro);

  var today = el("section"); today.setAttribute("aria-label", "Today");
  var strip = el("div", "today-strip"); strip.appendChild(el("span", null, "Loading today..."));
  today.appendChild(strip); root.appendChild(today);
  apiSoft("/api/today").then(function (t) {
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
  });

  var doors = el("div", "doors");
  [
    { kicker: "Door one", title: "Browse by Volume", text: "Read the book in its own order, volume by volume, the way it was written.", href: "#/browse" },
    { kicker: "Door two", title: "Start from an Intention", text: "Begin with what you want to do: protect, heal, attract, banish, dream, divine, and more.", href: "#/intentions" },
    { kicker: "Door three", title: "Start from a Material", text: "Begin with what is already in your hands: an herb, a stone, a color, a day, a moon phase.", href: "#/materials" },
    { kicker: "Door four", title: "Search", text: "Search names, folk names, Latin names, intentions, and the full text of every entry.", href: "#/search" }
  ].forEach(function (d) {
    var a = el("a", "door"); a.href = d.href;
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
  apiSoft("/api/facets").then(function (f) {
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
      mapSec.appendChild(row);
    }
    chipRow("Planets", f.planets || f.planet, "planet");
    chipRow("Elements", f.elements || f.element, "element");
  });

  var contWrap = el("section"); contWrap.id = "continueRail"; contWrap.hidden = true;
  contWrap.appendChild(el("h2", null, "Continue reading"));
  var rail = el("div", "rail"); contWrap.appendChild(rail); root.appendChild(contWrap);
  apiSoft("/api/me/continue").then(function (data) {
    var items = asArray(data, ["entries", "items", "continue", "results"]);
    if (!items.length) return;
    items.slice(0, 8).forEach(function (e) { rail.appendChild(entryCard(e)); });
    contWrap.hidden = false;
  });

  var volSection = el("section"); volSection.id = "volumes";
  volSection.appendChild(el("h2", null, "Browse by Volume"));
  var list = el("ul", "volume-grid");
  for (var si = 0; si < 4; si++) { var sli = el("li"); sli.appendChild(el("div", "skel skel-row")); list.appendChild(sli); }
  volSection.appendChild(list); root.appendChild(volSection);
  setView(root, "Home");
  fillVolumeList(list);
}

/* Shared by Home and the Browse tab: the canonical 18-volume list. */
function fillVolumeList(list) {
  api("/api/volumes").then(function (data) {
    var vols = asArray(data, ["volumes", "results"]).map(normVolume);
    list.innerHTML = "";
    vols.sort(function (a, b) { return (a.number || 0) - (b.number || 0); });
    vols.forEach(function (v) {
      var li = el("li", "volume-item");
      var a = el("a"); a.href = "#/volume/" + v.number;
      a.appendChild(el("span", "v-num", "Volume " + v.number));
      a.appendChild(el("span", "v-title", v.title));
      if (v.subtitle) a.appendChild(el("span", null, v.subtitle));
      if (v.count != null) a.appendChild(el("span", "v-count", v.count + " entries"));
      li.appendChild(a); list.appendChild(li);
    });
    if (!vols.length) list.appendChild(el("li", null, "No volumes returned yet."));
  }).catch(function (err) { list.innerHTML = ""; list.appendChild(el("li", null, "Volumes could not be loaded. " + err.message)); });
}

/* ---------- views: browse (the volume list as its own tab) ---------- */
function viewBrowse() {
  var root = el("div");
  root.appendChild(el("h1", null, "Browse by Volume"));
  root.appendChild(el("p", "lead-summary measure", "The whole book in its own order. Open a volume to read it entry by entry, the way it was written."));
  var list = el("ul", "volume-grid");
  for (var si = 0; si < 6; si++) { var sli = el("li"); sli.appendChild(el("div", "skel skel-row")); list.appendChild(sli); }
  root.appendChild(list);
  setView(root, "Browse by Volume");
  fillVolumeList(list);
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
function viewVolume(num, params) {
  var root = el("div");
  var bc = el("nav", "breadcrumb"); bc.setAttribute("aria-label", "Breadcrumb");
  bc.innerHTML = ""; var home = el("a", null, "Home"); home.href = "#/"; bc.appendChild(home);
  bc.appendChild(document.createTextNode(" \u203A Volume " + num));
  root.appendChild(bc);
  var h = el("h1", null, "Volume " + num); root.appendChild(h);
  if (VOLUME_INTROS[num]) root.appendChild(el("p", "volume-intro", VOLUME_INTROS[num]));
  var status = el("p", "loading", "Loading entries..."); root.appendChild(status);
  var list = el("ul", "card-list card-list-compact"); root.appendChild(list);
  skeletonRowList(5, list);
  var pager = el("div", "prev-next"); root.appendChild(pager);
  setView(root, "Volume " + num);
  var offset = parseInt(params.get("offset") || "0", 10) || 0;
  var limit = 100;
  Promise.all([
    apiSoft("/api/volumes"),
    api("/api/volumes/" + escId(num) + "/entries?limit=" + limit + "&offset=" + offset)
  ]).then(function (res) {
    var vols = asArray(res[0], ["volumes", "results"]).map(normVolume);
    var v = vols.filter(function (x) { return String(x.number) === String(num); })[0];
    if (v) h.textContent = "Volume " + v.number + ": " + v.title;
    var data = res[1];
    var items = asArray(data, ["entries", "items", "results"]);
    var total = (data && typeof data === "object" && data.total != null) ? data.total : null;
    status.remove();
    list.innerHTML = "";
    if (!items.length) { list.appendChild(el("li", "empty-note", "No entries in this volume yet.")); return; }
    var byCat = {};
    items.forEach(function (e) { var c = (normEntry(e) || {}).category || ""; (byCat[c] = byCat[c] || []).push(e); });
    Object.keys(byCat).sort().forEach(function (cat) {
      if (cat) { var li = el("li"); li.appendChild(el("h2", null, cat)); list.appendChild(li); }
      byCat[cat].forEach(function (e) { var li2 = el("li"); li2.appendChild(entryCard(e, { hideVolume: true, clampSummary: true })); list.appendChild(li2); });
    });
    if (offset > 0) { var prev = el("a", null, "Previous entries"); prev.href = "#/volume/" + num + "?offset=" + Math.max(0, offset - limit); pager.appendChild(prev); }
    if ((total != null && offset + items.length < total) || items.length === limit) {
      var next = el("a", null, "More entries"); next.href = "#/volume/" + num + "?offset=" + (offset + limit); pager.appendChild(next);
    }
    if (total != null) root.insertBefore(el("p", "meta-row", "Showing " + (offset + 1) + " to " + (offset + items.length) + " of " + total), list);
  }).catch(function (err) { list.innerHTML = ""; status.replaceWith(errorBox("This volume could not be loaded", err, "#/volume/" + num)); });
}

/* ---------- views: entry ---------- */
function viewEntry(id) {
  var root = el("div");
  root.appendChild(skeletonEntry());
  setView(root, "Entry");
  api("/api/entries/" + escId(id)).then(function (raw) {
    renderEntry(root, normEntry(raw));
  }).catch(function (err) { root.innerHTML = ""; root.appendChild(errorBox("This entry could not be loaded", err, "#/entry/" + escId(id))); });
  /* Mark as read for the Continue reading rail. Best effort only. */
  fetch("/api/me/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entry_id: id }) }).catch(function () {});
}

function renderEntry(root, e) {
  root.innerHTML = "";
  /* Breadcrumb */
  var bc = el("nav", "breadcrumb"); bc.setAttribute("aria-label", "Breadcrumb");
  var home = el("a", null, "Home"); home.href = "#/"; bc.appendChild(home);
  bc.appendChild(document.createTextNode(" \u203A "));
  if (e.volume_number != null) {
    var va = el("a", null, "Volume " + e.volume_number + (e.volume_title ? ": " + e.volume_title : ""));
    va.href = "#/volume/" + e.volume_number; bc.appendChild(va);
    bc.appendChild(document.createTextNode(" \u203A "));
  }
  if (e.category) { bc.appendChild(document.createTextNode(e.category + " \u203A ")); }
  bc.appendChild(document.createTextNode(e.name));
  root.appendChild(bc);

  /* Session trail: record this visit, then show the path so far. */
  trailPush(e.id, e.name);
  var pathStrip = trailStrip();
  if (pathStrip) root.appendChild(pathStrip);

  /* Title block */
  var head = el("header", "entry-head");
  head.appendChild(el("h1", null, e.name));
  if (e.latin_name || e.aliases.length || e.pronunciation) {
    var al = el("p", "aliases");
    if (e.latin_name) { var s = el("span", "latin", e.latin_name); al.appendChild(s); }
    if (e.aliases.length) { if (e.latin_name) al.appendChild(document.createTextNode(" \u00B7 ")); al.appendChild(document.createTextNode("Also called: " + e.aliases.join(", "))); }
    head.appendChild(al);
    if (e.pronunciation) head.appendChild(el("p", "pronunciation", "Say: " + e.pronunciation));
  }
  var meta = el("div", "meta-row");
  if (e.tradition) meta.appendChild(el("span", null, "Tradition: " + e.tradition));
  if (e.evidence_grade) meta.appendChild(el("span", null, "Evidence: " + e.evidence_grade));
  if (e.closed_practice) meta.appendChild(el("span", null, "Closed practice: handle with respect, read before doing"));
  if (meta.children.length) head.appendChild(meta);
  root.appendChild(head);

  /* Context line for entries with no summary yet: where this page sits. */
  if (!e.summary && e.volume_number != null) {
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

  /* Build state, in plain words. Built entries need no card. */
  if (e.status === "catalog") {
    var statusCard = el("section", "status-card");
    statusCard.setAttribute("aria-label", "Catalog record");
    statusCard.appendChild(el("h2", null, "Catalog record"));
    statusCard.appendChild(el("p", null, "This entry is in the catalog. Its full text, sources and connections are in preparation. Your notes, favorites, and journal links on this page already work."));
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

  /* Safety strip: directly under the title, before the description. */
  var safety = safetyInfo(e);
  if (safety) {
    var strip = el("section", "safety-strip safety-" + safety.level);
    strip.setAttribute("aria-label", "Safety");
    strip.appendChild(el("h2", null, safety.level === "toxic" || safety.level === "restricted" ? "Safety warning" : "Safety notes"));
    if (safety.parts.length) {
      var ul = el("ul");
      safety.parts.forEach(function (p) { ul.appendChild(el("li", null, p.label + ": " + p.value)); });
      strip.appendChild(ul);
    } else {
      strip.appendChild(el("p", null, "This entry carries a " + safety.level + " safety level. Read the full entry before use."));
    }
    root.appendChild(strip);
  }

  /* Summary */
  if (e.summary) root.appendChild(el("p", "lead-summary", e.summary));

  /* At a glance correspondences */
  var pairs = corrPairs(e);
  if (pairs.length) {
    var glance = el("section", "glance"); glance.setAttribute("aria-label", "At a glance");
    glance.appendChild(el("h2", null, "At a glance"));
    var dl = el("dl");
    var byKey = {};
    pairs.forEach(function (p) { (byKey[p.key] = byKey[p.key] || []).push(p); });
    Object.keys(byKey).forEach(function (k) {
      dl.appendChild(el("dt", null, titleCase(k)));
      var dd = el("dd");
      byKey[k].forEach(function (p, i) { if (i) dd.appendChild(document.createTextNode(", ")); var l = corrLink(p); l.className = ""; dd.appendChild(l); });
      dl.appendChild(dd);
    });
    glance.appendChild(dl); root.appendChild(glance);
  }

  /* Lead image, then the rest */
  var images = asArray(e.images);
  images.forEach(function (im, idx) {
    var key = im.r2_key || im.key || im.src || "";
    var src = key ? (String(key).indexOf("http") === 0 || String(key).charAt(0) === "/" ? key : "/api/img/" + key) : "";
    if (!src) return;
    var fig = el("figure", idx === 0 ? "lead-image" : "thumb");
    var img = el("img"); img.src = src; img.alt = im.alt || ""; img.loading = "lazy";
    fig.appendChild(img);
    if (im.caption) fig.appendChild(el("figcaption", null, im.caption));
    if (idx === 0) root.appendChild(fig);
    else {
      var wrap = root.querySelector(".thumbs");
      if (!wrap) { wrap = el("div", "thumbs"); root.appendChild(wrap); }
      wrap.appendChild(fig);
    }
  });

  /* Description, then Uses */
  var prose = el("div", "prose"); root.appendChild(prose);
  function proseSection(title, body) {
    if (!body) return;
    prose.appendChild(el("h2", null, title));
    String(body).split(/\n{2,}/).forEach(function (para) { if (para.trim()) prose.appendChild(el("p", null, para.trim())); });
  }
  proseSection("Description", e.description);
  var knownSections = { identification: "Identification", lore: "Lore and history", history: "History", procedure: "How it is done", preparation: "Preparation", care: "Care and keeping", cultivation: "Cultivation" };
  Object.keys(e.sections || {}).forEach(function (k) {
    if (k === "procedure" && e.uses) return;
    proseSection(knownSections[k] || titleCase(k), e.sections[k]);
  });
  proseSection("Uses and workings", e.uses);
  if (e.sections && e.sections.procedure) proseSection("How it is done", e.sections.procedure);

  /* Full correspondences table */
  if (pairs.length) {
    var sec = el("section"); sec.appendChild(el("h2", null, "Correspondences"));
    var table = el("table", "corr");
    var cap = el("caption", null, "Correspondences for " + e.name); table.appendChild(cap);
    var tbody = el("tbody");
    var byKey2 = {};
    pairs.forEach(function (p) { (byKey2[p.key] = byKey2[p.key] || []).push(p); });
    Object.keys(byKey2).forEach(function (k) {
      var tr = el("tr"); tr.appendChild(el("th", null, titleCase(k)));
      var td = el("td");
      byKey2[k].forEach(function (p, i) { if (i) td.appendChild(document.createTextNode(", ")); var l = corrLink(p); l.className = ""; td.appendChild(l); });
      tr.appendChild(td); tbody.appendChild(tr);
    });
    table.appendChild(tbody); sec.appendChild(table); root.appendChild(sec);
  }

  /* Connections, grouped, with context, backlinks included */
  var connSec = el("section", "connections");
  connSec.appendChild(el("h2", null, "Connections"));
  var totalConn = e.edges_out.length + e.edges_in.length;
  if (totalConn > 0) {
    var atlasLink = el("a", "btn btn-small", "Open the local map for this entry");
    atlasLink.href = "#/atlas/" + escId(e.id);
    connSec.appendChild(atlasLink);
  }
  var connGroups = {};
  function connGroupFor(type, dir) {
    var k = type + "|" + dir;
    if (!connGroups[k]) connGroups[k] = { type: type, dir: dir, items: [] };
    return connGroups[k];
  }
  e.edges_out.forEach(function (x) { connGroupFor(x.type, "out").items.push(x); });
  e.edges_in.forEach(function (x) { connGroupFor(x.type, "in").items.push(x); });
  var connList = Object.keys(connGroups).map(function (k) { return connGroups[k]; });
  if (!connList.length) connSec.appendChild(el("p", "empty-note", "No connections recorded for this entry yet."));
  connList.sort(function (a, b) {
    if (a.type !== b.type) return a.type < b.type ? -1 : 1;
    if (a.dir === b.dir) return 0;
    return a.dir === "out" ? -1 : 1;
  });
  connList.forEach(function (grp) {
    var g = el("div", "conn-group");
    var heading = edgeVerb(grp.type, grp.dir) + (grp.dir === "in" ? " (links here)" : "");
    g.appendChild(el("h3", null, heading));
    var ul = el("ul");
    grp.items.forEach(function (item, idx) {
      var li = el("li");
      if (idx >= 6) li.hidden = true;
      li.appendChild(entryLinkBtn(item));
      if (item.qualifier) li.appendChild(el("span", "claim-note", " " + item.qualifier));
      if (item.context) li.appendChild(el("p", "conn-context", item.context));
      ul.appendChild(li);
    });
    g.appendChild(ul);
    if (grp.items.length > 6) {
      var moreBtn = el("button", "btn btn-small", "Show all " + grp.items.length);
      moreBtn.type = "button";
      moreBtn.setAttribute("aria-expanded", "false");
      var expanded = false;
      moreBtn.addEventListener("click", function () {
        expanded = !expanded;
        ul.querySelectorAll("li").forEach(function (li, i) { li.hidden = !expanded && i >= 6; });
        moreBtn.textContent = expanded ? "Show fewer" : "Show all " + grp.items.length;
        moreBtn.setAttribute("aria-expanded", String(expanded));
      });
      g.appendChild(moreBtn);
    }
    connSec.appendChild(g);
  });
  root.appendChild(connSec);

  /* Sources and claims */
  var sources = asArray(e.sources);
  var claims = asArray(e.claims);
  if (sources.length || claims.length) {
    var sec2 = el("section", "sources"); sec2.appendChild(el("h2", null, "Sources"));
    if (sources.length) {
      var ul2 = el("ul");
      sources.forEach(function (s) {
        var li = el("li");
        var text = s.citation || [s.author, s.title].filter(Boolean).join(", ") || s.id || "Source";
        if (s.url) { var a = el("a", null, text); a.href = s.url; a.rel = "noopener"; li.appendChild(a); }
        else li.appendChild(document.createTextNode(text));
        if (s.notes) li.appendChild(el("span", "claim-note", " " + s.notes));
        ul2.appendChild(li);
      });
      sec2.appendChild(ul2);
    }
    if (claims.length) {
      var det = el("details"); det.appendChild(el("summary", null, "Claims checked for this entry (" + claims.length + ")"));
      var ul3 = el("ul");
      claims.forEach(function (c) {
        var li = el("li", null, c.claim_text || c.text || "");
        if (c.evidence_grade) li.appendChild(el("span", "claim-note", " Grade: " + c.evidence_grade + (c.validated ? ", validated" : "")));
        ul3.appendChild(li);
      });
      det.appendChild(ul3); sec2.appendChild(det);
    }
    root.appendChild(sec2);
  }

  root.appendChild(buildMyLayer(e));

  /* Prev and next in volume */
  var pn = el("nav", "prev-next"); pn.setAttribute("aria-label", "Previous and next in this volume");
  if (e.prev) { var pa = el("a"); pa.href = "#/entry/" + escId(e.prev.id || e.prev); pa.appendChild(el("span", "pn-label", "Previous in volume")); pa.appendChild(document.createTextNode(e.prev.name || "Previous entry")); pn.appendChild(pa); }
  if (e.next) { var na = el("a"); na.href = "#/entry/" + escId(e.next.id || e.next); na.appendChild(el("span", "pn-label", "Next in volume")); na.appendChild(document.createTextNode(e.next.name || "Next entry")); pn.appendChild(na); }
  if (pn.children.length) root.appendChild(pn);
  document.title = e.name + " | The Ultimate Book of Shadows";
}

/* ---------- personal layer: entry panel ---------- */
function buildMyLayer(e) {
  var sec = el("section", "my-layer");
  sec.setAttribute("aria-label", "My layer for this entry");
  sec.appendChild(el("p", "my-kicker", "My layer \u00B7 Private"));
  sec.appendChild(el("p", "my-note", "Kept apart from the sourced entry above. Only you can see this."));
  sec.appendChild(el("h2", null, "My notes on " + e.name));
  var my = e.my || {};
  var isFav = !!my.is_favorite;
  var actions = el("div", "my-actions");
  var favBtn = el("button", "btn", isFav ? "Saved as a favorite" : "Save as a favorite");
  favBtn.type = "button"; favBtn.setAttribute("aria-pressed", String(isFav));
  favBtn.addEventListener("click", function () {
    var now = favBtn.getAttribute("aria-pressed") !== "true";
    var call = now
      ? api("/api/me/favorites", { method: "POST", body: { entry_id: e.id } })
      : api("/api/me/favorites/" + escId(e.id), { method: "DELETE" }).catch(function () {
          return api("/api/me/favorites", { method: "DELETE", body: { entry_id: e.id } });
        });
    call.then(function () {
      favBtn.setAttribute("aria-pressed", String(now));
      favBtn.textContent = now ? "Saved as a favorite" : "Save as a favorite";
      toast(now ? "Saved to your favorites." : "Removed from your favorites.");
    }).catch(function () { toast("That change could not be saved. Check your connection and try again."); });
  });
  actions.appendChild(favBtn);

  var colBtn = el("button", "btn", "Add to a collection"); colBtn.type = "button";
  var colBox = el("div"); colBox.hidden = true;
  colBtn.addEventListener("click", function () {
    colBox.hidden = !colBox.hidden;
    if (!colBox.hidden && !colBox.children.length) loadCollectionPicker(colBox, e.id);
  });
  actions.appendChild(colBtn);

  var didBtn = el("button", "btn btn-primary", "I did this"); didBtn.type = "button";
  didBtn.addEventListener("click", function () {
    apiSoft("/api/today").then(function (t) {
      var today = new Date().toISOString().slice(0, 10);
      var due = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
      api("/api/me/journal", { method: "POST", body: {
        kind: "practice", title: e.name, entry_date: today,
        moon_phase: (t && t.moon_phase) || "", moon_sign: (t && t.moon_sign) || "",
        materials: "", narrative: "", results: "", results_due: due, entry_ids: [e.id]
      }}).then(function (created) {
        var jid = created && (created.id || (created.entry && created.entry.id) || (created.journal_entry && created.journal_entry.id));
        toast("Added to your journal. Add your results later, when you know them.");
        location.hash = jid ? "#/journal?edit=" + jid : "#/journal";
      }).catch(function () { toast("The journal entry could not be created just now."); });
    });
  });
  actions.appendChild(didBtn);
  sec.appendChild(actions);
  sec.appendChild(colBox);

  var notesWrap = el("div");
  var notes = asArray(my.notes, ["notes"]);
  function renderNotes(list) {
    notesWrap.innerHTML = "";
    if (!list.length) notesWrap.appendChild(el("p", "empty-note", "No notes yet. Your first note can be one line."));
    list.forEach(function (n) {
      var item = el("div", "note-item");
      item.appendChild(el("p", null, n.body || n.text || ""));
      var when = n.updated_at || n.created_at;
      if (when) item.appendChild(el("time", null, String(when).slice(0, 10)));
      var del = el("button", "btn btn-small btn-danger", "Delete note"); del.type = "button";
      del.addEventListener("click", function () {
        api("/api/me/notes/" + (n.id), { method: "DELETE" }).then(function () {
          toast("Note deleted.");
          viewEntry(e.id);
        }).catch(function () { toast("That note could not be deleted."); });
      });
      item.appendChild(el("div", "my-actions")).appendChild(del);
      notesWrap.appendChild(item);
    });
  }
  renderNotes(notes);
  sec.appendChild(notesWrap);

  var form = el("form", "form-grid");
  var label = el("label", "field", "Add a note");
  var ta = el("textarea"); ta.name = "body"; ta.placeholder = "What you noticed, changed, or want to remember..."; ta.required = true;
  label.appendChild(ta); form.appendChild(label);
  var save = el("button", "btn btn-primary", "Save note"); save.type = "submit"; form.appendChild(save);
  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    api("/api/me/notes", { method: "POST", body: { entry_id: e.id, body: ta.value } }).then(function () {
      toast("Note saved to your layer.");
      viewEntry(e.id);
    }).catch(function () { toast("That note could not be saved."); });
  });
  sec.appendChild(form);
  return sec;
}
function loadCollectionPicker(box, entryId) {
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
          .catch(function () { toast("That entry could not be added."); });
      });
      box.appendChild(b); box.appendChild(document.createTextNode(" "));
    });
  }).catch(function () { box.innerHTML = ""; box.appendChild(el("p", null, "Collections could not be loaded.")); });
}

/* ---------- views: search ---------- */
var FACET_DEFS = [
  { key: "volume", label: "Volume" }, { key: "intention", label: "Intention" },
  { key: "element", label: "Element" }, { key: "planet", label: "Planet" }, { key: "safety", label: "Safety level" }
];
function viewSearch(params) {
  var root = el("div");
  root.appendChild(el("h1", null, "Search the book"));
  var form = el("form", "form-grid"); form.setAttribute("role", "search");
  var qLabel = el("label", "field", "Words, names, or intentions");
  var q = el("input"); q.type = "search"; q.name = "q"; q.value = params.get("q") || ""; q.placeholder = "Try rosemary, protection, or Venus";
  q.setAttribute("aria-autocomplete", "list"); q.setAttribute("aria-expanded", "false"); q.setAttribute("aria-controls", "searchSuggest");
  qLabel.appendChild(q); form.appendChild(qLabel);
  var suggest = el("div", "suggest"); suggest.id = "searchSuggest"; suggest.hidden = true; suggest.style.position = "static";
  form.appendChild(suggest);
  attachAutocomplete(q, suggest);
  var filterPanel = el("div", "filter-panel");
  FACET_DEFS.forEach(function (f) {
    var lab = el("label", "field", f.label);
    var sel = el("select"); sel.name = f.key; sel.setAttribute("data-facet", f.key);
    sel.appendChild(el("option", null, "Any")); sel.options[0].value = "";
    if (params.get(f.key)) { var o = el("option", null, params.get(f.key)); o.value = params.get(f.key); o.selected = true; sel.appendChild(o); }
    lab.appendChild(sel); filterPanel.appendChild(lab);
  });
  /* Facets live behind a Filters toggle so results start near the top.
     The panel opens on its own when the URL already carries a filter. */
  var activeFilters = FACET_DEFS.filter(function (f) { return !!params.get(f.key); }).length;
  var filtersBtn = el("button", "btn filters-toggle", activeFilters ? "Filters \u00B7 " + activeFilters + " active" : "Filters");
  filtersBtn.type = "button";
  filtersBtn.setAttribute("aria-expanded", String(activeFilters > 0));
  filtersBtn.setAttribute("aria-controls", "facetPanel");
  filterPanel.id = "facetPanel";
  filterPanel.hidden = activeFilters === 0;
  filtersBtn.addEventListener("click", function () {
    filterPanel.hidden = !filterPanel.hidden;
    filtersBtn.setAttribute("aria-expanded", String(!filterPanel.hidden));
  });
  form.appendChild(filtersBtn);
  form.appendChild(filterPanel);
  var sortRow = el("div", "sort-row");
  var sLab = el("label", "field", "Sort results by");
  var sSel = el("select"); sSel.name = "sort";
  [["relevance", "Best match"], ["az", "A to Z"], ["volume", "Volume order"], ["connected", "Most connected"]].forEach(function (s) {
    var o = el("option", null, s[1]); o.value = s[0]; if ((params.get("sort") || "relevance") === s[0]) o.selected = true; sSel.appendChild(o);
  });
  sLab.appendChild(sSel); sortRow.appendChild(sLab);
  var go = el("button", "btn btn-primary", "Search"); go.type = "submit"; sortRow.appendChild(go);
  form.appendChild(sortRow);
  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var p = new URLSearchParams();
    var fd = new FormData(form);
    fd.forEach(function (v, k) { if (v) p.set(k, v); });
    location.hash = "#/search?" + p.toString();
  });
  filterPanel.addEventListener("change", function () { form.requestSubmit(); });
  sSel.addEventListener("change", function () { form.requestSubmit(); });
  root.appendChild(form);

  var chips = el("div", "chips"); chips.setAttribute("aria-label", "Filters in use");
  var active = [];
  if (params.get("q")) active.push({ key: "q", label: "Search: " + params.get("q") });
  FACET_DEFS.forEach(function (f) { if (params.get(f.key)) active.push({ key: f.key, label: f.label + ": " + params.get(f.key) }); });
  active.forEach(function (a) {
    var chip = el("span", "chip", a.label);
    var x = el("button", null, "\u00D7"); x.type = "button"; x.setAttribute("aria-label", "Remove filter " + a.label);
    x.addEventListener("click", function () { var p = new URLSearchParams(params); p.delete(a.key); location.hash = "#/search?" + p.toString(); });
    chip.appendChild(x); chips.appendChild(chip);
  });
  if (active.length) {
    var clear = el("a", "btn btn-small", "Clear all"); clear.href = "#/search"; chips.appendChild(clear);
    root.appendChild(chips);
  }

  var status = el("p", "loading", "Searching...");
  var list = el("ul", "card-list");
  root.appendChild(status); root.appendChild(list);
  skeletonCardList(3, list);
  setView(root, "Search");
  fillFacets(filterPanel, params);
  var query = new URLSearchParams();
  ["q", "volume", "intention", "element", "planet", "safety", "sort"].forEach(function (k) { if (params.get(k)) query.set(k, params.get(k)); });
  api("/api/search?" + query.toString()).then(function (data) {
    var items = asArray(data, ["results", "entries", "items"]);
    var total = data && data.total != null ? data.total : items.length;
    status.remove();
    list.innerHTML = "";
    if (!items.length) { list.appendChild(noResultsItem(data, params)); return; }
    list.parentNode.insertBefore(el("p", "meta-row", total + (total === 1 ? " result" : " results")), list);
    items.forEach(function (e) { var li = el("li"); li.appendChild(entryCard(e)); list.appendChild(li); });
  }).catch(function (err) { list.innerHTML = ""; status.replaceWith(errorBox("Search could not be completed", err, location.hash)); });
}
function noResultsItem(data, params) {
  var li = el("li");
  var box = el("div", "card");
  box.appendChild(el("h2", null, "Nothing matched, but the book is still open"));
  box.appendChild(el("p", null, "Try a shorter word, a folk name, or one of these doors instead. There is always another way in."));
  var sugg = data && (data.suggestions || data.did_you_mean);
  if (sugg && sugg.length) {
    box.appendChild(el("h3", null, "Did you mean"));
    sugg.forEach(function (s) {
      var name = typeof s === "string" ? s : (s.name || s.title || "");
      if (!name) return;
      var a = el("a", "tag", name);
      a.href = s.id ? "#/entry/" + escId(s.id) : "#/search?q=" + encodeURIComponent(name);
      box.appendChild(a); box.appendChild(document.createTextNode(" "));
    });
  }
  var doors = el("p");
  var i1 = el("a", "btn btn-small", "Browse intentions"); i1.href = "#/intentions";
  var i2 = el("a", "btn btn-small", "Browse volumes"); i2.href = "#/#volumes";
  var i3 = el("a", "btn btn-small", "Start from a material"); i3.href = "#/materials";
  doors.appendChild(i1); doors.appendChild(document.createTextNode(" ")); doors.appendChild(i2); doors.appendChild(document.createTextNode(" ")); doors.appendChild(i3);
  box.appendChild(doors);
  li.appendChild(box);
  return li;
}
function fillFacets(panel, params) {
  /* A facet with no real choices yet is pure clutter: hide its group. */
  function hideEmptyGroups() {
    panel.querySelectorAll("select[data-facet]").forEach(function (sel) {
      var hasChoice = Array.prototype.some.call(sel.options, function (o) { return o.value !== ""; });
      var lab = sel.closest ? sel.closest("label") : null;
      if (lab) lab.hidden = !hasChoice;
    });
  }
  apiSoft("/api/facets").then(function (f) {
    if (!f) { hideEmptyGroups(); return; }
    var map = {
      volume: f.volumes || f.volume, intention: f.intentions || f.intention,
      element: f.elements || f.element, planet: f.planets || f.planet, safety: f.safety_levels || f.safety
    };
    panel.querySelectorAll("select[data-facet]").forEach(function (sel) {
      var key = sel.getAttribute("data-facet");
      var vals = asArray(map[key]);
      var current = params.get(key) || "";
      sel.innerHTML = ""; var any = el("option", null, "Any"); any.value = ""; sel.appendChild(any);
      vals.forEach(function (v) {
        var name = typeof v === "string" ? v : (v.name || v.title || (v.number != null ? "Volume " + v.number : ""));
        var value = typeof v === "string" ? v : (v.value || v.number || v.name || "");
        if (!name) return;
        var o = el("option", null, String(name) + (v.count != null ? " (" + v.count + ")" : ""));
        o.value = String(value); if (String(value) === current) o.selected = true;
        sel.appendChild(o);
      });
    });
    hideEmptyGroups();
  });
}

/* ---------- autocomplete (grouped) ---------- */
function attachAutocomplete(input, box) {
  var timer = null, seq = 0;
  input.addEventListener("input", function () {
    var q = input.value.trim();
    window.clearTimeout(timer);
    if (q.length < 2) { box.hidden = true; box.innerHTML = ""; input.setAttribute("aria-expanded", "false"); return; }
    timer = window.setTimeout(function () {
      var mine = ++seq;
      apiSoft("/api/autocomplete?q=" + encodeURIComponent(q)).then(function (data) {
        if (mine !== seq || !data) return;
        renderSuggest(box, data, input);
      });
    }, 180);
  });
  input.addEventListener("blur", function () { window.setTimeout(function () { box.hidden = true; }, 180); });
}
function renderSuggest(box, data, input) {
  box.innerHTML = "";
  var groups = [
    { title: "Entries", items: asArray(data.entries || data.results, []) },
    { title: "Intentions", items: asArray(data.intentions, []) },
    { title: "Materials", items: asArray(data.materials, []) }
  ];
  var any = false;
  groups.forEach(function (g) {
    if (!g.items.length) return;
    any = true;
    box.appendChild(el("h3", null, g.title));
    g.items.slice(0, 6).forEach(function (item) {
      var b = el("button"); b.type = "button"; b.setAttribute("role", "option");
      var name = typeof item === "string" ? item : (item.name || item.title || "");
      b.appendChild(el("span", null, name));
      var meta = typeof item === "object" && item ? (item.volume_number != null ? "Volume " + item.volume_number : (item.category || "")) : "";
      if (meta) b.appendChild(el("span", "s-meta", meta));
      b.addEventListener("click", function () {
        box.hidden = true;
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
function viewIntentions() {
  var root = el("div");
  root.appendChild(el("h1", null, "Start from an intention"));
  root.appendChild(el("p", "measure", "Say what you want the working to do. Each intention gathers the workings, materials, and timing that serve it."));
  var list = el("ul", "card-list"); list.appendChild(el("li", "loading", "Loading intentions..."));
  root.appendChild(list); setView(root, "Intentions");
  api("/api/intentions").then(function (data) {
    var items = asArray(data, ["intentions", "results"]);
    list.innerHTML = "";
    if (!items.length) {
      var emptyLi = el("li");
      emptyLi.appendChild(indexBuildingBlock("The intention index is still being built, so no intentions are gathered here yet. The book itself is open: browse it by volume, or search for what you need."));
      list.appendChild(emptyLi);
      return;
    }
    items.forEach(function (it) {
      var name = typeof it === "string" ? it : (it.name || it.intention || it.title || "");
      if (!name) return;
      var li = el("li"); var card = el("article", "card");
      var h = el("h3"); var a = el("a", null, titleCase(name)); a.href = "#/intention/" + encodeURIComponent(name); h.appendChild(a); card.appendChild(h);
      if (it.count != null) card.appendChild(el("p", "meta-row", it.count + " entries serve this intention"));
      if (it.description) card.appendChild(el("p", "summary", it.description));
      li.appendChild(card); list.appendChild(li);
    });
  }).catch(function (err) { list.innerHTML = ""; list.appendChild(errorBox("Intentions could not be loaded", err, "#/intentions")); });
}
function viewIntention(name) {
  var p = new URLSearchParams(); p.set("intention", name);
  viewSearch(p);
  document.title = "Intention: " + name + " | The Ultimate Book of Shadows";
  var h1 = appRoot.querySelector("h1"); if (h1) h1.textContent = "Intention: " + titleCase(name);
}
function viewMaterials() {
  var root = el("div");
  root.appendChild(el("h1", null, "Start from a material"));
  root.appendChild(el("p", "measure", "Begin with what is in your hands. Pick a material, element, or planet, and see what it is for and what it pairs with."));
  var status = el("p", "loading", "Gathering materials...");
  root.appendChild(status); setView(root, "Materials");
  apiSoft("/api/facets").then(function (f) {
    status.remove();
    if (!f) { root.appendChild(errorBox("Materials could not be loaded", null, "#/materials")); return; }
    var groups = [
      { title: "Materials", items: asArray(f.materials) },
      { title: "Plants, stones, and things", items: asArray(f.things || f.ingredients) },
      { title: "Elements", items: asArray(f.elements), param: "element" },
      { title: "Planets", items: asArray(f.planets), param: "planet" },
      { title: "Colors", items: asArray(f.colors) },
      { title: "Moon phases", items: asArray(f.moon_phases || f.moons) }
    ];
    var shown = false;
    groups.forEach(function (g) {
      if (!g.items.length) return;
      shown = true;
      root.appendChild(el("h2", null, g.title));
      var row = el("p");
      g.items.forEach(function (item) {
        var name = typeof item === "string" ? item : (item.name || item.title || "");
        if (!name) return;
        var a = el("a", "tag", name + (item.count != null ? " (" + item.count + ")" : ""));
        if (item.id && item.entry_id == null && g.title === "Materials") a.href = "#/search?q=" + encodeURIComponent(name);
        else if (g.param) { var p = new URLSearchParams(); p.set(g.param, name); a.href = "#/search?" + p.toString(); }
        else a.href = "#/search?q=" + encodeURIComponent(name);
        row.appendChild(a); row.appendChild(document.createTextNode(" "));
      });
      root.appendChild(row);
    });
    if (!shown) root.appendChild(indexBuildingBlock("The material index is still being built, so nothing is gathered here yet. The book itself is open: browse it by volume, or search for the name of what you have."));
  });
}

/* ---------- views: atlas (local graph only) ---------- */
function viewAtlas(id, params) {
  var root = el("div");
  var bc = el("nav", "breadcrumb"); var back = el("a", null, "Back to the entry"); back.href = "#/entry/" + escId(id); bc.appendChild(back); root.appendChild(bc);
  root.appendChild(el("h1", null, "Local map"));
  root.appendChild(el("p", "measure", "Only this entry and its direct neighbors. The whole book is never drawn at once, because at this size that picture stops being readable."));
  var atlasTrail = trailStrip();
  if (atlasTrail) root.appendChild(atlasTrail);
  var depth = params.get("depth") === "2" ? 2 : 1;
  var typeFilter = params.get("type") || "";
  var toggle = el("div", "toggle-row");
  toggle.appendChild(el("span", null, "Depth:"));
  [1, 2].forEach(function (d) {
    var a = el("a", "btn btn-small", d + (d === 1 ? " step" : " steps"));
    a.href = "#/atlas/" + escId(id) + "?depth=" + d + (typeFilter ? "&type=" + encodeURIComponent(typeFilter) : "");
    a.setAttribute("aria-pressed", String(d === depth));
    toggle.appendChild(a);
  });
  root.appendChild(toggle);
  var status = el("p", "loading", "Drawing the neighborhood...");
  var wrap = el("div", "atlas-wrap"); root.appendChild(status); root.appendChild(wrap);
  setView(root, "Local map");
  api("/api/entries/" + escId(id) + "/graph?depth=" + depth).then(function (data) {
    status.remove();
    var nodes = asArray(data && data.nodes, ["nodes", "neighbors"]);
    var edges = asArray(data && data.edges, ["edges"]).map(function (ed) {
      /* The graph API names endpoints source/target; the rest of the
         client uses source_entry_id/target_entry_id. Normalize once. */
      return Object.assign({}, ed, {
        source_entry_id: ed.source_entry_id || ed.source_id || ed.source || "",
        target_entry_id: ed.target_entry_id || ed.target_id || ed.target || ""
      });
    });
    var centerRaw = (data && (data.center || data.entry)) || { id: id, name: id };
    var center = normEntry(centerRaw) || centerRaw;
    if (typeof center !== "object" || !center.name) {
      var found = nodes.filter(function (n) { return String(n.id || n.entry_id) === String(id); })[0];
      if (found) center = normEntry(found) || found;
    }
    if (!nodes.length && data && (data.neighbors || data.groups)) {
      var grouped = data.neighbors || data.groups;
      Object.keys(grouped).forEach(function (t) { asArray(grouped[t]).forEach(function (n) { nodes.push(n); edges.push({ source_entry_id: id, target_entry_id: n.id || n.entry_id, relationship_type: t, context: n.context || "" }); }); });
    }
    if (!nodes.length) { wrap.appendChild(el("p", "empty-note", "No neighbors recorded for this entry yet.")); return; }
    var byId = {}; byId[center.id || id] = center;
    nodes.forEach(function (n) { var ne = normEntry(n) || n; byId[ne.id || n.id] = ne; });
    var types = {};
    edges.forEach(function (ed) { types[ed.relationship_type || ed.type || "see_also"] = true; });
    var filterRow = el("div", "toggle-row");
    filterRow.appendChild(el("span", null, "Show:"));
    var all = el("a", "btn btn-small", "All connections"); all.href = "#/atlas/" + escId(id) + "?depth=" + depth; all.setAttribute("aria-pressed", String(!typeFilter)); filterRow.appendChild(all);
    Object.keys(types).sort().forEach(function (t) {
      var a = el("a", "btn btn-small", titleCase(t));
      a.href = "#/atlas/" + escId(id) + "?depth=" + depth + "&type=" + encodeURIComponent(t);
      a.setAttribute("aria-pressed", String(typeFilter === t));
      filterRow.appendChild(a);
    });
    root.insertBefore(filterRow, wrap);
    var shownEdges = edges.filter(function (ed) { return !typeFilter || (ed.relationship_type || ed.type) === typeFilter; });
    wrap.appendChild(buildAtlasSvg(center, byId, shownEdges, id));
    var anyHub = Object.keys(byId).some(function (k) { return byId[k] && byId[k].hub; });
    if (anyHub) wrap.appendChild(el("p", "claim-note", "Hubs are drawn as chips. A hub has many connections, so it opens as a list on its entry page instead of spreading across the map."));
    var listWrap = el("div");
    var groups = {};
    shownEdges.forEach(function (ed) {
      var t = ed.relationship_type || ed.type || "see_also";
      var pointsHere = String(ed.target_entry_id || ed.target_id || "") === String(id);
      var targetId = pointsHere ? (ed.source_entry_id || ed.source_id) : (ed.target_entry_id || ed.target_id || ed.source_entry_id);
      var dir = pointsHere ? "in" : "out";
      var key = t + "|" + dir;
      if (!groups[key]) groups[key] = { type: t, dir: dir, items: [] };
      groups[key].items.push({ node: byId[targetId] || { id: targetId, name: targetId }, context: ed.context || "" });
    });
    var atlasGroups = Object.keys(groups).map(function (k) { return groups[k]; });
    atlasGroups.sort(function (a, b) {
      if (a.type !== b.type) return a.type < b.type ? -1 : 1;
      if (a.dir === b.dir) return 0;
      return a.dir === "out" ? -1 : 1;
    });
    atlasGroups.forEach(function (grp) {
      var g = el("div", "conn-group");
      var heading = edgeVerb(grp.type, grp.dir) + (grp.dir === "in" ? " (links here)" : "");
      g.appendChild(el("h3", null, heading));
      var ul = el("ul");
      grp.items.forEach(function (gx) {
        var li = el("li");
        if (gx.node.hub) {
          var chip = el("a", "hub-chip", (gx.node.name || gx.node.id) + " \u00B7 " + (gx.node.degree != null ? gx.node.degree + " connections" : "many connections"));
          chip.href = "#/entry/" + escId(gx.node.id);
          li.appendChild(chip);
          li.appendChild(el("span", "claim-note", " Hub: opens as a list on its entry page"));
        } else {
          li.appendChild(entryLinkBtn({ id: gx.node.id, name: gx.node.name || gx.node.id }));
        }
        if (gx.context) li.appendChild(el("p", "conn-context", gx.context));
        ul.appendChild(li);
      });
      g.appendChild(ul); listWrap.appendChild(g);
    });
    /* Overflow: neighbors past the map cap, ranked by the API. */
    var overflow = asArray(data && data.overflow, ["overflow"]);
    var overflowCount = data && data.overflow_count != null ? data.overflow_count : overflow.length;
    if (overflowCount > 0) {
      var oGroup = el("div", "conn-group");
      oGroup.appendChild(el("h3", null, "More connections"));
      oGroup.appendChild(el("p", "claim-note", "This map shows the closest 50 connections. The rest are listed here, most connected first."));
      var oBtn = el("button", "btn btn-small", "+" + overflowCount + " more");
      oBtn.type = "button";
      oBtn.setAttribute("aria-expanded", "false");
      var oList = el("ul"); oList.hidden = true;
      overflow.forEach(function (o) {
        var li = el("li");
        li.appendChild(entryLinkBtn({ id: o.id, name: o.name || o.id }));
        if (o.degree != null) li.appendChild(el("span", "claim-note", " " + o.degree + " connections"));
        oList.appendChild(li);
      });
      oBtn.addEventListener("click", function () {
        var open = oList.hidden;
        oList.hidden = !open;
        oBtn.textContent = open ? "Show fewer" : "+" + overflowCount + " more";
        oBtn.setAttribute("aria-expanded", String(open));
      });
      oGroup.appendChild(oBtn);
      oGroup.appendChild(oList);
      listWrap.appendChild(oGroup);
    }
    wrap.appendChild(listWrap);
  }).catch(function (err) { status.replaceWith(errorBox("The local map could not be drawn", err, "#/atlas/" + escId(id))); });
}
function buildAtlasSvg(center, byId, edges, centerId) {
  var NS = "http://www.w3.org/2000/svg";
  var svg = document.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", "0 0 640 480"); svg.setAttribute("class", "atlas-svg");
  svg.setAttribute("role", "img"); svg.setAttribute("aria-label", "Local connection map for " + (center.name || centerId));
  var seen = {};
  var neighbors = [];
  edges.forEach(function (ed) {
    var a = String(ed.source_entry_id || ed.source_id || centerId);
    var b = String(ed.target_entry_id || ed.target_id || "");
    var other = a === String(centerId) ? b : (b === String(centerId) ? a : b);
    if (other && !seen[other]) { seen[other] = true; neighbors.push(other); }
  });
  var cx = 320, cy = 240;
  edges.forEach(function (ed) {
    var a = String(ed.source_entry_id || ed.source_id || centerId);
    var b = String(ed.target_entry_id || ed.target_id || "");
    var other = a === String(centerId) ? b : a;
    var i = neighbors.indexOf(other); if (i < 0) return;
    var ang = (Math.PI * 2 * i) / Math.max(neighbors.length, 1) - Math.PI / 2;
    var line = document.createElementNS(NS, "line");
    line.setAttribute("x1", cx); line.setAttribute("y1", cy);
    line.setAttribute("x2", cx + 200 * Math.cos(ang)); line.setAttribute("y2", cy + 150 * Math.sin(ang));
    line.setAttribute("class", "atlas-edge");
    svg.appendChild(line);
  });
  neighbors.forEach(function (nid, i) {
    var ang = (Math.PI * 2 * i) / Math.max(neighbors.length, 1) - Math.PI / 2;
    var x = cx + 200 * Math.cos(ang), y = cy + 150 * Math.sin(ang);
    var node = byId[nid] || { name: nid };
    var g = document.createElementNS(NS, "g");
    g.setAttribute("class", "node"); g.setAttribute("tabindex", "0"); g.setAttribute("role", "button");
    var label = String(node.name || nid); if (label.length > 22) label = label.slice(0, 21) + "...";
    if (node.hub) {
      /* Hubs render as chips, not dots: tapping one opens the entry,
         where its many connections are a readable list. */
      g.setAttribute("aria-label", "Open " + (node.name || nid) + ", a hub with " + (node.degree != null ? node.degree : "many") + " connections, as a list");
      var w = Math.max(70, Math.min(160, label.length * 7.5 + 26));
      var rect = document.createElementNS(NS, "rect");
      rect.setAttribute("x", x - w / 2); rect.setAttribute("y", y - 19);
      rect.setAttribute("width", w); rect.setAttribute("height", 38);
      rect.setAttribute("rx", 19);
      rect.setAttribute("class", "atlas-hub");
      var ht = document.createElementNS(NS, "text");
      ht.setAttribute("x", x); ht.setAttribute("y", y + 4); ht.setAttribute("text-anchor", "middle");
      ht.setAttribute("font-weight", "700");
      ht.textContent = label;
      g.appendChild(rect); g.appendChild(ht);
      var goHub = function () { location.hash = "#/entry/" + escId(nid); };
      g.addEventListener("click", goHub);
      g.addEventListener("keydown", function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); goHub(); } });
    } else {
      g.setAttribute("aria-label", "Preview " + (node.name || nid));
      var c = document.createElementNS(NS, "circle");
      c.setAttribute("cx", x); c.setAttribute("cy", y); c.setAttribute("r", "26");
      c.setAttribute("class", "atlas-node-dot");
      var t = document.createElementNS(NS, "text");
      t.setAttribute("x", x); t.setAttribute("y", y + 44); t.setAttribute("text-anchor", "middle");
      t.textContent = label;
      g.appendChild(c); g.appendChild(t);
      g.addEventListener("click", function () { openPreview(nid, null); });
      g.addEventListener("keydown", function (ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); openPreview(nid, null); } });
    }
    svg.appendChild(g);
  });
  var cg = document.createElementNS(NS, "g");
  var cc = document.createElementNS(NS, "circle");
  cc.setAttribute("cx", cx); cc.setAttribute("cy", cy); cc.setAttribute("r", "34");
  cc.setAttribute("class", "atlas-center-dot");
  var ct = document.createElementNS(NS, "text");
  ct.setAttribute("x", cx); ct.setAttribute("y", cy + 52); ct.setAttribute("text-anchor", "middle");
  var cl = String(center.name || centerId); if (cl.length > 24) cl = cl.slice(0, 23) + "...";
  ct.textContent = cl;
  cg.appendChild(cc); cg.appendChild(ct); svg.appendChild(cg);
  return svg;
}

/* ---------- views: favorites ---------- */
function viewFavorites() {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "My favorites"));
  root.appendChild(el("p", "measure", "Entries you saved for quick return. Only you see this list."));
  var list = el("ul", "card-list"); list.appendChild(el("li", "loading", "Loading favorites..."));
  root.appendChild(list); setView(root, "Favorites");
  api("/api/me/favorites").then(function (data) {
    var items = asArray(data, ["favorites", "entries", "results"]);
    list.innerHTML = "";
    if (!items.length) { list.appendChild(el("li", "empty-note", "No favorites yet. Open any entry and choose Save as a favorite.")); return; }
    items.forEach(function (raw) {
      var e = normEntry(raw.entry || raw);
      var li = el("li");
      var remove = el("button", "btn btn-small btn-danger", "Remove"); remove.type = "button";
      remove.addEventListener("click", function () {
        api("/api/me/favorites/" + escId(e.id), { method: "DELETE" }).then(function () { toast("Removed from favorites."); viewFavorites(); })
          .catch(function () { toast("That favorite could not be removed."); });
      });
      li.appendChild(entryCard(e, { extra: remove }));
      list.appendChild(li);
    });
  }).catch(function (err) { list.innerHTML = ""; list.appendChild(errorBox("Favorites could not be loaded", err, "#/favorites")); });
}

/* ---------- views: collections ---------- */
function viewCollections(params) {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "My collections"));
  root.appendChild(el("p", "measure", "Groups you build yourself: a working in progress, a season, a study list. Reorder items with the up and down buttons."));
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
      .catch(function () { toast("That collection could not be created."); });
  });
  root.appendChild(createForm);
  var wrap = el("div"); wrap.appendChild(el("p", "loading", "Loading collections...")); root.appendChild(wrap);
  setView(root, "Collections");
  api("/api/me/collections").then(function (data) {
    var cols = asArray(data, ["collections", "results"]);
    wrap.innerHTML = "";
    if (!cols.length) { wrap.appendChild(el("p", "empty-note", "No collections yet. Create your first one above.")); return; }
    cols.forEach(function (c) { wrap.appendChild(renderCollection(c, params)); });
  }).catch(function (err) { wrap.innerHTML = ""; wrap.appendChild(errorBox("Collections could not be loaded", err, "#/collections")); });
}
function renderCollection(c, params) {
  var sec = el("section", "my-layer");
  sec.appendChild(el("h2", null, c.name || "Collection"));
  if (c.description) sec.appendChild(el("p", null, c.description));
  var items = asArray(c.items || c.entries, ["items", "entries"]);
  items = items.slice().sort(function (a, b) { return (a.position || 0) - (b.position || 0); });
  var list = el("ul", "card-list");
  function reload() { viewCollections(params); }
  items.forEach(function (item, idx) {
    var e = normEntry(item.entry || item);
    var controls = el("div", "my-actions");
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
      api("/api/me/collections/" + c.id + "/items/" + escId(e.id), { method: "DELETE" })
        .then(function () { toast("Removed from the collection."); reload(); })
        .catch(function () { toast("That item could not be removed."); });
    });
    controls.appendChild(up); controls.appendChild(down); controls.appendChild(rm);
    var li = el("li"); li.appendChild(entryCard(e, { extra: controls })); list.appendChild(li);
  });
  if (!items.length) list.appendChild(el("li", "empty-note", "This collection is empty. Open any entry and choose Add to a collection."));
  sec.appendChild(list);
  var exp = el("a", "btn btn-small", "Export this collection (JSON)");
  exp.href = "/api/me/collections/" + c.id + "/export"; exp.setAttribute("download", "");
  sec.appendChild(exp);
  var del = el("button", "btn btn-small btn-danger", "Delete this collection"); del.type = "button";
  del.addEventListener("click", function () {
    api("/api/me/collections/" + c.id, { method: "DELETE" }).then(function () { toast("Collection deleted."); reload(); })
      .catch(function () { toast("That collection could not be deleted."); });
  });
  sec.appendChild(document.createTextNode(" ")); sec.appendChild(del);
  return sec;
}

/* ---------- views: journal ---------- */
function viewJournal(params) {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "Practice journal"));
  root.appendChild(el("p", "measure", "A spell describes what was meant to happen. The journal records what answered. Results are a separate field on purpose: fill them in later, when you know them."));
  var listWrap = el("div"); listWrap.appendChild(el("p", "loading", "Loading your journal...")); root.appendChild(listWrap);
  var editorWrap = el("div"); root.appendChild(editorWrap);
  setView(root, "Journal");
  api("/api/me/journal").then(function (data) {
    var items = asArray(data, ["journal", "entries", "results"]);
    items.sort(function (a, b) { return String(b.entry_date || "").localeCompare(String(a.entry_date || "")); });
    listWrap.innerHTML = "";
    var newBtn = el("button", "btn btn-primary", "New journal entry"); newBtn.type = "button";
    newBtn.addEventListener("click", function () { renderJournalEditor(editorWrap, null, reload); });
    listWrap.appendChild(newBtn);
    if (!items.length) listWrap.appendChild(el("p", "empty-note", "No journal entries yet. Start one above, or open an entry and choose I did this."));
    items.forEach(function (j) { listWrap.appendChild(journalCard(j, editorWrap, reload)); });
    var editId = params.get("edit");
    if (editId) {
      var found = items.filter(function (j) { return String(j.id) === String(editId); })[0];
      if (found) renderJournalEditor(editorWrap, found, reload);
    }
    function reload() { viewJournal(new URLSearchParams()); }
  }).catch(function (err) { listWrap.innerHTML = ""; listWrap.appendChild(errorBox("Your journal could not be loaded", err, "#/journal")); });
}
function journalCard(j, editorWrap, reload) {
  var card = el("article", "card");
  card.appendChild(el("h3", null, j.title || titleCase(j.kind || "practice") + " entry"));
  var meta = el("div", "meta-row");
  if (j.entry_date) meta.appendChild(el("span", null, j.entry_date));
  if (j.kind) meta.appendChild(el("span", null, titleCase(j.kind)));
  if (j.moon_phase) meta.appendChild(el("span", null, "Moon: " + j.moon_phase + (j.moon_sign ? " in " + j.moon_sign : "")));
  card.appendChild(meta);
  if (j.materials) card.appendChild(el("p", null, "Materials: " + j.materials));
  if (j.narrative) card.appendChild(el("p", "summary", j.narrative));
  var links = asArray(j.entries || j.links || j.entry_links, []);
  if (links.length) {
    var row = el("p");
    links.forEach(function (l) { var e = l.entry || l; if (e.id) row.appendChild(entryLinkBtn({ id: e.id, name: e.name || e.id })); row.appendChild(document.createTextNode(" ")); });
    card.appendChild(row);
  }
  var res = el("div", "results-box");
  if (j.results) { res.appendChild(el("p", null, "Results: " + j.results)); }
  else {
    res.appendChild(el("p", "results-pending", "Results still to come" + (j.results_due ? ". Worth checking back around " + j.results_due + "." : ". Add them later, when you know them.")));
  }
  card.appendChild(res);
  var edit = el("button", "btn btn-small", "Edit"); edit.type = "button";
  edit.addEventListener("click", function () { renderJournalEditor(editorWrap, j, reload); editorWrap.scrollIntoView(); });
  var actions = el("div", "my-actions"); actions.appendChild(edit); card.appendChild(actions);
  return card;
}
function renderJournalEditor(wrap, j, reload) {
  wrap.innerHTML = "";
  var form = el("form", "form-grid my-layer");
  form.appendChild(el("h2", null, j ? "Edit journal entry" : "New journal entry"));
  function field(labelText, input, hint) {
    var lab = el("label", "field", labelText);
    if (hint) lab.appendChild(el("span", "hint", hint));
    lab.appendChild(input); form.appendChild(lab); return input;
  }
  function textInput(val) { var i = el("input"); i.type = "text"; i.value = val || ""; return i; }
  var kind = el("select");
  ["practice", "divination", "dream"].forEach(function (k) { var o = el("option", null, titleCase(k)); o.value = k; if (j && j.kind === k) o.selected = true; kind.appendChild(o); });
  field("Kind", kind);
  var title = field("Title", textInput(j && j.title));
  var date = el("input"); date.type = "date"; date.value = (j && j.entry_date) || new Date().toISOString().slice(0, 10);
  field("Date", date);
  var moon = field("Moon phase", textInput(j && j.moon_phase), "Filled in for you when you start from an entry. Change it if your sky said otherwise.");
  var sign = field("Moon sign", textInput(j && j.moon_sign));
  var materials = field("Materials used", textInput(j && j.materials));
  var narrative = el("textarea"); narrative.value = (j && j.narrative) || "";
  field("What I did, changed, and felt", narrative);
  var resultsBox = el("div", "results-box");
  resultsBox.appendChild(el("p", "results-pending", "Results come later. Leave this blank now and complete it when you know what happened."));
  var results = el("textarea"); results.value = (j && j.results) || ""; results.placeholder = "Complete later...";
  var rLab = el("label", "field", "Results"); rLab.appendChild(results); resultsBox.appendChild(rLab);
  var due = el("input"); due.type = "date"; due.value = (j && j.results_due) || "";
  var dLab = el("label", "field", "Check back on"); dLab.appendChild(due); resultsBox.appendChild(dLab);
  form.appendChild(resultsBox);
  var save = el("button", "btn btn-primary", j ? "Save changes" : "Save entry"); save.type = "submit"; form.appendChild(save);
  if (j) {
    var del = el("button", "btn btn-danger", "Delete entry"); del.type = "button";
    del.addEventListener("click", function () {
      api("/api/me/journal/" + j.id, { method: "DELETE" }).then(function () { toast("Journal entry deleted."); reload(); })
        .catch(function () { toast("That entry could not be deleted."); });
    });
    form.appendChild(del);
  }
  form.addEventListener("submit", function (ev) {
    ev.preventDefault();
    var body = { kind: kind.value, title: title.value, entry_date: date.value, moon_phase: moon.value, moon_sign: sign.value, materials: materials.value, narrative: narrative.value, results: results.value, results_due: due.value || null };
    if (j && j.entry_ids) body.entry_ids = j.entry_ids;
    if (j && j.links) body.entry_ids = asArray(j.links).map(function (l) { return (l.entry || l).id; }).filter(Boolean);
    var call = j ? api("/api/me/journal/" + j.id, { method: "PUT", body: body }) : api("/api/me/journal", { method: "POST", body: body });
    call.then(function () { toast("Journal saved."); reload(); }).catch(function () {
      if (j) api("/api/me/journal/" + j.id, { method: "POST", body: body }).then(function () { toast("Journal saved."); reload(); }).catch(function () { toast("That entry could not be saved."); });
      else toast("That entry could not be saved.");
    });
  });
  wrap.appendChild(form);
  if (!j) {
    apiSoft("/api/today").then(function (t) {
      if (t && t.moon_phase && !moon.value) moon.value = t.moon_phase;
      if (t && t.moon_sign && !sign.value) sign.value = t.moon_sign;
      if (!due.value) due.value = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
    });
  }
  var first = form.querySelector("input, select, textarea"); if (first) first.focus();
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

function viewMine() {
  var root = el("div", "mine-hub");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "Mine"));
  root.appendChild(el("p", "measure", "Everything in your layer: the entries you saved, the collections you built, your journal, and your notes. Only you see any of this. It is kept apart from the sourced entries."));
  var list = el("div", "mine-list");
  root.appendChild(list);
  var rows = [
    { href: "#/favorites", title: "Favorites", desc: "Entries you saved for quick return.", path: "/api/me/favorites", keys: ["favorites", "entries", "results"], noun: "saved" },
    { href: "#/collections", title: "Collections", desc: "Groups you build yourself: a working, a season, a study list.", path: "/api/me/collections", keys: ["collections", "results"], noun: "collections" },
    { href: "#/journal", title: "Journal", desc: "What you did, and what answered. Results are filled in later.", path: "/api/me/journal", keys: ["journal", "entries", "results"], noun: "entries" },
    { href: "#/notes", title: "My notes", desc: "Every note you have written, across all entries.", path: "/api/me/notes", keys: ["notes", "results"], noun: "notes" }
  ];
  rows.forEach(function (r) {
    var a = el("a", "mine-row"); a.href = r.href;
    var main = el("span", "mine-row-main");
    main.appendChild(el("span", "mine-row-title", r.title));
    main.appendChild(el("span", "mine-row-desc", r.desc));
    a.appendChild(main);
    var count = el("span", "mine-row-count", "");
    a.appendChild(count);
    list.appendChild(a);
    apiSoft(r.path).then(function (data) {
      if (!data) return;
      var n = asArray(data, r.keys).length;
      count.textContent = n + " " + r.noun;
    });
  });
  var exportBox = el("div", "mine-export");
  exportBox.appendChild(el("p", null, "Your notes can never be stranded here. Export any time."));
  var expBtn = el("button", "btn", "Download my personal layer (JSON)"); expBtn.type = "button";
  expBtn.addEventListener("click", exportPersonalLayer);
  exportBox.appendChild(expBtn);
  root.appendChild(exportBox);
  setView(root, "Mine");
}

function viewNotes() {
  var root = el("div");
  root.appendChild(el("p", "my-kicker", "My layer"));
  root.appendChild(el("h1", null, "My notes"));
  root.appendChild(el("p", "measure", "Every note in your layer, newest first. Each note belongs to one entry; open the entry to add or change notes in context."));
  var wrap = el("div");
  wrap.appendChild(el("p", "loading", "Loading your notes..."));
  root.appendChild(wrap);
  setView(root, "My notes");
  api("/api/me/notes").then(function (data) {
    var notes = asArray(data, ["notes", "results"]);
    wrap.innerHTML = "";
    if (!notes.length) {
      wrap.appendChild(el("p", "empty-note", "No notes yet. Open any entry and write your first note in its My layer section."));
      return;
    }
    var nameLinks = {};
    notes.forEach(function (n) {
      var item = el("div", "note-item mine-note");
      item.appendChild(el("p", null, n.body || n.text || ""));
      var when = n.updated_at || n.created_at;
      if (when) item.appendChild(el("time", null, String(when).slice(0, 10)));
      var open = el("a", "entry-link", "Open the entry");
      open.href = "#/entry/" + escId(n.entry_id);
      item.appendChild(open);
      if (n.entry_id) (nameLinks[n.entry_id] = nameLinks[n.entry_id] || []).push(open);
      var del = el("button", "btn btn-small btn-danger", "Delete note"); del.type = "button";
      del.addEventListener("click", function () {
        api("/api/me/notes/" + n.id, { method: "DELETE" }).then(function () {
          toast("Note deleted.");
          viewNotes();
        }).catch(function () { toast("That note could not be deleted."); });
      });
      var acts = el("div", "my-actions"); acts.appendChild(del); item.appendChild(acts);
      wrap.appendChild(item);
    });
    /* Fill in entry names where the API gives them, capped so a long
       history does not fan out into hundreds of requests. */
    Object.keys(nameLinks).slice(0, 24).forEach(function (eid) {
      apiSoft("/api/entries/" + escId(eid)).then(function (raw) {
        if (!raw) return;
        var e = normEntry(raw);
        if (e && e.name) nameLinks[eid].forEach(function (a) { a.textContent = "Open " + e.name; });
      });
    });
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
  function setOffline() { strip.hidden = navigator.onLine; }
  window.addEventListener("online", setOffline);
  window.addEventListener("offline", setOffline);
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
    case "mine": case "favorites": case "collections": case "notes": return "mine";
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
  closePreview();
  var r = parseHash();
  var p = r.parts;
  updateBottomNav(p);
  if (!p.length) return viewHome();
  if (p[0] === "browse") return viewBrowse();
  if (p[0] === "volume" && p[1]) return viewVolume(p[1], r.params);
  if (p[0] === "entry" && p[1]) return viewEntry(p.slice(1).join("/"));
  if (p[0] === "search") return viewSearch(r.params);
  if (p[0] === "intentions") return viewIntentions();
  if (p[0] === "intention" && p[1]) return viewIntention(p[1]);
  if (p[0] === "materials") return viewMaterials();
  if (p[0] === "atlas" && p[1]) return viewAtlas(p.slice(1).join("/"), r.params);
  if (p[0] === "mine") return viewMine();
  if (p[0] === "notes") return viewNotes();
  if (p[0] === "favorites") return viewFavorites();
  if (p[0] === "collections") return viewCollections(r.params);
  if (p[0] === "journal") return viewJournal(r.params);
  var root = el("div");
  root.appendChild(el("h1", null, "That page is not in this book"));
  root.appendChild(el("p", null, "The link may be old, or the page may not be written yet."));
  var a = el("a", "btn btn-primary", "Back to the home doors"); a.href = "#/"; root.appendChild(a);
  setView(root, "Not found");
}
window.addEventListener("hashchange", route);
initChrome();
route();
