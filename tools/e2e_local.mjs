// Local end-to-end test for the Book of Shadows worker.
// Runs src/worker.js in Node against a local SQLite copy of the catalog
// (build one first:  python3 tools/import.py --local /tmp/bos-test.sqlite)
// with a minimal D1 adapter over node:sqlite and an ASSETS adapter over
// public/. Usage: node tools/e2e_local.mjs [db-path]
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dbPath = process.argv[2] || '/tmp/bos-test.sqlite';
const db = new DatabaseSync(dbPath);

function prepare(sql) {
  let params = [];
  const stmt = {
    bind(...p) { params = p; return stmt; },
    async all() {
      const rows = db.prepare(sql).all(...params);
      return { results: rows, success: true, meta: {} };
    },
    async first() {
      const row = db.prepare(sql).get(...params);
      return row === undefined ? null : row;
    },
    async run() {
      const r = db.prepare(sql).run(...params);
      return { success: true, meta: { last_row_id: Number(r.lastInsertRowid), changes: r.changes } };
    },
    _sql: sql, _params: () => params,
  };
  return stmt;
}
const DB = {
  prepare,
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const ASSETS = {
  async fetch(request) {
    const url = new URL(request.url);
    let p = path.join(root, 'public', url.pathname === '/' ? 'index.html' : url.pathname);
    if (!existsSync(p)) return new Response('not found', { status: 404 });
    const body = await readFile(p);
    return new Response(body, { status: 200, headers: { 'Content-Type': MIME[path.extname(p)] || 'application/octet-stream' } });
  },
};

const workerModule = await import(path.join(root, 'src/worker.js'));
const worker = workerModule.default;
const env = { DB, ASSETS, IMAGES: { async get() { return null; } }, ALLOW_LOCAL_USER: 'true' };
const envLocked = { ...env, ALLOW_LOCAL_USER: 'false' };

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}
async function call(urlPath, opts = {}, e = env) {
  const req = new Request('http://local' + urlPath, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.user ? { 'X-Local-User': opts.user } : {}), ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const res = await worker.fetch(req, e, {});
  const text = await res.text();
  let body; try { body = JSON.parse(text); } catch { body = text; }
  return { status: res.status, body };
}

// --- static + catalog ---
let r = await call('/');
check('GET / serves HTML', r.status === 200 && String(r.body).includes('Book of Shadows'));
r = await call('/api/volumes');
const total = (r.body.volumes || []).reduce((a, v) => a + (v.total ?? v.count ?? v.entry_count ?? 0), 0);
check('GET /api/volumes = 19 volumes, 3876 entries', (r.body.volumes || []).length === 19 && total === 3876, `total=${total}`);
r = await call('/api/volumes/2/entries?limit=3');
check('volume 2 entries paginate', (r.body.entries || []).length === 3);
r = await call('/api/search?q=protection');
check('search protection finds results', (r.body.total ?? (r.body.results || []).length) > 0);
r = await call('/api/search?q=Gamigin');
const names = JSON.stringify(r.body);
check('search alias Gamigin finds Samigina', names.includes('Samigina'));
r = await call('/api/search?q=zzzznope');
check('zero-result search returns suggestions, not a dead end', r.status === 200 && ('suggestions' in r.body || 'did_you_mean' in r.body), JSON.stringify(r.body).slice(0, 200));
r = await call('/api/autocomplete?q=samig');
check('autocomplete finds Samigina', JSON.stringify(r.body).includes('Samigina'));
r = await call('/api/entries/V18-SPR-004');
check('entry Samigina loads with prev/next', r.status === 200 && JSON.stringify(r.body).includes('Samigina') && JSON.stringify(r.body).includes('prev'));
r = await call('/api/entries/V16-WRK-001/graph');
check('local graph returns nodes', r.status === 200 && JSON.stringify(r.body).length > 50);
// --- Edition 1.3 export: section + corpus on every payload surface ---
{
  const amethystId = db.prepare("SELECT id FROM entries WHERE external_ref = 'V04-CRY-AMETHYST'").get()?.id;
  check('Amethyst catalog row resolved from the export', !!amethystId);
  r = await call(`/api/entries/${amethystId}`);
  check(
    'Amethyst entry carries its section and corpus core',
    r.body.entry?.section === 'Quartz, Chalcedony, Agate & Jasper' && r.body.entry?.corpus === 'core',
    JSON.stringify({ section: r.body.entry?.section, corpus: r.body.entry?.corpus }),
  );
  check('Amethyst entry has the full summary text', (r.body.entry?.summary || '').length > 100, `len=${(r.body.entry?.summary || '').length}`);
  r = await call('/api/search?q=amethyst');
  check(
    'search amethyst returns her with a section',
    (r.body.results || []).some((x) => x.id === amethystId && !!x.section && x.corpus === 'core'),
    JSON.stringify(r.body.results || []).slice(0, 200),
  );
  const osRow = db.prepare('SELECT id FROM entries WHERE volume_number = 19 ORDER BY id LIMIT 1').get();
  r = await call(`/api/entries/${osRow.id}`);
  check(
    'a Volume 19 entry reads corpus other_sources with a section',
    r.body.entry?.corpus === 'other_sources' && !!r.body.entry?.section,
    JSON.stringify({ corpus: r.body.entry?.corpus, section: r.body.entry?.section }),
  );
  const cross = db.prepare(
    `SELECT e.source_entry_id AS sid FROM edges e
       JOIN entries s ON s.id = e.source_entry_id
       JOIN entries t ON t.id = e.target_entry_id
      WHERE s.corpus != t.corpus LIMIT 1`,
  ).get();
  check('a real cross-corpus edge exists in the data', !!cross);
  if (cross) {
    r = await call(`/api/entries/${cross.sid}`);
    const flat = Object.values(r.body.edges?.outgoing || {}).flat().concat(Object.values(r.body.edges?.incoming || {}).flat());
    check(
      'edge payloads carry the target corpus and section',
      flat.length > 0 && flat.every((x) => 'corpus' in x && 'section' in x) &&
        flat.some((x) => x.corpus !== r.body.entry?.corpus),
      JSON.stringify(flat.slice(0, 2)),
    );
    r = await call(`/api/entries/${cross.sid}/graph`);
    check(
      'graph nodes carry corpus (incl. an other_sources node)',
      (r.body.nodes || []).every((n) => 'corpus' in n) && (r.body.nodes || []).some((n) => n.corpus === 'other_sources'),
      JSON.stringify((r.body.nodes || []).map((n) => n.corpus)),
    );
  }
}
// Hub rule (mobile graph spec): a degree>=20 node is never auto-expanded.
{
  const hub = 'V1-FND-001';
  const spokes = db.prepare("SELECT id FROM entries WHERE id != ? AND volume_number = 16 LIMIT 25").all(hub).map((x) => x.id);
  const ins = db.prepare('INSERT OR IGNORE INTO edges (source_entry_id, target_entry_id, relationship_type) VALUES (?, ?, ?)');
  for (const s of spokes) ins.run(s, hub, 'corresponds_to');
  ins.run(hub, 'V18-SPR-004', 'corresponds_to'); // sits behind the hub
  const others = db.prepare("SELECT id FROM entries WHERE volume_number = 17 LIMIT 3").all().map((x) => x.id);
  for (const s of others) ins.run('V18-SPR-004', s, 'see_also'); // degree 4, ranks into the top-20 overflow list
  const g = await call(`/api/entries/${spokes[0]}/graph?depth=2`);
  const hubNode = (g.body.nodes || []).find((n) => n.id === hub);
  check('hub node flagged with degree >= 20', !!hubNode && hubNode.hub === true && hubNode.degree >= 20, JSON.stringify(hubNode));
  check('entry behind hub is NOT a graph node', !(g.body.nodes || []).some((n) => n.id === 'V18-SPR-004'));
  check('entry behind hub appears in overflow list', (g.body.overflow || []).some((o) => o.id === 'V18-SPR-004'));
  check('graph node cap is 50', (g.body.nodes || []).length <= 50);
}
r = await call('/api/today');
check('today returns moon phase', r.status === 200 && JSON.stringify(r.body).includes('moon'));
// --- today extensions (Phase 5a): requested date, moon sign, planetary hours ---
const ZODIAC = ['Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo', 'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces'];
const CHALDEAN = ['Saturn', 'Jupiter', 'Mars', 'Sun', 'Venus', 'Mercury', 'Moon'];
check(
  'today default shape unchanged (fields + types)',
  typeof r.body.date === 'string' && typeof r.body.datetime === 'string' && typeof r.body.weekday === 'string' &&
    typeof r.body.planetary_day_ruler === 'string' && typeof r.body.moon_phase === 'string' &&
    typeof r.body.moon_age_days === 'number' && typeof r.body.illumination === 'number',
  JSON.stringify(r.body).slice(0, 200),
);
check('today default adds moon_sign, a zodiac sign', ZODIAC.includes(r.body.moon_sign), String(r.body.moon_sign));
check('today without lat/lon omits planetary hours entirely', !('planetary_hours' in r.body) && !('sunrise' in r.body) && !('sunset' in r.body));
r = await call('/api/today?date=2026-06-21');
check(
  'today requested 2026-06-21: Sunday, ruler Sun, date echoed',
  r.body.date === '2026-06-21' && r.body.weekday === 'Sunday' && r.body.planetary_day_ruler === 'Sun',
  JSON.stringify(r.body).slice(0, 200),
);
check('today requested date still returns a zodiac moon_sign', ZODIAC.includes(r.body.moon_sign), String(r.body.moon_sign));
r = await call('/api/today?date=2026-06-21&lat=41.3&lon=-72.7&tz=-240');
const ph = r.body.planetary_hours || {};
const hourLen = (h) => (Date.parse(h.end) - Date.parse(h.start)) / 60000;
check('today with lat/lon returns sunrise before sunset', typeof r.body.sunrise === 'string' && typeof r.body.sunset === 'string' && Date.parse(r.body.sunrise) < Date.parse(r.body.sunset), `${r.body.sunrise} .. ${r.body.sunset}`);
check('planetary hours: 12 day + 12 night entries', (ph.day || []).length === 12 && (ph.night || []).length === 12, JSON.stringify(Object.keys(ph)));
check('planetary hours: first day ruler is the day ruler (Sun)', ph.day?.[0]?.ruler === 'Sun', ph.day?.[0]?.ruler);
{
  const seq = [...(ph.day || []), ...(ph.night || [])].map((h) => h.ruler);
  const start = CHALDEAN.indexOf('Sun');
  check('planetary rulers follow Chaldean order across day into night', seq.length === 24 && seq.every((name, i) => CHALDEAN[(start + i) % 7] === name), seq.join(','));
}
check(
  'planetary hour boundaries contiguous (end = next start, day into night)',
  (ph.day || []).every((h, i, a) => i === 0 || a[i - 1].end === h.start) &&
    (ph.night || []).every((h, i, a) => i === 0 || a[i - 1].end === h.start) &&
    ph.day?.[11]?.end === ph.night?.[0]?.start,
);
check('planetary hours: sunrise/sunset match series ends', ph.day?.[0]?.start === r.body.sunrise && ph.day?.[11]?.end === r.body.sunset);
check('June at 41N: day hours longer than night hours', hourLen(ph.day?.[0] || {}) > hourLen(ph.night?.[0] || {}), `${hourLen(ph.day?.[0] || {})} vs ${hourLen(ph.night?.[0] || {})}`);
check('planetary hours current is null for a date that is not today', ph.current === null, JSON.stringify(ph.current));
// Pre-sunrise current hour (Phase 6b): the endpoint reads the real
// clock, so there is no HTTP seam for a fixed pre-sunrise instant and
// no public `now` param was added. The exported helper is exercised
// directly with fixed instants against the same sun math the
// endpoint uses; the HTTP checks above pin the response shape.
{
  const I = workerModule.__internals;
  check('worker exposes the planetary-current test seam', !!I && typeof I.planetaryCurrent === 'function' && typeof I.sunForLocalDate === 'function');
  if (I && typeof I.planetaryCurrent === 'function') {
    const tz = -300, lat = 41.3, lon = -72.7;
    const day = I.sunForLocalDate(2026, 12, 11, tz, lat, lon);
    const next = I.sunForLocalDate(2026, 12, 12, tz, lat, lon);
    const wd = new Date(Date.UTC(2026, 11, 11)).getUTCDay();
    check('sun events exist for the pre-sunrise fixture date', !!day && !!next && day.sunrise < day.sunset);
    const lastStretch = I.planetaryCurrent(day.sunrise - 30 * 60000, 2026, 12, 11, tz, lat, lon, wd, day, next);
    check('pre-sunrise, final stretch: current is night hour 12 of the previous night', !!lastStretch && lastStretch.period === 'night' && lastStretch.n === 12, JSON.stringify(lastStretch));
    const deepNight = I.planetaryCurrent(day.sunrise - 4 * 3600000, 2026, 12, 11, tz, lat, lon, wd, day, next);
    check('pre-sunrise, hours earlier: current is an earlier hour of the previous night', !!deepNight && deepNight.period === 'night' && deepNight.n >= 1 && deepNight.n < 12, JSON.stringify(deepNight));
    const midday = I.planetaryCurrent(day.sunrise + (day.sunset - day.sunrise) / 2, 2026, 12, 11, tz, lat, lon, wd, day, next);
    check('midday instant still resolves to a day hour', !!midday && midday.period === 'day' && midday.n >= 1 && midday.n <= 12, JSON.stringify(midday));
    const justDark = I.planetaryCurrent(day.sunset + 30 * 60000, 2026, 12, 11, tz, lat, lon, wd, day, next);
    check('just after sunset still resolves to night hour 1 of the same date', !!justDark && justDark.period === 'night' && justDark.n === 1, JSON.stringify(justDark));
    const notToday = I.planetaryCurrent(null, 2026, 12, 11, tz, lat, lon, wd, day, next);
    check('no instant (requested date) still resolves to null current', notToday === null, JSON.stringify(notToday));
    // Ruler continuity across the seam: the hour in force just before
    // sunrise is the last hour of yesterday's night table, whose ruler
    // continues the Chaldean sequence from yesterday's day ruler.
    const prevDate = new Date(Date.UTC(2026, 11, 11) - 86400000);
    const prevDay = I.sunForLocalDate(prevDate.getUTCFullYear(), prevDate.getUTCMonth() + 1, prevDate.getUTCDate(), tz, lat, lon);
    const prevWd = (wd + 6) % 7;
    const prevFirst = CHALDEAN.indexOf(['Sun', 'Moon', 'Mars', 'Mercury', 'Jupiter', 'Venus', 'Saturn'][prevWd]);
    const prevNight = I.hourSeries(prevDay.sunset, day.sunrise, prevFirst + 12, tz, day.sunrise - 30 * 60000);
    check('previous night table ends exactly at today sunrise and its hour 12 contains the pre-sunrise instant', prevNight.hours[11].end === I.hourSeries(day.sunrise, day.sunset, 0, tz, null).hours[0].start && prevNight.current === 12, JSON.stringify(prevNight.hours[11]));
  }
}

// --- personal layer + multi-user partitioning ---
const A = 'kyle@example.com', B = 'other@example.com';
r = await call('/api/me/notes', { method: 'POST', user: A, body: { entry_id: 'V18-SPR-004', body: 'Kyle note on Samigina' } });
check('user A creates note', r.status === 201, JSON.stringify(r.body).slice(0, 160));
const noteId = r.body.note?.id;
r = await call('/api/entries/V18-SPR-004', { user: A });
check('entry shows A their note', JSON.stringify(r.body).includes('Kyle note on Samigina'));
r = await call('/api/entries/V18-SPR-004', { user: B });
check('entry does NOT show A note to B', !JSON.stringify(r.body).includes('Kyle note on Samigina'));
r = await call('/api/me/notes', { user: B });
check('B note list is empty', (r.body.notes || []).length === 0);
r = await call(`/api/me/notes/${noteId}`, { method: 'PUT', user: B, body: { body: 'hijack attempt' } });
check('B cannot edit A note (404)', r.status === 404);
r = await call(`/api/me/notes/${noteId}`, { method: 'DELETE', user: B });
check('B cannot delete A note (404)', r.status === 404);
r = await call('/api/me/favorites', { method: 'POST', user: A, body: { entry_id: 'V16-WRK-001' } });
check('A adds favorite', r.status === 200 || r.status === 201);
r = await call('/api/me/favorites/V16-WRK-001', { method: 'DELETE', user: A });
check('A removes favorite via /:id path', r.status === 200 && r.body.favorite === false, JSON.stringify(r.body).slice(0, 120));
r = await call('/api/me/collections', { method: 'POST', user: A, body: { name: 'Test shelf' } });
const colId = r.body.collection?.id;
check('A creates collection', !!colId, JSON.stringify(r.body).slice(0, 160));
await call(`/api/me/collections/${colId}/items`, { method: 'POST', user: A, body: { entry_id: 'V16-WRK-001' } });
await call(`/api/me/collections/${colId}/items`, { method: 'POST', user: A, body: { entry_id: 'V16-WRK-002' } });
r = await call(`/api/me/collections/${colId}/items/reorder`, { method: 'POST', user: A, body: { order: ['V16-WRK-002', 'V16-WRK-001'], entry_ids: ['V16-WRK-002', 'V16-WRK-001'] } });
check('collection reorder via POST works', r.status === 200 && r.body.collection?.items?.[0]?.entry?.id === 'V16-WRK-002', JSON.stringify(r.body).slice(0, 200));
r = await call(`/api/me/collections/${colId}/export`, { user: A });
check('per-collection export works for owner', r.status === 200 && JSON.stringify(r.body).includes('Test shelf'));
r = await call(`/api/me/collections/${colId}/export`, { user: B });
check('per-collection export denied for B (404)', r.status === 404);
r = await call('/api/me/journal', { method: 'POST', user: A, body: { entry_date: '2026-12-10', title: 'Protection working', narrative: 'Did the thing', entry_ids: ['V16-WRK-001'] } });
const jId = r.body.journal_entry?.id || r.body.journal?.id || r.body.entry?.id || r.body.id;
check('A creates journal entry', r.status === 200 || r.status === 201, JSON.stringify(r.body).slice(0, 200));
if (jId) {
  r = await call(`/api/me/journal/${jId}`, { method: 'PUT', user: A, body: { results: 'Felt calmer the next day' } });
  check('deferred Results filled in later via PUT', r.status === 200, JSON.stringify(r.body).slice(0, 160));
}
// Phase 0 additions: lenses storage + reading progress.
r = await call('/api/me/lenses', { method: 'POST', user: A, body: { name: 'Protection shelf', query: 'protection', filters: { volume: '1', intention: 'protection' } } });
const lensId = r.body.lens?.id;
check('A creates a lens', (r.status === 200 || r.status === 201) && !!lensId, JSON.stringify(r.body).slice(0, 160));
r = await call('/api/me/lenses', { user: A });
check('A lists own lenses with parsed filters', r.body.lenses?.length === 1 && r.body.lenses[0].filters?.intention === 'protection');
r = await call(`/api/me/lenses/${lensId}`, { user: B });
check('B cannot read A lens (404)', r.status === 404);
r = await call(`/api/me/lenses/${lensId}`, { method: 'PUT', user: B, body: { name: 'Hijacked' } });
check('B cannot update A lens (404)', r.status === 404);
r = await call(`/api/me/lenses/${lensId}`, { method: 'PUT', user: A, body: { filters: { element: 'fire' } } });
check('A updates lens filters', r.status === 200 && r.body.lens?.filters?.element === 'fire', JSON.stringify(r.body).slice(0, 160));
r = await call(`/api/me/lenses/${lensId}/use`, { method: 'POST', user: A });
check('lens use touch sets last_used_at', r.status === 200 && !!r.body.lens?.last_used_at);
r = await call('/api/me/read', { method: 'POST', user: A, body: { entry_id: 'V1-FND-001', scroll_fraction: 0.42 } });
check('mark read accepts scroll_fraction', r.status === 200 && r.body.scroll_fraction === 0.42, JSON.stringify(r.body).slice(0, 120));
r = await call('/api/me/read', { method: 'POST', user: A, body: { entry_id: 'V1-FND-001', scroll_fraction: 1.7 } });
check('scroll_fraction out of range rejected', r.status === 400);
r = await call('/api/me/continue', { user: A });
check('continue returns scroll_fraction', r.body.recently_read?.some((x) => x.id === 'V1-FND-001' && x.scroll_fraction === 0.42), JSON.stringify(r.body.recently_read || []).slice(0, 200));
r = await call('/api/me/progress', { user: A });
check('progress returns per-volume aggregates + global', Array.isArray(r.body.volumes) && r.body.volumes.length === 19 && typeof r.body.global?.percent_read === 'number', JSON.stringify(r.body.global || {}));
check('progress counts built entries as denominator', r.body.volumes.every((v) => v.built_entries <= v.total_entries && v.percent_read <= 100));
r = await call(`/api/me/lenses/${lensId}`, { method: 'DELETE', user: A });
check('A deletes own lens', r.status === 200 && r.body.deleted === true);
// Unmark read (T-15 manual path): A read V1-FND-001 above with a fraction.
r = await call('/api/me/read/V1-FND-001', { method: 'DELETE', user: B });
check('B cannot unmark A read state (404)', r.status === 404);
r = await call('/api/me/read/V16-WRK-001', { method: 'DELETE', user: A });
check('unmarking an entry never read is 404', r.status === 404);
r = await call('/api/me/read/V1-FND-001', { method: 'DELETE', user: A });
check('A unmarks read', r.status === 200 && r.body.read === false && r.body.entry_id === 'V1-FND-001', JSON.stringify(r.body).slice(0, 120));
r = await call('/api/me/continue', { user: A });
check('continue drops the unmarked entry', !(r.body.recently_read || []).some((x) => x.id === 'V1-FND-001'));
r = await call('/api/me/progress', { user: A });
check('progress reflects the unmark (nothing read)', r.body.global?.total_read === 0, JSON.stringify(r.body.global || {}));
r = await call('/api/me/export', { user: A });
check('A export contains A note', JSON.stringify(r.body).includes('Kyle note on Samigina'));
r = await call('/api/me/export', { user: B });
check('B export contains none of A data', !JSON.stringify(r.body).includes('Kyle note on Samigina'));
r = await call('/api/me/notes', {}, envLocked);
check('no identity + local user off = 401', r.status === 401);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
