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
    return ct.indexOf("json") >= 0 ? res.json() : res.text();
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
    count: v.count != null ? v.count : (v.entry_count != null ? v.entry_count : v.total),
    built: v.built_count != null ? v.built_count : null,
    catalog: v.catalog_count != null ? v.catalog_count : null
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
  SAFETY_KEY_ORDER.forEach(function (k) {
    var v = s[k];
    if (v == null || v === "") return;
    seen[k] = true;
    parts.push({ key: k, label: SAFETY_LABELS[k] || titleCase(k), value: v });
  });
  Object.keys(s).forEach(function (k) {
    if (seen[k]) return;
    var v = s[k];
    if (v == null || v === "") return;
    parts.push({ key: k, label: titleCase(k), value: v });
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
  if (e.summary) card.appendChild(el("p", "summary", e.summary));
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
function openPreview(id, fromEl, opts) {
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
    if (opts && opts.cmap) {
      /* Connections map variant (Addendum 2 A3): the sheet carries
         two labelled actions. Centre on this re-seeds the map on the
         previewed entry; Open entry navigates to its page. */
      var actions = el("div", "preview-actions");
      var centre = el("button", "btn", "Centre on this");
      centre.type = "button";
      centre.addEventListener("click", function () {
        closePreview();
        location.hash = "#/atlas/" + escId(e.id);
      });
      actions.appendChild(centre);
      var openC = el("a", "btn btn-primary", "Open entry");
      openC.href = "#/entry/" + escId(e.id);
      openC.addEventListener("click", closePreview);
      actions.appendChild(openC);
      body.appendChild(actions);
      return;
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
          var isNow = isTodayView() && ph.current && ph.current.period === pair[0] && ph.current.n === h.n;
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
  apiSoft(todayUrl(localDateStr(new Date()))).then(function (t) {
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
      /* G2: counts count what the label says. Built and catalog are two
         labelled numbers, never one mixed total. */
      if (v.built != null && v.catalog != null) a.appendChild(el("span", "v-count", v.built + " built \u00B7 " + v.catalog + " in catalog"));
      else if (v.count != null) a.appendChild(el("span", "v-count", v.count + " entries"));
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
    cont.appendChild(el("span", "continue-label", "Continue in Volume " + toRoman(lastVol)));
    cont.appendChild(el("span", "continue-arrow", "\u2192"));
    root.appendChild(cont);
  }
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
    /* B1: category subheads and the entries inside them follow the
       volume's own list order as the API returns it (sort_order first),
       never an alphabetical re-sort. */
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
    if (offset > 0) { var prev = el("a", null, "Previous entries"); prev.href = "#/volume/" + num + "?offset=" + Math.max(0, offset - limit); pager.appendChild(prev); }
    if ((total != null && offset + items.length < total) || items.length === limit) {
      var next = el("a", null, "More entries"); next.href = "#/volume/" + num + "?offset=" + (offset + limit); pager.appendChild(next);
    }
    if (total != null) root.insertBefore(el("p", "meta-row", "Showing " + (offset + 1) + " to " + (offset + items.length) + " of " + total), list);
  }).catch(function (err) { list.innerHTML = ""; status.replaceWith(errorBox("This volume could not be loaded", err, "#/volume/" + num)); });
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
    String(value).split(/\n{2,}/).forEach(function (para) { if (para.trim()) container.appendChild(el("p", null, para.trim())); });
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
  order.forEach(function (k) { if (!skip[k] && sectionHasContent(sections[k])) keys.push(k); });
  Object.keys(sections).forEach(function (k) {
    if (skip[k] || keys.indexOf(k) >= 0) return;
    if (sectionHasContent(sections[k])) keys.push(k);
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
  root.appendChild(skeletonEntry());
  setView(root, "Entry");
  api("/api/entries/" + escId(id)).then(function (raw) {
    renderEntry(root, normEntry(raw), params, opts.restoreY != null ? opts.restoreY : null);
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
  }).catch(function (err) { root.innerHTML = ""; root.appendChild(errorBox("This entry could not be loaded", err, "#/entry/" + escId(id))); });
  /* Mark as read for the Continue reading rail. Best effort only.
     E10: the read-state POST fires once per fresh entry open, never
     on a scroll restore. */
  if (opts.restoreY == null) {
    fetch("/api/me/read", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ entry_id: id }) }).catch(function () {});
  }
}

function renderEntry(root, e, params, restoreY) {
  root.innerHTML = "";
  params = params || new URLSearchParams();
  var nameToId = edgeNameMap(e);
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
    var va = el("a", null, "Volume " + e.volume_number + (e.volume_title ? ": " + e.volume_title : ""));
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
  if (e.volume_number != null) {
    var volPill = el("span", "pill", "Volume " + e.volume_number);
    pills.appendChild(volPill);
    if (e.volume_title) volPill.textContent = "Volume " + e.volume_number + " \u00B7 " + e.volume_title;
    else getVolumes().then(function (vols) {
      var v = vols.filter(function (x) { return String(x.number) === String(e.volume_number); })[0];
      if (v && v.title) volPill.textContent = "Volume " + e.volume_number + " \u00B7 " + v.title;
    });
  }
  if (e.status === "built") pills.appendChild(el("span", "pill pill-built", "Full entry"));
  else if (e.status === "catalog") pills.appendChild(el("span", "pill pill-catalog", "Catalog entry"));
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

  /* Build state, in plain words. For catalog entries this honest panel
     replaces the summary, description, and uses (steps 5, 9, 10). */
  if (e.status === "catalog") {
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
     carries one (never invented). */
  var pairs = corrPairs(e);
  var sources = asArray(e.sources);
  var claims = asArray(e.claims);
  var totalEdges = e.edges_out.length + e.edges_in.length;
  if (e.summary) {
    var lead = el("p", "lead-summary", e.summary);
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
    if (k !== "lore" && k !== "history" && k !== "procedure" && sectionHasContent(sectionsObj[k])) familyKeyCount++;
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
      String(body).split(/\n{2,}/).forEach(function (para) { if (para.trim()) prose.appendChild(el("p", null, para.trim())); });
    }
    proseSection("Description", e.description);
    proseSection("Lore and history", sectionsObj.lore);
    proseSection("History", sectionsObj.history);
    proseSection("Uses and workings", e.uses);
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
      var sb = safetyBadge(item.safety_level);
      if (sb) li.appendChild(el("span", "safety-icon", sb));
      if (item.qualifier) {
        li.appendChild(el("span", "claim-note", item.qualifier));
        li.appendChild(el("span", "varies-marker", "Varies by tradition"));
      }
      var pv = el("button", "btn btn-small conn-preview", "Preview");
      pv.type = "button";
      pv.addEventListener("click", function () { openPreview(item.id, pv); });
      li.appendChild(pv);
      if (item.summary) li.appendChild(el("p", "conn-context", item.summary));
      if (item.context) {
        /* E4: Mentioned-in (incoming) context truncates at 140
           characters in the list; the full text lives in the preview. */
        var ctx = item.context;
        if (grp.dir === "in" && ctx.length > 140) ctx = ctx.slice(0, 140).replace(/\s+$/, "") + "\u2026";
        li.appendChild(el("p", "conn-context", ctx));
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
     placeholder card). Order still follows the volume; collection
     ORDER arrives with the Phase 5/6 collections work and is not
     faked here, only the label follows the arrival context. */
  var inCollection = viaMatch && viaMatch[1] === "collection";
  var prevLabel = inCollection ? "Previous in this collection" : "Previous in Volume " + toRoman(e.volume_number);
  var nextLabel = inCollection ? "Next in this collection" : "Next in Volume " + toRoman(e.volume_number);
  var pn = el("nav", "prev-next"); pn.setAttribute("aria-label", inCollection ? "Previous and next in this collection" : "Previous and next in this volume");
  if (e.prev) { var pa = el("a"); pa.href = "#/entry/" + escId(e.prev.id || e.prev); pa.setAttribute("data-nav-row", ""); pa.appendChild(el("span", "pn-label", prevLabel)); pa.appendChild(el("span", "pn-name", e.prev.name || "Previous entry")); pn.appendChild(pa); }
  if (e.next) { var na = el("a"); na.href = "#/entry/" + escId(e.next.id || e.next); na.setAttribute("data-nav-row", ""); na.appendChild(el("span", "pn-label", nextLabel)); na.appendChild(el("span", "pn-name", e.next.name || "Next entry")); pn.appendChild(na); }
  if (pn.children.length) main.appendChild(pn);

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
    call.then(function () {
      clearError();
      favBtn.setAttribute("aria-pressed", String(now));
      favBtn.textContent = now ? "Saved" : "Save as favorite";
      toast(now ? "Saved to your favorites." : "Removed from your favorites.");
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
        /* E8: one tap lands IN the new journal entry's editor. */
        toast("Journal entry started");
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
  var notes = asArray(my.notes, ["notes"]).slice().sort(function (a, b) {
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
          api("/api/me/notes/" + n.id, { method: "PUT", body: { body: ta.value } }).then(function () {
            clearError();
            n.body = ta.value;
            toast("Note updated.");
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
    api("/api/me/notes", { method: "POST", body: { entry_id: e.id, body: ta.value } }).then(function () {
      clearError();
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
/* Result families (S1). The corpus has no entry-type field: category
   holds intentions (Vol XVI) and form types (Vol XVII), never a type,
   so family derives from the volume, which IS the book's type system.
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

/* Family expansion states persist per query within the session and
   reset on a new query (S8). */
var searchGroupState = { key: "", expanded: {} };
function groupStateFor(key) {
  if (searchGroupState.key !== key) searchGroupState = { key: key, expanded: {} };
  return searchGroupState.expanded;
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
  getVolumes().then(function (vols) {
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
  query.set("limit", "200");
  var displayTotal = null;
  api("/api/search?" + query.toString()).then(function (data) {
    var rawItems = asArray(data, ["results", "entries", "items"]);
    /* DROP rule: duplicate-status entries never render in reader UI,
       and the frozen search includes them, so they are filtered here
       and the count line counts what is actually listed (G2). */
    var items = rawItems.filter(function (e) { return normEntry(e).status !== "duplicate"; });
    var dropped = rawItems.length - items.length;
    if (data && data.total != null) {
      /* Whole set returned: the honest total is the listed count.
         Larger sets: subtract the duplicates this page carried. */
      displayTotal = data.total <= rawItems.length ? items.length : Math.max(items.length, data.total - dropped);
    } else displayTotal = items.length;
    status.remove();
    renderSearchResults(resultsBox, countLine, data, items, displayTotal, params, sort, volTitles);
    if (opts.restoreY != null) window.scrollTo(0, opts.restoreY);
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
    apiSoft("/api/facets").then(function (f) {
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
        call.then(function () {
          toast("Lens saved.");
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

/* Render the result set: grouped by family under Best match (S1),
   one flat list for every other sort. */
function renderSearchResults(box, countLine, data, items, displayTotal, params, sort, volTitles) {
  box.innerHTML = "";
  var facetKeys = FACET_DEFS.map(function (f) { return f.key; });
  var m = facetKeys.filter(function (k) { return !!params.get(k); }).length;
  countLine.textContent = displayTotal + (displayTotal === 1 ? " result" : " results") + (m ? " \u00B7 " + m + (m === 1 ? " filter" : " filters") + " on" : "");
  if (!items.length) {
    var zeroList = el("ul", "card-list");
    zeroList.appendChild(noResultsItem(data, params));
    box.appendChild(zeroList);
    return;
  }
  if (sort !== "relevance" || items.length === 1) { box.appendChild(flatResultList(items)); return; }
  var key = (params.get("q") || "") + "|" + facetKeys.map(function (k) { return params.get(k) || ""; }).join("|");
  var expanded = groupStateFor(key);
  var byFamily = {}, famSeen = [];
  items.forEach(function (e) {
    var f = familyOf(normEntry(e));
    if (!byFamily[f]) { byFamily[f] = []; famSeen.push(f); }
    byFamily[f].push(e);
  });
  if (famSeen.length >= 3) {
    FAMILY_ORDER.forEach(function (f) {
      if (byFamily[f]) box.appendChild(resultGroup(f, byFamily[f], f, expanded));
    });
    return;
  }
  var byVol = {}, volSeen = [];
  items.forEach(function (e) {
    var n = normEntry(e).volume_number;
    if (!byVol[n]) { byVol[n] = []; volSeen.push(n); }
    byVol[n].push(e);
  });
  if (volSeen.length >= 2) {
    volSeen.sort(function (a, b) { return a - b; });
    volSeen.forEach(function (n) {
      var label = "Volume " + toRoman(n) + (volTitles && volTitles[n] ? " \u00B7 " + volTitles[n] : "");
      box.appendChild(resultGroup(label, byVol[n], "Volume " + toRoman(n), expanded));
    });
    return;
  }
  box.appendChild(flatResultList(items));
}
function flatResultList(items) {
  var list = el("ul", "card-list");
  items.forEach(function (e) {
    var li = el("li"); li.appendChild(entryCard(e, { oneLine: true })); list.appendChild(li);
  });
  return list;
}
/* One collapsible result group (S1 collapse law): 5 or fewer results
   rest expanded with no toggle; 6 or more show the first 5 with a
   "Show all N in <Group>" button. The header chevron toggles the same
   state where a toggle exists. */
function resultGroup(label, items, toggleName, expanded) {
  var sec = el("section", "result-group");
  var head = el("h2", "result-group-head");
  var hasToggle = items.length > 5;
  var isOpen = !hasToggle || !!expanded[label];
  function paint() {
    var list = sec.querySelector("ul");
    list.innerHTML = "";
    var shown = isOpen ? items : items.slice(0, 5);
    shown.forEach(function (e) {
      var li = el("li"); li.appendChild(entryCard(e, { oneLine: true })); list.appendChild(li);
    });
    var btn = sec.querySelector(".group-show-all");
    if (btn) btn.textContent = isOpen ? "Show fewer" : "Show all " + items.length + " in " + toggleName;
    var chev = sec.querySelector(".group-chev");
    if (chev) chev.textContent = isOpen ? "\u25BE" : "\u25B8";
    var headBtn = sec.querySelector(".group-toggle");
    if (headBtn) headBtn.setAttribute("aria-expanded", String(isOpen));
  }
  function toggle() {
    isOpen = !isOpen;
    if (isOpen) expanded[label] = true; else delete expanded[label];
    paint();
  }
  if (hasToggle) {
    var hb = el("button", "group-toggle"); hb.type = "button";
    hb.appendChild(el("span", "group-name", label));
    hb.appendChild(el("span", "count-badge", String(items.length)));
    hb.appendChild(el("span", "group-chev", "\u25BE"));
    hb.addEventListener("click", toggle);
    head.appendChild(hb);
  } else {
    head.appendChild(el("span", "group-name", label));
    head.appendChild(el("span", "count-badge", String(items.length)));
  }
  sec.appendChild(head);
  sec.appendChild(el("ul", "card-list"));
  if (hasToggle) {
    var sb = el("button", "btn btn-quiet group-show-all"); sb.type = "button";
    sb.addEventListener("click", toggle);
    sec.appendChild(sb);
  }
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
      if (node.hub) li.appendChild(el("span", "claim-note", " \u00B7 " + (node.degree != null ? node.degree : "many") + " connections"));
      var pv = el("button", "btn btn-small conn-preview", "Preview");
      pv.type = "button";
      pv.addEventListener("click", function () { openPreview(nid, pv); });
      li.appendChild(pv);
      if (node.summary) li.appendChild(el("p", "conn-context", node.summary));
      var ctx = m.treeContext[nid] || "";
      if (!ctx && (m.depth[nid] || 0) > 1 && m.parent[nid] && m.nodes[m.parent[nid]]) {
        ctx = "Via " + m.nodes[m.parent[nid]].name;
      }
      if (ctx) {
        if (dir === "in" && ctx.length > 140) ctx = ctx.slice(0, 140).replace(/\s+$/, "") + "\u2026";
        li.appendChild(el("p", "conn-context", ctx));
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
    main.addEventListener("click", function () { openPreview(nid, main, { cmap: true }); });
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
    if (!items.length) { list.appendChild(el("li", "empty-note", "No favorites yet. Open any entry and choose Save as favorite.")); return; }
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

/* One lens row in Mine. Apply here never POSTs /use: the Mine list
   order is the reader's own business (T-15), while Search-rail taps
   are what feed most-recently-used. Delete asks inline (L4), then
   follows the held-delete Undo pattern (T-16a). */
function mineLensRow(lens) {
  var row = el("div", "mine-lens-row");
  var main = el("span", "mine-row-main");
  main.appendChild(el("span", "mine-row-title", lens.name));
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
  /* Reading row: its count comes from the progress endpoint's global
     block, not the list-length pattern the other rows use. */
  var readRow = el("a", "mine-row"); readRow.href = "#/reading";
  var readMain = el("span", "mine-row-main");
  readMain.appendChild(el("span", "mine-row-title", "Reading"));
  readMain.appendChild(el("span", "mine-row-desc", "Where you left off, and how much of each volume you have read."));
  readRow.appendChild(readMain);
  var readCount = el("span", "mine-row-count", "");
  readRow.appendChild(readCount);
  list.appendChild(readRow);
  apiSoft("/api/me/progress").then(function (data) {
    if (data && data.global) readCount.textContent = data.global.total_read + " of " + data.global.total_built + " read";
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
        var acts = el("div", "my-actions");
        var un = el("button", "btn btn-small", "Mark as unread"); un.type = "button";
        un.addEventListener("click", function () {
          api("/api/me/read/" + escId(e.id), { method: "DELETE" }).then(function () {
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
    case "mine": case "favorites": case "collections": case "notes": case "reading": return "mine";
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
  if (p[0] === "volume" && p[1]) return viewVolume(p[1], r.params);
  if (p[0] === "search") return viewSearch(r.params, { restoreY: wasPop ? savedScrollFor("#/search") : null });
  if (p[0] === "intentions") return viewIntentions();
  if (p[0] === "intention" && p[1]) return viewIntention(p[1]);
  if (p[0] === "materials") return viewMaterials();
  if (p[0] === "atlas" && p[1]) return viewAtlas(p.slice(1).join("/"), r.params);
  if (p[0] === "mine") return viewMine();
  if (p[0] === "reading") return viewReading();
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
