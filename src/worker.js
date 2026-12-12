// Book of Shadows — Cloudflare Worker API
// Single Worker, no build step, no dependencies.
// Serves the static front end via the ASSETS binding and the JSON API under
// /api/, backed by D1 (binding DB) and R2 (binding IMAGES).
//
// Auth model:
//   - Catalog reads are public.
//   - The personal layer (/api/me/*) requires an identity:
//       1. Cloudflare Access header Cf-Access-Authenticated-User-Email, or
//       2. when env.ALLOW_LOCAL_USER === 'true' (local dev only), the
//          X-Local-User header, defaulting to 'kyle'.
//     There is deliberately no other fallback: without one of the above the
//     personal layer returns 401 and is never publicly writable.

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

function error(status, message) {
  return json({ error: message }, status);
}

function parseJsonField(value, fallback) {
  if (value == null) return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function clampInt(raw, def, min, max) {
  const n = Number.parseInt(raw, 10);
  if (Number.isNaN(n)) return def;
  return Math.min(max, Math.max(min, n));
}

function pagination(url) {
  return {
    limit: clampInt(url.searchParams.get('limit'), 100, 1, 200),
    offset: clampInt(url.searchParams.get('offset'), 0, 0, 1_000_000),
  };
}

async function readBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

// Same-origin CORS only: reflect the Origin header back solely when it
// matches the request host. Never a wildcard.
function corsHeaders(request, url) {
  const origin = request.headers.get('Origin');
  if (!origin) return {};
  try {
    if (new URL(origin).host === url.host) {
      return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
    }
  } catch {
    /* malformed Origin: no CORS headers */
  }
  return {};
}

const CATALOG_CACHE = { 'Cache-Control': 'public, max-age=60' };
const SEARCH_CACHE = { 'Cache-Control': 'public, max-age=30' };
const NO_STORE = { 'Cache-Control': 'private, no-store' };

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

function resolveUserId(request, env) {
  const accessEmail = request.headers.get('Cf-Access-Authenticated-User-Email');
  if (accessEmail && accessEmail.trim()) return accessEmail.trim().toLowerCase();
  if (env.ALLOW_LOCAL_USER === 'true') {
    const local = request.headers.get('X-Local-User');
    return (local && local.trim() ? local.trim().toLowerCase() : 'kyle');
  }
  return null;
}

async function ensureUser(env, userId) {
  await env.DB.prepare(
    `INSERT INTO users (id, display_name) VALUES (?, ?)
     ON CONFLICT(id) DO NOTHING`,
  )
    .bind(userId, userId.includes('@') ? userId.split('@')[0] : userId)
    .run();
  return userId;
}

// Returns { userId } or a 401 Response.
async function requireUser(request, env) {
  const userId = resolveUserId(request, env);
  if (!userId) {
    return {
      response: error(
        401,
        'Authentication required. The personal layer is only available through Cloudflare Access (or local dev with ALLOW_LOCAL_USER=true).',
      ),
    };
  }
  await ensureUser(env, userId);
  return { userId };
}

// Optional identity for public endpoints that can enrich with personal data.
function optionalUserId(request, env) {
  return resolveUserId(request, env);
}

// ---------------------------------------------------------------------------
// Entry shaping
// ---------------------------------------------------------------------------

function entrySummary(row) {
  if (!row) return null;
  return {
    id: row.id,
    volume_number: row.volume_number,
    category: row.category,
    name: row.name,
    slug: row.slug,
    summary: row.summary,
    latin_name: row.latin_name,
    safety_level: row.safety_level,
    evidence_grade: row.evidence_grade,
    closed_practice: !!row.closed_practice,
    status: row.status,
    has_image: !!row.has_image,
    sort_order: row.sort_order,
    section: row.section ?? null,
    corpus: row.corpus || 'core',
  };
}

function entryFull(row) {
  return {
    ...entrySummary(row),
    description: row.description,
    uses: row.uses,
    sections: parseJsonField(row.sections_json, {}),
    correspondences: parseJsonField(row.correspondences_json, {}),
    safety: parseJsonField(row.safety_json, {}),
    tradition: row.tradition,
    aliases: parseJsonField(row.aliases_json, []),
    pronunciation: row.pronunciation,
    duplicate_of: row.duplicate_of,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function entryExists(env, entryId) {
  const row = await env.DB.prepare('SELECT id FROM entries WHERE id = ?')
    .bind(entryId)
    .first();
  return !!row;
}

// ---------------------------------------------------------------------------
// Catalog endpoints
// ---------------------------------------------------------------------------

async function listVolumes(env) {
  const { results } = await env.DB.prepare(
    `SELECT v.number, v.slug, v.title, v.subtitle, v.sort_order,
            COUNT(e.id) AS entry_count,
            COALESCE(SUM(CASE WHEN e.status = 'built' THEN 1 ELSE 0 END), 0) AS built_count,
            COALESCE(SUM(CASE WHEN e.status = 'catalog' THEN 1 ELSE 0 END), 0) AS catalog_count,
            COALESCE(SUM(CASE WHEN e.status = 'duplicate' THEN 1 ELSE 0 END), 0) AS duplicate_count
       FROM volumes v
       LEFT JOIN entries e ON e.volume_number = v.number
      GROUP BY v.number
      ORDER BY v.sort_order, v.number`,
  ).all();
  return json({ volumes: results }, 200, CATALOG_CACHE);
}

async function listVolumeEntries(env, url, volumeNumber) {
  const volume = await env.DB.prepare('SELECT * FROM volumes WHERE number = ?')
    .bind(volumeNumber)
    .first();
  if (!volume) return error(404, `Volume ${volumeNumber} not found`);

  const { limit, offset } = pagination(url);
  const status = url.searchParams.get('status');
  const q = (url.searchParams.get('q') || '').trim();

  const where = ['volume_number = ?'];
  const binds = [volumeNumber];
  if (status) {
    where.push('status = ?');
    binds.push(status);
  }
  if (q) {
    where.push('(name LIKE ? OR aliases_json LIKE ? OR latin_name LIKE ?)');
    const like = `%${q}%`;
    binds.push(like, like, like);
  }
  const whereSql = where.join(' AND ');

  const totalRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM entries WHERE ${whereSql}`,
  )
    .bind(...binds)
    .first();

  const { results } = await env.DB.prepare(
    `SELECT * FROM entries WHERE ${whereSql}
      ORDER BY sort_order, name LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();

  return json(
    {
      volume,
      total: totalRow.n,
      limit,
      offset,
      entries: results.map(entrySummary),
    },
    200,
    CATALOG_CACHE,
  );
}

async function getEntry(env, request, id) {
  const row = await env.DB.prepare('SELECT * FROM entries WHERE id = ?')
    .bind(id)
    .first();
  if (!row) return error(404, `Entry ${id} not found`);

  const [claimsRes, imagesRes, outRes, inRes, prev, next, intentionsRes] =
    await Promise.all([
      env.DB.prepare(
        `SELECT c.id, c.claim_text, c.evidence_grade, c.validated,
                s.id AS source_id, s.citation AS source_citation,
                s.author AS source_author, s.title AS source_title,
                s.url AS source_url, s.notes AS source_notes
           FROM claims c
           LEFT JOIN sources s ON s.id = c.source_id
          WHERE c.entry_id = ?
          ORDER BY c.id`,
      )
        .bind(id)
        .all(),
      env.DB.prepare(
        'SELECT * FROM entry_images WHERE entry_id = ? ORDER BY sort_order, id',
      )
        .bind(id)
        .all(),
      env.DB.prepare(
        `SELECT g.relationship_type, g.context, g.qualifier,
                t.id AS entry_id, t.name, t.summary, t.volume_number, t.status,
                t.corpus AS target_corpus, t.section AS target_section
           FROM edges g
           JOIN entries t ON t.id = g.target_entry_id
          WHERE g.source_entry_id = ?
          ORDER BY g.relationship_type, t.name`,
      )
        .bind(id)
        .all(),
      env.DB.prepare(
        `SELECT g.relationship_type, g.context, g.qualifier,
                s.id AS entry_id, s.name, s.summary, s.volume_number, s.status,
                s.corpus AS target_corpus, s.section AS target_section
           FROM edges g
           JOIN entries s ON s.id = g.source_entry_id
          WHERE g.target_entry_id = ?
          ORDER BY g.relationship_type, s.name`,
      )
        .bind(id)
        .all(),
      env.DB.prepare(
        `SELECT id, name, slug FROM entries
          WHERE volume_number = ?
            AND (sort_order < ? OR (sort_order = ? AND id < ?))
          ORDER BY sort_order DESC, id DESC LIMIT 1`,
      )
        .bind(row.volume_number, row.sort_order, row.sort_order, id)
        .first(),
      env.DB.prepare(
        `SELECT id, name, slug FROM entries
          WHERE volume_number = ?
            AND (sort_order > ? OR (sort_order = ? AND id > ?))
          ORDER BY sort_order ASC, id ASC LIMIT 1`,
      )
        .bind(row.volume_number, row.sort_order, row.sort_order, id)
        .first(),
      env.DB.prepare(
        'SELECT intention FROM entry_intentions WHERE entry_id = ? ORDER BY intention',
      )
        .bind(id)
        .all(),
    ]);

  // Claims, with their sources collected into a per-entry source list.
  const claims = [];
  const sourcesById = new Map();
  for (const c of claimsRes.results) {
    claims.push({
      id: c.id,
      claim_text: c.claim_text,
      evidence_grade: c.evidence_grade,
      validated: !!c.validated,
      source_id: c.source_id,
    });
    if (c.source_id && !sourcesById.has(c.source_id)) {
      sourcesById.set(c.source_id, {
        id: c.source_id,
        citation: c.source_citation,
        author: c.source_author,
        title: c.source_title,
        url: c.source_url,
        notes: c.source_notes,
      });
    }
  }

  const groupEdges = (rows) => {
    const grouped = {};
    for (const r of rows) {
      (grouped[r.relationship_type] ||= []).push({
        entry_id: r.entry_id,
        name: r.name,
        summary: r.summary,
        volume_number: r.volume_number,
        status: r.status,
        corpus: r.target_corpus || 'core',
        section: r.target_section ?? null,
        context: r.context,
        qualifier: r.qualifier,
      });
    }
    return grouped;
  };

  // Personal layer for the current user, when an identity is available.
  let my = null;
  const userId = optionalUserId(request, env);
  if (userId) {
    const [notesRes, fav] = await Promise.all([
      env.DB.prepare(
        `SELECT id, body, created_at, updated_at FROM notes
          WHERE user_id = ? AND entry_id = ? ORDER BY created_at`,
      )
        .bind(userId, id)
        .all(),
      env.DB.prepare(
        'SELECT entry_id FROM favorites WHERE user_id = ? AND entry_id = ?',
      )
        .bind(userId, id)
        .first(),
    ]);
    my = { notes: notesRes.results, is_favorite: !!fav };
  }

  return json(
    {
      entry: entryFull(row),
      intentions: intentionsRes.results.map((r) => r.intention),
      claims,
      sources: [...sourcesById.values()],
      images: imagesRes.results.map((img) => ({
        id: img.id,
        url: `/api/img/${encodeURIComponent(img.r2_key)}`,
        r2_key: img.r2_key,
        alt: img.alt,
        caption: img.caption,
        kind: img.kind,
        sort_order: img.sort_order,
      })),
      edges: {
        outgoing: groupEdges(outRes.results),
        incoming: groupEdges(inRes.results),
      },
      prev: prev || null,
      next: next || null,
      my,
    },
    200,
    CATALOG_CACHE,
  );
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

// Build a safe FTS5 MATCH expression: each term becomes a quoted prefix
// query ("term"*) and terms are ANDed. User input can never inject FTS
// operators because every term is double-quoted with quotes stripped.
function ftsMatch(q) {
  const terms = q
    .split(/\s+/)
    .map((t) => t.replace(/["*^]/g, '').trim())
    .filter(Boolean)
    .slice(0, 8);
  if (!terms.length) return null;
  return terms.map((t) => `"${t}"*`).join(' ');
}

function correspondenceFilter(column, key) {
  // correspondences_json values are usually arrays, sometimes scalars.
  // json_each covers both (a scalar yields a single row).
  return `(EXISTS (
      SELECT 1 FROM json_each(entries.correspondences_json, '$."${key}"') je
       WHERE lower(je.value) = lower(?)
    ) OR lower(json_extract(entries.correspondences_json, '$."${key}"')) = lower(?))`;
}

async function search(env, url) {
  const q = (url.searchParams.get('q') || '').trim();
  const volume = url.searchParams.get('volume');
  const intention = (url.searchParams.get('intention') || '').trim();
  const element = (url.searchParams.get('element') || '').trim();
  const planet = (url.searchParams.get('planet') || '').trim();
  const safety = (url.searchParams.get('safety') || '').trim();
  const sort = (url.searchParams.get('sort') || 'relevance').toLowerCase();
  const { limit, offset } = pagination(url);

  const filters = [];
  const filterBinds = [];
  if (volume) {
    filters.push('entries.volume_number = ?');
    filterBinds.push(Number.parseInt(volume, 10));
  }
  if (intention) {
    filters.push(
      `EXISTS (SELECT 1 FROM entry_intentions ei
                WHERE ei.entry_id = entries.id AND lower(ei.intention) = lower(?))`,
    );
    filterBinds.push(intention);
  }
  if (element) {
    filters.push(correspondenceFilter('correspondences_json', 'element'));
    filterBinds.push(element, element);
  }
  if (planet) {
    filters.push(correspondenceFilter('correspondences_json', 'planet'));
    filterBinds.push(planet, planet);
  }
  if (safety) {
    filters.push('entries.safety_level = ?');
    filterBinds.push(safety);
  }
  const filterSql = filters.length ? ` AND ${filters.join(' AND ')}` : '';

  const orderBy = {
    az: 'entries.name ASC',
    volume: 'entries.volume_number ASC, entries.sort_order ASC, entries.name ASC',
    connected:
      '(SELECT COUNT(*) FROM edges g WHERE g.source_entry_id = entries.id OR g.target_entry_id = entries.id) DESC, entries.name ASC',
    relevance: q ? 'rank ASC, entries.name ASC' : 'entries.name ASC',
  }[sort] || 'entries.name ASC';

  let total = 0;
  let rows = [];
  let usedFts = false;

  const match = q ? ftsMatch(q) : null;
  if (match) {
    const totalRow = await env.DB.prepare(
      `SELECT COUNT(*) AS n
         FROM entries_fts f
         JOIN entries ON entries.id = f.entry_id
        WHERE f.entries_fts MATCH ?${filterSql}`,
    )
      .bind(match, ...filterBinds)
      .first();
    total = totalRow.n;
    if (total > 0) {
      usedFts = true;
      const res = await env.DB.prepare(
        `SELECT entries.*, bm25(entries_fts) AS rank
           FROM entries_fts f
           JOIN entries ON entries.id = f.entry_id
          WHERE f.entries_fts MATCH ?${filterSql}
          ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
      )
        .bind(match, ...filterBinds, limit, offset)
        .all();
      rows = res.results;
    }
  }

  if (!usedFts) {
    // Browse mode (no query) or LIKE fallback so a search never dead-ends
    // just because FTS tokenisation missed a folk name or Latin name.
    const likeWhere = [];
    const likeBinds = [];
    if (q) {
      const like = `%${q}%`;
      likeWhere.push(
        '(entries.name LIKE ? OR entries.aliases_json LIKE ? OR entries.latin_name LIKE ? OR entries.summary LIKE ?)',
      );
      likeBinds.push(like, like, like, like);
    }
    const whereSql =
      (likeWhere.length ? ` WHERE ${likeWhere.join(' AND ')}` : ' WHERE 1 = 1') +
      filterSql;
    const binds = [...likeBinds, ...filterBinds];
    const totalRow = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM entries${whereSql}`,
    )
      .bind(...binds)
      .first();
    total = totalRow.n;
    const res = await env.DB.prepare(
      `SELECT entries.* FROM entries${whereSql}
        ORDER BY ${orderBy.replaceAll('rank ASC, ', '')} LIMIT ? OFFSET ?`,
    )
      .bind(...binds, limit, offset)
      .all();
    rows = res.results;
  }

  const out = {
    q,
    total,
    limit,
    offset,
    sort,
    results: rows.map(entrySummary),
  };

  if (total === 0 && q) {
    out.suggestions = await searchSuggestions(env, q);
  }
  return json(out, 200, SEARCH_CACHE);
}

// Nearby entries / intentions offered when a search finds nothing, so the
// reader always has a next step instead of a dead end.
async function searchSuggestions(env, q) {
  const firstTerm = q.split(/\s+/)[0] || q;
  const like = `%${firstTerm}%`;
  const [entriesRes, intentionsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM entries
        WHERE name LIKE ? OR aliases_json LIKE ? OR latin_name LIKE ?
        ORDER BY name LIMIT 5`,
    )
      .bind(like, like, like)
      .all(),
    env.DB.prepare(
      `SELECT intention, COUNT(*) AS count FROM entry_intentions
        WHERE intention LIKE ? GROUP BY intention ORDER BY count DESC LIMIT 5`,
    )
      .bind(like)
      .all(),
  ]);
  return {
    entries: entriesRes.results.map(entrySummary),
    intentions: intentionsRes.results.map((r) => ({
      intention: r.intention,
      count: r.count,
    })),
  };
}

async function autocomplete(env, url) {
  const q = (url.searchParams.get('q') || '').trim();
  if (q.length < 1) return json({ entries: [], intentions: [], materials: [] }, 200, SEARCH_CACHE);
  const like = `%${q}%`;
  const prefix = `${q}%`;

  const [entriesRes, intentionsRes, materialsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT * FROM entries
        WHERE name LIKE ? OR aliases_json LIKE ? OR latin_name LIKE ?
        ORDER BY (name LIKE ?) DESC, name LIMIT 4`,
    )
      .bind(like, like, like, prefix)
      .all(),
    env.DB.prepare(
      `SELECT intention, COUNT(*) AS count FROM entry_intentions
        WHERE intention LIKE ? GROUP BY intention ORDER BY count DESC LIMIT 2`,
    )
      .bind(like)
      .all(),
    // Materials: plants (III), crystals & minerals (IV), colors (VI).
    env.DB.prepare(
      `SELECT * FROM entries
        WHERE volume_number IN (3, 4, 6)
          AND (name LIKE ? OR aliases_json LIKE ? OR latin_name LIKE ?)
        ORDER BY (name LIKE ?) DESC, name LIMIT 4`,
    )
      .bind(like, like, like, prefix)
      .all(),
  ]);

  const entryIds = new Set(entriesRes.results.map((r) => r.id));
  const materials = materialsRes.results
    .filter((r) => !entryIds.has(r.id))
    .slice(0, 2)
    .map(entrySummary);

  return json(
    {
      entries: entriesRes.results.map(entrySummary),
      intentions: intentionsRes.results.map((r) => ({
        intention: r.intention,
        count: r.count,
      })),
      materials,
    },
    200,
    SEARCH_CACHE,
  );
}

// ---------------------------------------------------------------------------
// Intentions & facets
// ---------------------------------------------------------------------------

async function listIntentions(env) {
  const { results } = await env.DB.prepare(
    `SELECT intention, COUNT(*) AS count FROM entry_intentions
      GROUP BY intention ORDER BY count DESC, intention ASC`,
  ).all();
  return json({ intentions: results }, 200, CATALOG_CACHE);
}

async function intentionEntries(env, url, intention) {
  const { limit, offset } = pagination(url);
  const totalRow = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM entry_intentions
      WHERE lower(intention) = lower(?)`,
  )
    .bind(intention)
    .first();
  const { results } = await env.DB.prepare(
    `SELECT e.* FROM entry_intentions ei
       JOIN entries e ON e.id = ei.entry_id
      WHERE lower(ei.intention) = lower(?)
      ORDER BY e.volume_number, e.sort_order, e.name LIMIT ? OFFSET ?`,
  )
    .bind(intention, limit, offset)
    .all();
  return json(
    { intention, total: totalRow.n, limit, offset, entries: results.map(entrySummary) },
    200,
    CATALOG_CACHE,
  );
}

async function facets(env) {
  // Intentions come from the derived index; elements/planets are tallied
  // from correspondences_json in JS (the corpus is a few thousand rows).
  const intentionsRes = await env.DB.prepare(
    `SELECT intention AS value, COUNT(*) AS count FROM entry_intentions
      GROUP BY intention ORDER BY count DESC, value ASC`,
  ).all();

  const { results } = await env.DB.prepare(
    'SELECT correspondences_json FROM entries',
  ).all();
  const tally = { element: new Map(), planet: new Map() };
  for (const row of results) {
    const corr = parseJsonField(row.correspondences_json, {});
    for (const key of ['element', 'planet']) {
      const raw = corr[key];
      const values = Array.isArray(raw) ? raw : raw ? [raw] : [];
      for (const v of values) {
        if (typeof v !== 'string' || !v.trim()) continue;
        const name = v.trim();
        tally[key].set(name, (tally[key].get(name) || 0) + 1);
      }
    }
  }
  const toList = (map) =>
    [...map.entries()]
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));

  return json(
    {
      intentions: intentionsRes.results,
      elements: toList(tally.element),
      planets: toList(tally.planet),
    },
    200,
    CATALOG_CACHE,
  );
}

// ---------------------------------------------------------------------------
// Local graph (1-hop by default, optional depth 2, capped)
// ---------------------------------------------------------------------------

async function entryGraph(env, url, id) {
  const center = await env.DB.prepare(
    'SELECT id, name, summary, volume_number, status, section, corpus FROM entries WHERE id = ?',
  )
    .bind(id)
    .first();
  if (!center) return error(404, `Entry ${id} not found`);

  const depth = clampInt(url.searchParams.get('depth'), 1, 1, 2);
  // Mobile graph spec (research 2026-12-10): ego graph only, HARD CAP 50
  // nodes, overflow collapses into a ranked "+N more" list. HUB RULE: a
  // node with degree >= HUB_DEGREE (planets, elements, major deities land
  // here naturally once edges exist) is never auto-expanded; it renders as
  // a count chip that opens the filtered list instead.
  const MAX_NODES = 50;
  const HUB_DEGREE = 20;

  const degreeOf = async (ids) => {
    if (!ids.length) return new Map();
    const ph = ids.map(() => '?').join(',');
    const { results } = await env.DB.prepare(
      `SELECT entry_id, COUNT(*) AS degree FROM (
         SELECT source_entry_id AS entry_id FROM edges WHERE source_entry_id IN (${ph})
         UNION ALL
         SELECT target_entry_id AS entry_id FROM edges WHERE target_entry_id IN (${ph})
       ) GROUP BY entry_id`,
    ).bind(...ids, ...ids).all();
    return new Map(results.map((r) => [r.entry_id, r.degree]));
  };

  const nodes = new Map([[id, center]]);
  const edges = [];
  const seenEdge = new Set();
  const overflowIds = new Set();
  let frontier = [id];

  for (let d = 0; d < depth && frontier.length; d++) {
    const placeholders = frontier.map(() => '?').join(',');
    const { results } = await env.DB.prepare(
      `SELECT g.source_entry_id, g.target_entry_id, g.relationship_type, g.context,
              s.name AS source_name, s.summary AS source_summary, s.volume_number AS source_volume, s.status AS source_status,
              s.section AS source_section, s.corpus AS source_corpus,
              t.name AS target_name, t.summary AS target_summary, t.volume_number AS target_volume, t.status AS target_status,
              t.section AS target_section, t.corpus AS target_corpus
         FROM edges g
         JOIN entries s ON s.id = g.source_entry_id
         JOIN entries t ON t.id = g.target_entry_id
        WHERE g.source_entry_id IN (${placeholders})
           OR g.target_entry_id IN (${placeholders})`,
    )
      .bind(...frontier, ...frontier)
      .all();

    // HUB RULE: hub nodes in the frontier (other than the center) are
    // leaves: they stay in the graph as chips but are never expanded.
    const frontierDegrees = await degreeOf(frontier);
    const expandable = new Set(
      frontier.filter((fid) => fid === id || (frontierDegrees.get(fid) || 0) < HUB_DEGREE),
    );

    const nextFrontier = [];
    for (const r of results) {
      const key = `${r.source_entry_id}|${r.target_entry_id}|${r.relationship_type}`;
      if (!seenEdge.has(key)) {
        seenEdge.add(key);
        edges.push({
          source: r.source_entry_id,
          target: r.target_entry_id,
          relationship_type: r.relationship_type,
          context: r.context,
        });
      }
      for (const [nid, name, summary, vol, status, section, corpus] of [
        [r.source_entry_id, r.source_name, r.source_summary, r.source_volume, r.source_status, r.source_section, r.source_corpus],
        [r.target_entry_id, r.target_name, r.target_summary, r.target_volume, r.target_status, r.target_section, r.target_corpus],
      ]) {
        if (nodes.has(nid)) continue;
        const reachedFrom = r.source_entry_id === nid ? r.target_entry_id : r.source_entry_id;
        if (!expandable.has(reachedFrom) && reachedFrom !== id) {
          overflowIds.add(nid); // behind a hub: listed, not expanded into the graph
          continue;
        }
        if (nodes.size < MAX_NODES) {
          nodes.set(nid, {
            id: nid,
            name,
            summary,
            volume_number: vol,
            status,
            section: section ?? null,
            corpus: corpus || 'core',
          });
          nextFrontier.push(nid);
        } else {
          overflowIds.add(nid);
        }
      }
    }
    frontier = nextFrontier;
  }

  // Degrees + hub flags for the final node set, and a degree-ranked
  // overflow list (the "+N more" the client collapses into one row).
  const degrees = await degreeOf([...nodes.keys()]);
  const nodeList = [...nodes.values()].map((n) => ({
    ...n,
    degree: degrees.get(n.id) || 0,
    hub: (degrees.get(n.id) || 0) >= HUB_DEGREE,
  }));
  let overflow = [];
  if (overflowIds.size) {
    const oDegrees = await degreeOf([...overflowIds]);
    const { results } = await env.DB.prepare(
      `SELECT id, name, section, corpus FROM entries WHERE id IN (${[...overflowIds].map(() => '?').join(',')})`,
    ).bind(...overflowIds).all();
    overflow = results
      .map((r) => ({ id: r.id, name: r.name, section: r.section ?? null, corpus: r.corpus || 'core', degree: oDegrees.get(r.id) || 0 }))
      .sort((a, b) => b.degree - a.degree)
      .slice(0, 20);
  }

  // Drop edges whose endpoints were cut by the node cap.
  const keptEdges = edges.filter((e) => nodes.has(e.source) && nodes.has(e.target));
  return json(
    {
      center: nodeList.find((n) => n.id === id) || id,
      depth,
      truncated: overflowIds.size > 0,
      overflow_count: overflowIds.size,
      overflow,
      nodes: nodeList,
      edges: keptEdges,
    },
    200,
    CATALOG_CACHE,
  );
}

// ---------------------------------------------------------------------------
// Images (R2)
// ---------------------------------------------------------------------------

async function serveImage(env, key) {
  if (!env.IMAGES) return error(404, 'Image storage is not configured yet');
  let object;
  try {
    object = await env.IMAGES.get(key);
  } catch {
    return error(404, 'Image not found');
  }
  if (!object) return error(404, 'Image not found');

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('ETag', object.httpEtag);
  headers.set('Cache-Control', 'public, max-age=86400, immutable');
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', object.httpMetadata?.contentType || 'application/octet-stream');
  }
  return new Response(object.body, { headers });
}

// ---------------------------------------------------------------------------
// Today: moon phase + planetary day (pure math, no external calls)
// ---------------------------------------------------------------------------

const MOON_PHASES = [
  'New Moon',
  'Waxing Crescent',
  'First Quarter',
  'Waxing Gibbous',
  'Full Moon',
  'Waning Gibbous',
  'Last Quarter',
  'Waning Crescent',
];
const DAY_RULERS = ['Sun', 'Moon', 'Mars', 'Mercury', 'Jupiter', 'Venus', 'Saturn']; // Sun..Sat
const SYNODIC = 29.530588853;
const KNOWN_NEW_MOON = Date.UTC(2000, 0, 6, 18, 14); // 2000-01-06 18:14 UTC

function moonInfo(now) {
  const age = (((now.getTime() - KNOWN_NEW_MOON) / 86400000) % SYNODIC + SYNODIC) % SYNODIC;
  const phaseIndex = Math.floor((age / SYNODIC) * 8) % 8;
  const illumination = (1 - Math.cos((2 * Math.PI * age) / SYNODIC)) / 2;
  return {
    moon_phase: MOON_PHASES[phaseIndex],
    moon_age_days: Math.round(age * 10) / 10,
    illumination: Math.round(illumination * 1000) / 1000,
  };
}

const WEEKDAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ZODIAC_SIGNS = [
  'Aries', 'Taurus', 'Gemini', 'Cancer', 'Leo', 'Virgo',
  'Libra', 'Scorpio', 'Sagittarius', 'Capricorn', 'Aquarius', 'Pisces',
];
const CHALDEAN_ORDER = ['Saturn', 'Jupiter', 'Mars', 'Sun', 'Venus', 'Mercury', 'Moon'];

// Approximate ecliptic longitude of the Moon in degrees, from the truncated
// Meeus series (main perturbation terms only; good to ~0.3 degrees, which is
// plenty for sign determination). Used for moon_sign only.
function moonLongitude(instant) {
  const rad = Math.PI / 180;
  const d = instant.getTime() / 86400000 - 10957.5; // days since J2000.0
  const meanLong = 218.316 + 13.176396 * d;
  const meanAnomaly = 134.963 + 13.064993 * d;
  const meanDistance = 93.272 + 13.22935 * d;
  const meanElongation = 297.85 + 12.190749 * d;
  const sunAnomaly = 357.529 + 0.985601 * d;
  let lon =
    meanLong +
    6.289 * Math.sin(meanAnomaly * rad) +
    1.274 * Math.sin((2 * meanElongation - meanAnomaly) * rad) +
    0.658 * Math.sin(2 * meanElongation * rad) +
    0.214 * Math.sin(2 * meanAnomaly * rad) -
    0.186 * Math.sin(sunAnomaly * rad) -
    0.114 * Math.sin(2 * meanDistance * rad);
  lon = ((lon % 360) + 360) % 360;
  return lon;
}

// Sunrise/sunset instants (ms) for the UTC calendar date starting at
// utcMidnightMs, via the NOAA Solar Calculator approximation: fractional-year
// series for the equation of time and solar declination, hour angle at the
// 90.833 degree zenith. Returns null during polar day/night (no sunrise).
function sunEvents(utcMidnightMs, lat, lon) {
  const yearStart = Date.UTC(new Date(utcMidnightMs).getUTCFullYear(), 0, 0);
  const dayOfYear = Math.floor((utcMidnightMs - yearStart) / 86400000);
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1); // hour term is 0 at local noon
  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma)); // minutes
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma); // radians
  const latRad = (lat * Math.PI) / 180;
  const cosHourAngle =
    Math.cos((90.833 * Math.PI) / 180) / (Math.cos(latRad) * Math.cos(decl)) -
    Math.tan(latRad) * Math.tan(decl);
  if (!(cosHourAngle >= -1 && cosHourAngle <= 1)) return null;
  const hourAngleDeg = (Math.acos(cosHourAngle) * 180) / Math.PI;
  return {
    sunrise: utcMidnightMs + (720 - 4 * (lon + hourAngleDeg) - eqtime) * 60000,
    sunset: utcMidnightMs + (720 - 4 * (lon - hourAngleDeg) - eqtime) * 60000,
  };
}

// Sunrise/sunset instants for one local calendar date (y/m/d at tz offset).
// Evaluates the NOAA date whose UTC day contains the local noon, with a
// one-day correction if the found sunrise falls outside the local day.
function sunForLocalDate(y, m, d, tz, lat, lon) {
  const localMidnight = Date.UTC(y, m - 1, d) - tz * 60000;
  const noon = new Date(localMidnight + 12 * 3600000);
  const utcMidnight = Date.UTC(noon.getUTCFullYear(), noon.getUTCMonth(), noon.getUTCDate());
  let events = sunEvents(utcMidnight, lat, lon);
  if (!events) return null;
  if (events.sunrise < localMidnight) {
    const next = sunEvents(utcMidnight + 86400000, lat, lon);
    if (next && next.sunrise >= localMidnight && next.sunrise < localMidnight + 86400000) {
      events = { sunrise: next.sunrise, sunset: events.sunset };
    }
  } else if (events.sunrise >= localMidnight + 86400000) {
    const prev = sunEvents(utcMidnight - 86400000, lat, lon);
    if (prev && prev.sunrise >= localMidnight) {
      events = { sunrise: prev.sunrise, sunset: events.sunset };
    }
  }
  if (!(events.sunset > events.sunrise)) return null;
  return events;
}

// Format an instant as ISO 8601 in the client's local time (tz = minutes east of UTC).
function localIso(ms, tz) {
  const p = (n) => String(n).padStart(2, '0');
  const shifted = new Date(ms + tz * 60000);
  const abs = Math.abs(tz);
  const offset = `${tz < 0 ? '-' : '+'}${p(Math.floor(abs / 60))}:${p(abs % 60)}`;
  return (
    `${shifted.getUTCFullYear()}-${p(shifted.getUTCMonth() + 1)}-${p(shifted.getUTCDate())}` +
    `T${p(shifted.getUTCHours())}:${p(shifted.getUTCMinutes())}:${p(shifted.getUTCSeconds())}${offset}`
  );
}

// One 12-hour series (day or night) between two instants, rulers advancing
// through the Chaldean order from firstRulerIdx. Boundaries are rounded to
// whole minutes once, so each hour's end string equals the next hour's start.
function hourSeries(startMs, endMs, firstRulerIdx, tz, nowMs) {
  const step = (endMs - startMs) / 12;
  const hours = [];
  let current = null;
  for (let i = 0; i < 12; i++) {
    const start = Math.round((startMs + step * i) / 60000) * 60000;
    const end = Math.round((startMs + step * (i + 1)) / 60000) * 60000;
    if (nowMs !== null && nowMs >= start && nowMs < end) current = i + 1;
    hours.push({
      n: i + 1,
      ruler: CHALDEAN_ORDER[(firstRulerIdx + i) % 7],
      start: localIso(start, tz),
      end: localIso(end, tz),
    });
  }
  return { hours, current };
}

// Which planetary hour contains nowMs, for the local date y/m/d whose
// sun events are `day` (that date) and `tomorrow` (the next). The day
// series runs sunrise to sunset and the night series sunset to the
// next sunrise, so an instant before today's sunrise belongs to
// neither: it sits in the PREVIOUS date's night series, which ran
// from yesterday's sunset to today's sunrise. That table is built and
// consulted too, so the pre-sunrise hours report their real hour (the
// final one, n = 12, in the last stretch before sunrise) instead of
// null. Returns { period, n } or null when no series contains the
// instant (or hours are not being computed at all).
function planetaryCurrent(nowMs, y, m, d, tz, lat, lon, weekdayIdx, day, tomorrow) {
  if (nowMs === null || !day || !tomorrow) return null;
  const firstIdx = CHALDEAN_ORDER.indexOf(DAY_RULERS[weekdayIdx]);
  const dayHit = hourSeries(day.sunrise, day.sunset, firstIdx, tz, nowMs).current;
  if (dayHit !== null) return { period: 'day', n: dayHit };
  const nightHit = hourSeries(day.sunset, tomorrow.sunrise, firstIdx + 12, tz, nowMs).current;
  if (nightHit !== null) return { period: 'night', n: nightHit };
  if (nowMs < day.sunrise) {
    const prevDate = new Date(Date.UTC(y, m - 1, d) - 86400000);
    const prevWeekdayIdx = (weekdayIdx + 6) % 7;
    const prevDay = sunForLocalDate(
      prevDate.getUTCFullYear(),
      prevDate.getUTCMonth() + 1,
      prevDate.getUTCDate(),
      tz,
      lat,
      lon,
    );
    if (prevDay) {
      const prevFirstIdx = CHALDEAN_ORDER.indexOf(DAY_RULERS[prevWeekdayIdx]);
      const prevNightHit = hourSeries(prevDay.sunset, day.sunrise, prevFirstIdx + 12, tz, nowMs).current;
      if (prevNightHit !== null) return { period: 'night', n: prevNightHit };
    }
  }
  return null;
}

function today(url) {
  const now = new Date();
  const params = url ? url.searchParams : new URLSearchParams();
  // Lenient params: invalid values fall back to defaults rather than erroring,
  // so the Today sheet never blanks on a bad query string.
  let tz = Number.parseInt(params.get('tz') ?? '', 10);
  if (!Number.isFinite(tz)) tz = 0;
  tz = Math.max(-840, Math.min(840, tz));

  let dateStr = now.toISOString().slice(0, 10);
  const dateParam = params.get('date');
  if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
    const [py, pm, pd] = dateParam.split('-').map(Number);
    const probe = new Date(Date.UTC(py, pm - 1, pd));
    if (probe.getUTCFullYear() === py && probe.getUTCMonth() === pm - 1 && probe.getUTCDate() === pd) {
      dateStr = dateParam;
    }
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const isRequested = dateStr !== now.toISOString().slice(0, 10);
  // For a requested date, describe that local date: weekday/ruler come from
  // the calendar date itself and the moon is evaluated at its local noon.
  // With no date param, everything describes the current instant, as before.
  const instant = isRequested ? new Date(Date.UTC(y, m - 1, d, 12) - tz * 60000) : now;
  const weekdayIdx = isRequested
    ? new Date(Date.UTC(y, m - 1, d)).getUTCDay()
    : now.getUTCDay();

  const body = {
    date: dateStr,
    datetime: instant.toISOString(),
    weekday: WEEKDAY_NAMES[weekdayIdx],
    planetary_day_ruler: DAY_RULERS[weekdayIdx],
    ...moonInfo(instant),
    moon_sign: ZODIAC_SIGNS[Math.floor(moonLongitude(instant) / 30) % 12],
  };

  // Planetary hours need a location; without one they are omitted entirely
  // (never fabricated). tz still applies to the requested-date fields above.
  const lat = Number.parseFloat(params.get('lat') ?? '');
  const lon = Number.parseFloat(params.get('lon') ?? '');
  if (Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
    const todayLocal = new Date(now.getTime() + tz * 60000).toISOString().slice(0, 10);
    const nowMs = dateStr === todayLocal ? now.getTime() : null;
    const day = sunForLocalDate(y, m, d, tz, lat, lon);
    const nextDate = new Date(Date.UTC(y, m - 1, d) + 86400000);
    const tomorrow = day
      ? sunForLocalDate(
          nextDate.getUTCFullYear(),
          nextDate.getUTCMonth() + 1,
          nextDate.getUTCDate(),
          tz,
          lat,
          lon,
        )
      : null;
    if (day && tomorrow) {
      const firstIdx = CHALDEAN_ORDER.indexOf(DAY_RULERS[weekdayIdx]);
      const daySeries = hourSeries(day.sunrise, day.sunset, firstIdx, tz, nowMs);
      const nightSeries = hourSeries(day.sunset, tomorrow.sunrise, firstIdx + 12, tz, nowMs);
      body.sunrise = localIso(Math.round(day.sunrise / 60000) * 60000, tz);
      body.sunset = localIso(Math.round(day.sunset / 60000) * 60000, tz);
      body.planetary_hours = {
        day: daySeries.hours,
        night: nightSeries.hours,
        current: planetaryCurrent(nowMs, y, m, d, tz, lat, lon, weekdayIdx, day, tomorrow),
      };
    }
  }

  return json(body, 200, SEARCH_CACHE);
}

// ---------------------------------------------------------------------------
// Personal layer — every handler below runs behind requireUser().
// ---------------------------------------------------------------------------

async function listNotes(env, url, userId) {
  const entryId = url.searchParams.get('entry_id');
  const { limit, offset } = pagination(url);
  const where = entryId ? 'WHERE user_id = ? AND entry_id = ?' : 'WHERE user_id = ?';
  const binds = entryId ? [userId, entryId] : [userId];
  const { results } = await env.DB.prepare(
    `SELECT id, entry_id, body, created_at, updated_at FROM notes
      ${where} ORDER BY updated_at DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();
  return json({ notes: results }, 200, NO_STORE);
}

async function createNote(env, request, userId) {
  const body = await readBody(request);
  if (!body || !body.entry_id || typeof body.body !== 'string' || !body.body.trim()) {
    return error(400, 'POST /api/me/notes requires {entry_id, body} with a non-empty body');
  }
  if (!(await entryExists(env, body.entry_id))) {
    return error(404, `Entry ${body.entry_id} not found`);
  }
  const res = await env.DB.prepare(
    'INSERT INTO notes (user_id, entry_id, body) VALUES (?, ?, ?)',
  )
    .bind(userId, body.entry_id, body.body)
    .run();
  const note = await env.DB.prepare('SELECT * FROM notes WHERE id = ?')
    .bind(res.meta.last_row_id)
    .first();
  return json({ note }, 201, NO_STORE);
}

async function updateNote(env, request, userId, noteId) {
  const body = await readBody(request);
  if (!body || typeof body.body !== 'string' || !body.body.trim()) {
    return error(400, 'PUT /api/me/notes/:id requires {body} with a non-empty body');
  }
  const res = await env.DB.prepare(
    `UPDATE notes SET body = ?, updated_at = datetime('now')
      WHERE id = ? AND user_id = ?`,
  )
    .bind(body.body, noteId, userId)
    .run();
  if (!res.meta.changes) return error(404, 'Note not found');
  const note = await env.DB.prepare('SELECT * FROM notes WHERE id = ?')
    .bind(noteId)
    .first();
  return json({ note }, 200, NO_STORE);
}

async function deleteNote(env, userId, noteId) {
  const res = await env.DB.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?')
    .bind(noteId, userId)
    .run();
  if (!res.meta.changes) return error(404, 'Note not found');
  return json({ deleted: true }, 200, NO_STORE);
}

async function listFavorites(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT e.* FROM favorites f
       JOIN entries e ON e.id = f.entry_id
      WHERE f.user_id = ?
      ORDER BY f.created_at DESC`,
  )
    .bind(userId)
    .all();
  return json({ favorites: results.map(entrySummary) }, 200, NO_STORE);
}

async function favoriteEntryId(request, url) {
  const fromQuery = url.searchParams.get('entry_id');
  if (fromQuery) return fromQuery;
  const body = await readBody(request);
  return body && body.entry_id ? body.entry_id : null;
}

async function addFavorite(env, request, url, userId) {
  const entryId = await favoriteEntryId(request, url);
  if (!entryId) return error(400, 'Requires {entry_id}');
  if (!(await entryExists(env, entryId))) return error(404, `Entry ${entryId} not found`);
  await env.DB.prepare(
    'INSERT OR IGNORE INTO favorites (user_id, entry_id) VALUES (?, ?)',
  )
    .bind(userId, entryId)
    .run();
  return json({ favorite: true, entry_id: entryId }, 201, NO_STORE);
}

async function removeFavorite(env, request, url, userId) {
  const entryId = await favoriteEntryId(request, url);
  if (!entryId) return error(400, 'Requires {entry_id} (body or ?entry_id=)');
  await env.DB.prepare('DELETE FROM favorites WHERE user_id = ? AND entry_id = ?')
    .bind(userId, entryId)
    .run();
  return json({ favorite: false, entry_id: entryId }, 200, NO_STORE);
}

// --- Collections -----------------------------------------------------------

async function collectionWithItems(env, userId, collectionId) {
  const collection = await env.DB.prepare(
    'SELECT * FROM collections WHERE id = ? AND user_id = ?',
  )
    .bind(collectionId, userId)
    .first();
  if (!collection) return null;
  const { results } = await env.DB.prepare(
    `SELECT ci.position, ci.note, e.*
       FROM collection_items ci
       JOIN entries e ON e.id = ci.entry_id
      WHERE ci.collection_id = ?
      ORDER BY ci.position, e.name`,
  )
    .bind(collectionId)
    .all();
  return {
    ...collection,
    items: results.map((r) => ({
      position: r.position,
      note: r.note,
      entry: entrySummary(r),
    })),
  };
}

async function listCollections(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT c.*, COUNT(ci.entry_id) AS item_count
       FROM collections c
       LEFT JOIN collection_items ci ON ci.collection_id = c.id
      WHERE c.user_id = ?
      GROUP BY c.id
      ORDER BY c.created_at DESC`,
  )
    .bind(userId)
    .all();
  return json({ collections: results }, 200, NO_STORE);
}

async function createCollection(env, request, userId) {
  const body = await readBody(request);
  if (!body || !body.name || !String(body.name).trim()) {
    return error(400, 'POST /api/me/collections requires {name}');
  }
  const res = await env.DB.prepare(
    'INSERT INTO collections (user_id, name, description) VALUES (?, ?, ?)',
  )
    .bind(userId, String(body.name).trim(), body.description || null)
    .run();
  const collection = await collectionWithItems(env, userId, res.meta.last_row_id);
  return json({ collection }, 201, NO_STORE);
}

async function getCollection(env, userId, collectionId) {
  const collection = await collectionWithItems(env, userId, collectionId);
  if (!collection) return error(404, 'Collection not found');
  return json({ collection }, 200, NO_STORE);
}

async function updateCollection(env, request, userId, collectionId) {
  const body = await readBody(request);
  if (!body) return error(400, 'Requires a JSON body');
  const existing = await env.DB.prepare(
    'SELECT * FROM collections WHERE id = ? AND user_id = ?',
  )
    .bind(collectionId, userId)
    .first();
  if (!existing) return error(404, 'Collection not found');
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  if (!name) return error(400, 'Collection name cannot be empty');
  const description = body.description !== undefined ? body.description : existing.description;
  await env.DB.prepare('UPDATE collections SET name = ?, description = ? WHERE id = ?')
    .bind(name, description, collectionId)
    .run();
  const collection = await collectionWithItems(env, userId, collectionId);
  return json({ collection }, 200, NO_STORE);
}

async function deleteCollection(env, userId, collectionId) {
  const res = await env.DB.prepare(
    'DELETE FROM collections WHERE id = ? AND user_id = ?',
  )
    .bind(collectionId, userId)
    .run();
  if (!res.meta.changes) return error(404, 'Collection not found');
  return json({ deleted: true }, 200, NO_STORE);
}

async function addCollectionItem(env, request, userId, collectionId) {
  const collection = await env.DB.prepare(
    'SELECT id FROM collections WHERE id = ? AND user_id = ?',
  )
    .bind(collectionId, userId)
    .first();
  if (!collection) return error(404, 'Collection not found');
  const body = await readBody(request);
  if (!body || !body.entry_id) return error(400, 'Requires {entry_id}');
  if (!(await entryExists(env, body.entry_id))) {
    return error(404, `Entry ${body.entry_id} not found`);
  }
  let position = body.position;
  if (position == null) {
    const row = await env.DB.prepare(
      'SELECT COALESCE(MAX(position), -1) + 1 AS next FROM collection_items WHERE collection_id = ?',
    )
      .bind(collectionId)
      .first();
    position = row.next;
  }
  await env.DB.prepare(
    `INSERT INTO collection_items (collection_id, entry_id, position, note)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(collection_id, entry_id) DO UPDATE SET note = excluded.note, position = excluded.position`,
  )
    .bind(collectionId, body.entry_id, position, body.note || null)
    .run();
  const updated = await collectionWithItems(env, userId, collectionId);
  return json({ collection: updated }, 201, NO_STORE);
}

async function removeCollectionItem(env, userId, collectionId, entryId) {
  const collection = await env.DB.prepare(
    'SELECT id FROM collections WHERE id = ? AND user_id = ?',
  )
    .bind(collectionId, userId)
    .first();
  if (!collection) return error(404, 'Collection not found');
  const res = await env.DB.prepare(
    'DELETE FROM collection_items WHERE collection_id = ? AND entry_id = ?',
  )
    .bind(collectionId, entryId)
    .run();
  if (!res.meta.changes) return error(404, 'Item not in collection');
  const updated = await collectionWithItems(env, userId, collectionId);
  return json({ collection: updated }, 200, NO_STORE);
}

async function reorderCollectionItems(env, request, userId, collectionId) {
  const collection = await env.DB.prepare(
    'SELECT id FROM collections WHERE id = ? AND user_id = ?',
  )
    .bind(collectionId, userId)
    .first();
  if (!collection) return error(404, 'Collection not found');
  const body = await readBody(request);
  if (!body || !Array.isArray(body.entry_ids)) {
    return error(400, 'Requires {entry_ids: [...]} in the desired order');
  }
  const statements = body.entry_ids.map((entryId, i) =>
    env.DB.prepare(
      'UPDATE collection_items SET position = ? WHERE collection_id = ? AND entry_id = ?',
    ).bind(i, collectionId, entryId),
  );
  if (statements.length) await env.DB.batch(statements);
  const updated = await collectionWithItems(env, userId, collectionId);
  return json({ collection: updated }, 200, NO_STORE);
}

// --- Journal ---------------------------------------------------------------

async function journalWithLinks(env, userId, journalId) {
  const row = await env.DB.prepare(
    'SELECT * FROM journal_entries WHERE id = ? AND user_id = ?',
  )
    .bind(journalId, userId)
    .first();
  if (!row) return null;
  const { results } = await env.DB.prepare(
    `SELECT e.id, e.name, e.volume_number FROM journal_entry_links l
       JOIN entries e ON e.id = l.entry_id
      WHERE l.journal_id = ? ORDER BY e.name`,
  )
    .bind(journalId)
    .all();
  return { ...row, entry_links: results };
}

async function setJournalLinks(env, journalId, entryIds) {
  const valid = [];
  for (const entryId of entryIds) {
    if (await entryExists(env, entryId)) valid.push(entryId);
  }
  const statements = [
    env.DB.prepare('DELETE FROM journal_entry_links WHERE journal_id = ?').bind(journalId),
    ...valid.map((entryId) =>
      env.DB.prepare(
        'INSERT OR IGNORE INTO journal_entry_links (journal_id, entry_id) VALUES (?, ?)',
      ).bind(journalId, entryId),
    ),
  ];
  await env.DB.batch(statements);
}

async function listJournal(env, url, userId) {
  const { limit, offset } = pagination(url);
  const kind = url.searchParams.get('kind');
  const entryId = url.searchParams.get('entry_id');
  const where = ['j.user_id = ?'];
  const binds = [userId];
  if (kind) {
    where.push('j.kind = ?');
    binds.push(kind);
  }
  if (entryId) {
    where.push(
      'EXISTS (SELECT 1 FROM journal_entry_links l WHERE l.journal_id = j.id AND l.entry_id = ?)',
    );
    binds.push(entryId);
  }
  const { results } = await env.DB.prepare(
    `SELECT j.* FROM journal_entries j
      WHERE ${where.join(' AND ')}
      ORDER BY j.entry_date DESC, j.id DESC LIMIT ? OFFSET ?`,
  )
    .bind(...binds, limit, offset)
    .all();
  const entries = [];
  for (const row of results) {
    entries.push(await journalWithLinks(env, userId, row.id));
  }
  return json({ journal_entries: entries }, 200, NO_STORE);
}

const JOURNAL_FIELDS = [
  'kind',
  'title',
  'entry_date',
  'moon_phase',
  'moon_sign',
  'materials',
  'narrative',
  'results',
  'results_due',
];

async function createJournal(env, request, userId) {
  const body = await readBody(request);
  if (!body) return error(400, 'Requires a JSON body');
  const now = new Date();
  const entryDate = body.entry_date || now.toISOString().slice(0, 10);
  // Default the moon phase from the entry date when not supplied.
  let moonPhase = body.moon_phase;
  if (!moonPhase) {
    const d = new Date(`${entryDate}T12:00:00Z`);
    if (!Number.isNaN(d.getTime())) moonPhase = moonInfo(d).moon_phase;
  }
  const res = await env.DB.prepare(
    `INSERT INTO journal_entries
       (user_id, kind, title, entry_date, moon_phase, moon_sign, materials, narrative, results, results_due)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      userId,
      body.kind || 'practice',
      body.title || null,
      entryDate,
      moonPhase || null,
      body.moon_sign || null,
      /* Materials are stored as one comma-joined text value (the
         editor's free-text field and the Patterns split both use
         that shape). An array payload used to reach the SQL bind
         raw and 500 (QA 2026-12-11); coerce it to the stored shape. */
      Array.isArray(body.materials) ? body.materials.join(', ') : body.materials || null,
      body.narrative || null,
      body.results || null,
      body.results_due || null,
    )
    .run();
  const journalId = res.meta.last_row_id;
  if (Array.isArray(body.entry_ids) && body.entry_ids.length) {
    await setJournalLinks(env, journalId, body.entry_ids);
  }
  const entry = await journalWithLinks(env, userId, journalId);
  return json({ journal_entry: entry }, 201, NO_STORE);
}

async function updateJournal(env, request, userId, journalId) {
  const body = await readBody(request);
  if (!body) return error(400, 'Requires a JSON body');
  const existing = await env.DB.prepare(
    'SELECT * FROM journal_entries WHERE id = ? AND user_id = ?',
  )
    .bind(journalId, userId)
    .first();
  if (!existing) return error(404, 'Journal entry not found');

  const sets = [];
  const binds = [];
  for (const field of JOURNAL_FIELDS) {
    if (body[field] !== undefined) {
      sets.push(`${field} = ?`);
      binds.push(field === 'materials' && Array.isArray(body[field]) ? body[field].join(', ') : body[field]);
    }
  }
  if (sets.length) {
    sets.push("updated_at = datetime('now')");
    await env.DB.prepare(
      `UPDATE journal_entries SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`,
    )
      .bind(...binds, journalId, userId)
      .run();
  }
  if (Array.isArray(body.entry_ids)) {
    await setJournalLinks(env, journalId, body.entry_ids);
  }
  const entry = await journalWithLinks(env, userId, journalId);
  return json({ journal_entry: entry }, 200, NO_STORE);
}

async function deleteJournal(env, userId, journalId) {
  const res = await env.DB.prepare(
    'DELETE FROM journal_entries WHERE id = ? AND user_id = ?',
  )
    .bind(journalId, userId)
    .run();
  if (!res.meta.changes) return error(404, 'Journal entry not found');
  return json({ deleted: true }, 200, NO_STORE);
}

// --- Reading state, continue, export ---------------------------------------

async function markRead(env, request, userId) {
  const body = await readBody(request);
  if (!body || !body.entry_id) return error(400, 'Requires {entry_id}');
  if (!(await entryExists(env, body.entry_id))) {
    return error(404, `Entry ${body.entry_id} not found`);
  }
  // Phase 0 addition: optional scroll_fraction (0..1) so Continue reading
  // can resume position. Only overwritten when the client sends it.
  let fraction = null;
  if (body.scroll_fraction !== undefined && body.scroll_fraction !== null) {
    fraction = Number(body.scroll_fraction);
    if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
      return error(400, 'scroll_fraction must be a number between 0 and 1');
    }
  }
  await env.DB.prepare(
    `INSERT INTO reading_state (user_id, entry_id, read_at, scroll_fraction)
     VALUES (?, ?, datetime('now'), ?)
     ON CONFLICT(user_id, entry_id) DO UPDATE SET
       read_at = datetime('now'),
       scroll_fraction = COALESCE(excluded.scroll_fraction, reading_state.scroll_fraction)`,
  )
    .bind(userId, body.entry_id, fraction)
    .run();
  return json({ read: true, entry_id: body.entry_id, scroll_fraction: fraction }, 200, NO_STORE);
}

// T-15 (manual path always): reading state can be removed as well as
// marked, so an entry the reader finished with (or opened by accident)
// can leave the Continue list. 404 when the caller has no such row,
// which also covers cross-user guesses.
async function unmarkRead(env, userId, entryId) {
  const res = await env.DB.prepare(
    'DELETE FROM reading_state WHERE user_id = ? AND entry_id = ?',
  )
    .bind(userId, entryId)
    .run();
  if (!res.meta.changes) return error(404, 'Reading state not found');
  return json({ read: false, entry_id: entryId }, 200, NO_STORE);
}

async function continueReading(env, userId) {
  const [recentRes, progressRes] = await Promise.all([
    env.DB.prepare(
      `SELECT e.*, r.read_at, r.scroll_fraction FROM reading_state r
         JOIN entries e ON e.id = r.entry_id
        WHERE r.user_id = ?
        ORDER BY r.read_at DESC LIMIT 10`,
    )
      .bind(userId)
      .all(),
    env.DB.prepare(
      `SELECT v.number, v.title,
              COUNT(DISTINCT e.id) AS total_entries,
              COUNT(DISTINCT r.entry_id) AS read_entries
         FROM volumes v
         LEFT JOIN entries e ON e.volume_number = v.number
         LEFT JOIN reading_state r ON r.entry_id = e.id AND r.user_id = ?
        GROUP BY v.number
        ORDER BY v.sort_order, v.number`,
    )
      .bind(userId)
      .all(),
  ]);
  return json(
    {
      recently_read: recentRes.results.map((r) => ({
        ...entrySummary(r),
        read_at: r.read_at,
        scroll_fraction: r.scroll_fraction ?? null,
      })),
      volume_progress: progressRes.results,
    },
    200,
    NO_STORE,
  );
}

async function exportPersonal(env, userId) {
  const [notesRes, favRes, collectionsRes, journalRes, readRes, lensesRes] = await Promise.all([
    env.DB.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY created_at').bind(userId).all(),
    env.DB.prepare('SELECT entry_id, created_at FROM favorites WHERE user_id = ?').bind(userId).all(),
    env.DB.prepare('SELECT * FROM collections WHERE user_id = ? ORDER BY created_at').bind(userId).all(),
    env.DB.prepare('SELECT * FROM journal_entries WHERE user_id = ? ORDER BY entry_date').bind(userId).all(),
    env.DB.prepare('SELECT entry_id, read_at, scroll_fraction FROM reading_state WHERE user_id = ?').bind(userId).all(),
    env.DB.prepare('SELECT * FROM lenses WHERE user_id = ? ORDER BY created_at').bind(userId).all(),
  ]);

  const collections = [];
  for (const c of collectionsRes.results) {
    const full = await collectionWithItems(env, userId, c.id);
    collections.push(full);
  }
  const journal = [];
  for (const j of journalRes.results) {
    journal.push(await journalWithLinks(env, userId, j.id));
  }

  const payload = {
    exported_at: new Date().toISOString(),
    user: userId,
    notes: notesRes.results,
    favorites: favRes.results,
    collections,
    journal_entries: journal,
    reading_state: readRes.results,
    lenses: lensesRes.results.map(lensRow),
  };
  return json(payload, 200, {
    ...NO_STORE,
    'Content-Disposition': 'attachment; filename="book-of-shadows-personal-export.json"',
  });
}

// --- Lenses (Phase 0 storage; UI in Phase 5) --------------------------------
// A Lens is a saved Search filter set. Filters use exactly the Search URL
// param keys (volume, intention, element, planet, moon, day, tradition,
// safety, has_image, favorites_only, sort). Applying a Lens is client-side;
// POST /:id/use is the touch endpoint that keeps the list ordered by most
// recently used (decision logged in DECISIONS.md).

function lensRow(r) {
  let filters = {};
  try { filters = JSON.parse(r.filters || '{}'); } catch { filters = {}; }
  return {
    id: r.id,
    name: r.name,
    query: r.query,
    filters,
    created_at: r.created_at,
    updated_at: r.updated_at,
    last_used_at: r.last_used_at,
  };
}

function cleanLensFilters(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === null || v === undefined || v === '') continue;
    out[String(k)] = typeof v === 'boolean' ? v : String(v);
  }
  return out;
}

async function listLenses(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT * FROM lenses WHERE user_id = ?
      ORDER BY COALESCE(last_used_at, created_at) DESC, id DESC`,
  )
    .bind(userId)
    .all();
  return json({ lenses: results.map(lensRow) }, 200, NO_STORE);
}

async function createLens(env, request, userId) {
  const body = await readBody(request);
  if (!body || !body.name || !String(body.name).trim()) {
    return error(400, 'POST /api/me/lenses requires {name}');
  }
  const filters = cleanLensFilters(body.filters);
  if (filters === null) return error(400, 'filters must be a JSON object');
  const res = await env.DB.prepare(
    'INSERT INTO lenses (user_id, name, query, filters) VALUES (?, ?, ?, ?)',
  )
    .bind(userId, String(body.name).trim(), body.query ? String(body.query) : null, JSON.stringify(filters))
    .run();
  const row = await env.DB.prepare('SELECT * FROM lenses WHERE id = ? AND user_id = ?')
    .bind(res.meta.last_row_id, userId)
    .first();
  return json({ lens: lensRow(row) }, 201, NO_STORE);
}

async function getLens(env, userId, lensId) {
  const row = await env.DB.prepare('SELECT * FROM lenses WHERE id = ? AND user_id = ?')
    .bind(lensId, userId)
    .first();
  if (!row) return error(404, 'Lens not found');
  return json({ lens: lensRow(row) }, 200, NO_STORE);
}

async function updateLens(env, request, userId, lensId) {
  const body = await readBody(request);
  if (!body) return error(400, 'Requires a JSON body');
  const existing = await env.DB.prepare('SELECT * FROM lenses WHERE id = ? AND user_id = ?')
    .bind(lensId, userId)
    .first();
  if (!existing) return error(404, 'Lens not found');
  const name = body.name !== undefined ? String(body.name).trim() : existing.name;
  if (!name) return error(400, 'Lens name cannot be empty');
  const query = body.query !== undefined ? (body.query ? String(body.query) : null) : existing.query;
  let filtersJson = existing.filters;
  if (body.filters !== undefined) {
    const filters = cleanLensFilters(body.filters);
    if (filters === null) return error(400, 'filters must be a JSON object');
    filtersJson = JSON.stringify(filters);
  }
  await env.DB.prepare(
    `UPDATE lenses SET name = ?, query = ?, filters = ?, updated_at = datetime('now')
      WHERE id = ? AND user_id = ?`,
  )
    .bind(name, query, filtersJson, lensId, userId)
    .run();
  return getLens(env, userId, lensId);
}

async function deleteLens(env, userId, lensId) {
  const res = await env.DB.prepare('DELETE FROM lenses WHERE id = ? AND user_id = ?')
    .bind(lensId, userId)
    .run();
  if (!res.meta.changes) return error(404, 'Lens not found');
  return json({ deleted: true }, 200, NO_STORE);
}

async function useLens(env, userId, lensId) {
  const res = await env.DB.prepare(
    `UPDATE lenses SET last_used_at = datetime('now') WHERE id = ? AND user_id = ?`,
  )
    .bind(lensId, userId)
    .run();
  if (!res.meta.changes) return error(404, 'Lens not found');
  return getLens(env, userId, lensId);
}

// --- Reading progress (Phase 0 addition) ------------------------------------
// Per-volume aggregates. percent_read uses BUILT entries as the denominator:
// catalog-only entries cannot be read yet, so reads are counted against
// built entries only.

async function readingProgress(env, userId) {
  const { results } = await env.DB.prepare(
    `SELECT v.number AS volume_number, v.title,
            COUNT(DISTINCT e.id) AS total_entries,
            COUNT(DISTINCT CASE WHEN e.status = 'built' THEN e.id END) AS built_entries,
            COUNT(DISTINCT CASE WHEN e.status = 'built' THEN r.entry_id END) AS read_entries
       FROM volumes v
       LEFT JOIN entries e ON e.volume_number = v.number
       LEFT JOIN reading_state r ON r.entry_id = e.id AND r.user_id = ?
      GROUP BY v.number
      ORDER BY v.sort_order, v.number`,
  )
    .bind(userId)
    .all();
  const volumes = results.map((r) => ({
    volume_number: r.volume_number,
    title: r.title,
    total_entries: r.total_entries,
    built_entries: r.built_entries,
    read_entries: r.read_entries,
    percent_read: r.built_entries ? Math.round((r.read_entries / r.built_entries) * 1000) / 10 : 0,
  }));
  const totalBuilt = volumes.reduce((a, v) => a + v.built_entries, 0);
  const totalRead = volumes.reduce((a, v) => a + v.read_entries, 0);
  return json(
    {
      volumes,
      global: {
        total_read: totalRead,
        total_built: totalBuilt,
        percent_read: totalBuilt ? Math.round((totalRead / totalBuilt) * 1000) / 10 : 0,
      },
    },
    200,
    NO_STORE,
  );
}

// ---------------------------------------------------------------------------
// Personal-layer router
// ---------------------------------------------------------------------------

async function handleMe(env, request, url, segments) {
  const auth = await requireUser(request, env);
  if (auth.response) return auth.response;
  const userId = auth.userId;
  const method = request.method;
  const resource = segments[2];

  // /api/me/notes[/:id]
  if (resource === 'notes') {
    if (segments.length === 3) {
      if (method === 'GET') return listNotes(env, url, userId);
      if (method === 'POST') return createNote(env, request, userId);
    }
    if (segments.length === 4) {
      const noteId = Number.parseInt(segments[3], 10);
      if (method === 'PUT') return updateNote(env, request, userId, noteId);
      if (method === 'DELETE') return deleteNote(env, userId, noteId);
    }
    return error(405, 'Method not allowed');
  }

  // /api/me/favorites[/:entryId]
  if (resource === 'favorites' && segments.length === 3) {
    if (method === 'GET') return listFavorites(env, userId);
    if (method === 'POST') return addFavorite(env, request, url, userId);
    if (method === 'DELETE') return removeFavorite(env, request, url, userId);
    return error(405, 'Method not allowed');
  }
  if (resource === 'favorites' && segments.length === 4 && method === 'DELETE') {
    const entryId = decodeURIComponent(segments[3]);
    await env.DB.prepare('DELETE FROM favorites WHERE user_id = ? AND entry_id = ?')
      .bind(userId, entryId)
      .run();
    return json({ favorite: false, entry_id: entryId }, 200, NO_STORE);
  }

  // /api/me/collections[/:id[/items[/:entryId|reorder]]]
  if (resource === 'collections') {
    if (segments.length === 3) {
      if (method === 'GET') return listCollections(env, userId);
      if (method === 'POST') return createCollection(env, request, userId);
      return error(405, 'Method not allowed');
    }
    const collectionId = Number.parseInt(segments[3], 10);
    if (segments.length === 4) {
      if (method === 'GET') return getCollection(env, userId, collectionId);
      if (method === 'PUT') return updateCollection(env, request, userId, collectionId);
      if (method === 'DELETE') return deleteCollection(env, userId, collectionId);
      return error(405, 'Method not allowed');
    }
    if (segments.length === 5 && segments[4] === 'items') {
      if (method === 'POST') return addCollectionItem(env, request, userId, collectionId);
      return error(405, 'Method not allowed');
    }
    if (segments.length === 5 && segments[4] === 'export' && method === 'GET') {
      const collection = await collectionWithItems(env, userId, collectionId);
      if (!collection) return error(404, 'Collection not found');
      return new Response(JSON.stringify({ collection }, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Disposition': `attachment; filename="collection-${collectionId}.json"`,
          'Cache-Control': 'private, no-store',
        },
      });
    }
    if (segments.length === 6 && segments[4] === 'items') {
      if (segments[5] === 'reorder' && (method === 'PUT' || method === 'POST')) {
        return reorderCollectionItems(env, request, userId, collectionId);
      }
      if (method === 'DELETE') {
        return removeCollectionItem(env, userId, collectionId, decodeURIComponent(segments[5]));
      }
      return error(405, 'Method not allowed');
    }
    return error(404, 'Not found');
  }

  // /api/me/journal[/:id]
  if (resource === 'journal') {
    if (segments.length === 3) {
      if (method === 'GET') return listJournal(env, url, userId);
      if (method === 'POST') return createJournal(env, request, userId);
      return error(405, 'Method not allowed');
    }
    if (segments.length === 4) {
      const journalId = Number.parseInt(segments[3], 10);
      if (method === 'PUT') return updateJournal(env, request, userId, journalId);
      if (method === 'DELETE') return deleteJournal(env, userId, journalId);
      return error(405, 'Method not allowed');
    }
    return error(404, 'Not found');
  }

  // /api/me/lenses[/:id[/use]]
  if (resource === 'lenses') {
    if (segments.length === 3) {
      if (method === 'GET') return listLenses(env, userId);
      if (method === 'POST') return createLens(env, request, userId);
      return error(405, 'Method not allowed');
    }
    const lensId = Number.parseInt(segments[3], 10);
    if (segments.length === 4) {
      if (method === 'GET') return getLens(env, userId, lensId);
      if (method === 'PUT') return updateLens(env, request, userId, lensId);
      if (method === 'DELETE') return deleteLens(env, userId, lensId);
      return error(405, 'Method not allowed');
    }
    if (segments.length === 5 && segments[4] === 'use' && method === 'POST') {
      return useLens(env, userId, lensId);
    }
    return error(404, 'Not found');
  }

  if (resource === 'export' && segments.length === 3 && method === 'GET') {
    return exportPersonal(env, userId);
  }
  if (resource === 'read' && segments.length === 3 && method === 'POST') {
    return markRead(env, request, userId);
  }
  if (resource === 'read' && segments.length === 4 && method === 'DELETE') {
    return unmarkRead(env, userId, decodeURIComponent(segments[3]));
  }
  if (resource === 'continue' && segments.length === 3 && method === 'GET') {
    return continueReading(env, userId);
  }
  if (resource === 'progress' && segments.length === 3 && method === 'GET') {
    return readingProgress(env, userId);
  }

  return error(404, 'Not found');
}

// ---------------------------------------------------------------------------
// Main router
// ---------------------------------------------------------------------------

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      // CORS preflight, same-origin only.
      if (request.method === 'OPTIONS' && path.startsWith('/api/')) {
        const cors = corsHeaders(request, url);
        if (cors['Access-Control-Allow-Origin']) {
          return new Response(null, {
            status: 204,
            headers: {
              ...cors,
              'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
              'Access-Control-Allow-Headers':
                'Content-Type, X-Local-User, Cf-Access-Authenticated-User-Email',
              'Access-Control-Max-Age': '86400',
            },
          });
        }
        return new Response(null, { status: 204 });
      }

      let response;

      if (path === '/api/img' || path.startsWith('/api/img/')) {
        const key = decodeURIComponent(path.slice('/api/img/'.length));
        if (!key) return error(404, 'Image not found');
        response = await serveImage(env, key);
      } else if (path.startsWith('/api/')) {
        const segments = path.split('/').filter(Boolean).map(decodeURIComponent);
        // segments: ['api', ...]
        if (segments[1] === 'me') {
          response = await handleMe(env, request, url, segments);
        } else if (segments[1] === 'volumes' && segments.length === 2 && request.method === 'GET') {
          response = await listVolumes(env);
        } else if (
          segments[1] === 'volumes' &&
          segments.length === 4 &&
          segments[3] === 'entries' &&
          request.method === 'GET'
        ) {
          response = await listVolumeEntries(env, url, Number.parseInt(segments[2], 10));
        } else if (segments[1] === 'entries' && segments.length === 3 && request.method === 'GET') {
          response = await getEntry(env, request, segments[2]);
        } else if (
          segments[1] === 'entries' &&
          segments.length === 4 &&
          segments[3] === 'graph' &&
          request.method === 'GET'
        ) {
          response = await entryGraph(env, url, segments[2]);
        } else if (segments[1] === 'search' && segments.length === 2 && request.method === 'GET') {
          response = await search(env, url);
        } else if (segments[1] === 'autocomplete' && segments.length === 2 && request.method === 'GET') {
          response = await autocomplete(env, url);
        } else if (segments[1] === 'intentions' && segments.length === 2 && request.method === 'GET') {
          response = await listIntentions(env);
        } else if (segments[1] === 'intentions' && segments.length === 4 && segments[3] === 'entries' && request.method === 'GET') {
          response = await intentionEntries(env, url, segments[2]);
        } else if (segments[1] === 'facets' && segments.length === 2 && request.method === 'GET') {
          response = await facets(env);
        } else if (segments[1] === 'today' && segments.length === 2 && request.method === 'GET') {
          response = today(url);
        } else if (segments[1] === 'health' && segments.length === 2) {
          response = json({ ok: true, service: 'book-of-shadows' }, 200, NO_STORE);
        } else {
          response = error(404, 'Not found');
        }
      } else {
        // Static front end.
        if (!env.ASSETS) return error(404, 'Not found');
        response = await env.ASSETS.fetch(request);
        // SPA fallback: unknown non-file paths get the app shell.
        if (
          response.status === 404 &&
          request.method === 'GET' &&
          (request.headers.get('Accept') || '').includes('text/html')
        ) {
          const indexUrl = new URL('/index.html', url.origin);
          response = await env.ASSETS.fetch(new Request(indexUrl, request));
        }
        return response;
      }

      // Attach same-origin CORS headers to API responses.
      const cors = corsHeaders(request, url);
      if (cors['Access-Control-Allow-Origin']) {
        const headers = new Headers(response.headers);
        for (const [k, v] of Object.entries(cors)) headers.set(k, v);
        response = new Response(response.body, {
          status: response.status,
          statusText: response.statusText,
          headers,
        });
      }
      return response;
    } catch (err) {
      console.error('book-of-shadows worker error:', err);
      return error(500, err && err.message ? err.message : 'Internal error');
    }
  },
};

/* Test seam only (tools/e2e_local.mjs): the /api/today endpoint reads
   the real clock, so the pre-sunrise current-hour logic is exercised
   through these internals with fixed instants. Not part of the API;
   no route reaches them. */
export const __internals = { planetaryCurrent, hourSeries, sunForLocalDate };
