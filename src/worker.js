/**
 * DutchDate Cloudflare Worker + D1 API
 */

const DEFAULT_MEMBERS = { A: '自分', B: 'パートナー' };

/**
 * Compute settlement balance impact for a single entry.
 * Positive netA means B owes A; negative netA means A owes B.
 * @param {{ payer: 'A'|'B', target: 'both'|'A'|'B', amount: number }} entry
 * @returns {{ amount: number, netA: number, owedToPayer: number }}
 */
export function computeEntryDelta(entry) {
  const amount = Math.max(0, Math.round(Number(entry && entry.amount) || 0));
  const payer = entry && entry.payer === 'B' ? 'B' : 'A';
  const target = entry && (entry.target === 'A' || entry.target === 'B') ? entry.target : 'both';

  let netA = 0;
  if (target === 'both') {
    const half = Math.round(amount / 2);
    netA = payer === 'A' ? half : (half === 0 ? 0 : -half);
  } else if (target === 'B') {
    netA = payer === 'A' ? amount : 0;
  } else if (target === 'A') {
    netA = payer === 'B' ? (amount === 0 ? 0 : -amount) : 0;
  }

  return {
    amount,
    netA: netA === 0 ? 0 : netA,
    owedToPayer: Math.abs(netA)
  };
}

/**
 * Compute aggregate settlement summary from an array of entries.
 * @param {Array<{ payer: 'A'|'B', target: 'both'|'A'|'B', amount: number }>} entries
 * @returns {{ totalNetA: number, totalSpent: number, paidByA: number, paidByB: number, count: number }}
 */
export function computeSettlementSummary(entries) {
  let totalNetA = 0;
  let totalSpent = 0;
  let paidByA = 0;
  let paidByB = 0;

  for (const entry of entries) {
    const { amount, netA } = computeEntryDelta(entry);
    totalNetA += netA;
    totalSpent += amount;
    if (entry.payer === 'A') {
      paidByA += amount;
    } else {
      paidByB += amount;
    }
  }

  return {
    totalNetA: totalNetA === 0 ? 0 : totalNetA,
    totalSpent,
    paidByA,
    paidByB,
    count: entries.length
  };
}

/**
 * Generate a cryptographically random 24-character base64url room ID (18 bytes).
 * @returns {string}
 */
function generateRoomId() {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Build a JSON response with no-store caching for API routes.
 * @param {unknown} payload
 * @param {number} [status=200]
 * @returns {Response}
 */
function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

/**
 * Safely parse JSON request body with size check.
 * @param {Request} request
 * @returns {Promise<object | null>}
 */
async function readJsonBody(request) {
  const contentLength = Number(request.headers.get('content-length') || 0);
  if (contentLength > 65536) {
    return null;
  }
  try {
    const data = await request.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return null;
    }
    return data;
  } catch (_err) {
    return null;
  }
}

/**
 * Sanitize member name (1..20 chars).
 * @param {unknown} value
 * @param {string} fallback
 * @returns {string}
 */
function sanitizeMemberName(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim().slice(0, 20);
  return trimmed || fallback;
}

/**
 * Validate and normalize an entry input payload.
 * @param {unknown} raw
 * @returns {{ entry: { payer: 'A'|'B', target: 'both'|'A'|'B', title: string, amount: number, createdAt?: string } | null, error: string | null }}
 */
function validateEntryInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { entry: null, error: '入力データの形式が不正です。' };
  }
  if (raw.payer !== 'A' && raw.payer !== 'B') {
    return { entry: null, error: '支払った人（payer）が不正です。' };
  }
  if (raw.target !== 'both' && raw.target !== 'A' && raw.target !== 'B') {
    return { entry: null, error: '対象（target）が不正です。' };
  }
  const amount = Number(raw.amount);
  if (!Number.isFinite(amount) || amount <= 0 || amount > 100000000) {
    return { entry: null, error: '金額は1円以上の整数で入力してください。' };
  }

  const title = typeof raw.title === 'string' ? raw.title.trim().slice(0, 40) : '';
  return {
    entry: {
      payer: raw.payer,
      target: raw.target,
      title,
      amount: Math.round(amount)
    },
    error: null
  };
}

/**
 * Load full canonical room state from D1.
 * @param {D1Database} db
 * @param {string} roomId
 * @returns {Promise<object | null>}
 */
async function loadRoomPayload(db, roomId) {
  const room = await db
    .prepare('SELECT id, member_a_name, member_b_name, created_at, updated_at FROM rooms WHERE id = ?')
    .bind(roomId)
    .first();

  if (!room) {
    return null;
  }

  let openSettlement = await db
    .prepare('SELECT id, room_id, status, created_at FROM settlements WHERE room_id = ? AND status = ? ORDER BY created_at DESC LIMIT 1')
    .bind(roomId, 'open')
    .first();

  // Ensure an open settlement always exists
  if (!openSettlement) {
    const now = new Date().toISOString();
    const newId = crypto.randomUUID();
    await db
      .prepare('INSERT INTO settlements (id, room_id, status, total_spent, paid_by_a, paid_by_b, net_a, entry_count, created_at, settled_at) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, NULL)')
      .bind(newId, roomId, 'open', now)
      .run();
    openSettlement = { id: newId, room_id: roomId, status: 'open', created_at: now };
  }

  const openEntriesResult = await db
    .prepare('SELECT id, payer, target, title, amount, created_at FROM entries WHERE settlement_id = ? ORDER BY created_at ASC, rowid ASC')
    .bind(openSettlement.id)
    .all();

  const pastSettlementsResult = await db
    .prepare('SELECT id, status, total_spent, paid_by_a, paid_by_b, net_a, entry_count, created_at, settled_at FROM settlements WHERE room_id = ? AND status = ? ORDER BY settled_at DESC, created_at DESC LIMIT 50')
    .bind(roomId, 'settled')
    .all();

  const pastSettlementRows = pastSettlementsResult.results || [];
  let pastEntriesBySettlement = new Map();

  if (pastSettlementRows.length > 0) {
    const pastEntriesResult = await db
      .prepare(
        `SELECT e.id, e.settlement_id, e.payer, e.target, e.title, e.amount, e.created_at
         FROM entries e
         INNER JOIN settlements s ON s.id = e.settlement_id
         WHERE e.room_id = ? AND s.status = ?
         ORDER BY e.created_at DESC, e.rowid DESC`
      )
      .bind(roomId, 'settled')
      .all();

    for (const row of pastEntriesResult.results || []) {
      const list = pastEntriesBySettlement.get(row.settlement_id) || [];
      list.push({
        id: row.id,
        payer: row.payer,
        target: row.target,
        title: row.title || '',
        amount: Number(row.amount),
        createdAt: row.created_at
      });
      pastEntriesBySettlement.set(row.settlement_id, list);
    }
  }

  const entries = (openEntriesResult.results || []).map((row) => ({
    id: row.id,
    payer: row.payer,
    target: row.target,
    title: row.title || '',
    amount: Number(row.amount),
    createdAt: row.created_at
  }));

  const pastSettlements = pastSettlementRows.map((s) => ({
    id: s.id,
    totalSpent: Number(s.total_spent),
    paidByA: Number(s.paid_by_a),
    paidByB: Number(s.paid_by_b),
    netA: Number(s.net_a),
    entryCount: Number(s.entry_count),
    createdAt: s.created_at,
    settledAt: s.settled_at,
    entries: pastEntriesBySettlement.get(s.id) || []
  }));

  return {
    room: {
      id: room.id,
      members: {
        A: room.member_a_name,
        B: room.member_b_name
      },
      createdAt: room.created_at,
      updatedAt: room.updated_at
    },
    currentSettlement: {
      id: openSettlement.id,
      status: openSettlement.status,
      createdAt: openSettlement.created_at
    },
    entries,
    pastSettlements
  };
}

/**
 * Handle `/api/*` requests cleanly.
 * @param {Request} request
 * @param {{ DB?: D1Database }} env
 * @returns {Promise<Response>}
 */
export async function handleApiRequest(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method.toUpperCase();

  if (method === 'GET' && path === '/api/health') {
    return jsonResponse({ ok: true });
  }

  if (!env || !env.DB) {
    return jsonResponse({ error: 'Database binding DB is not configured.' }, 500);
  }

  // POST /api/rooms
  if (method === 'POST' && path === '/api/rooms') {
    const body = (await readJsonBody(request)) || {};
    const membersRaw = body.members && typeof body.members === 'object' ? body.members : {};
    const nameA = sanitizeMemberName(membersRaw.A, DEFAULT_MEMBERS.A);
    const nameB = sanitizeMemberName(membersRaw.B, DEFAULT_MEMBERS.B);

    const roomId = generateRoomId();
    const openSettlementId = crypto.randomUUID();
    const now = new Date().toISOString();

    const statements = [
      env.DB.prepare('INSERT INTO rooms (id, member_a_name, member_b_name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
        .bind(roomId, nameA, nameB, now, now),
      env.DB.prepare('INSERT INTO settlements (id, room_id, status, total_spent, paid_by_a, paid_by_b, net_a, entry_count, created_at, settled_at) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, NULL)')
        .bind(openSettlementId, roomId, 'open', now)
    ];

    // Optional one-time migration of local entries when creating a room
    if (Array.isArray(body.entries)) {
      const baseMs = Date.now();
      const slice = body.entries.slice(0, 100);
      for (let i = 0; i < slice.length; i += 1) {
        const { entry } = validateEntryInput(slice[i]);
        if (!entry) continue;
        const createdAt = typeof slice[i].createdAt === 'string' && slice[i].createdAt
          ? slice[i].createdAt
          : new Date(baseMs + i).toISOString();
        statements.push(
          env.DB.prepare('INSERT INTO entries (id, room_id, settlement_id, payer, target, title, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(crypto.randomUUID(), roomId, openSettlementId, entry.payer, entry.target, entry.title, entry.amount, createdAt)
        );
      }
    }

    await env.DB.batch(statements);
    const payload = await loadRoomPayload(env.DB, roomId);
    console.log(JSON.stringify({ event: 'room_created', roomId }));
    return jsonResponse(payload, 201);
  }

  // Match /api/rooms/:roomId...
  const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9_-]{8,64})(\/.*)?$/);
  if (!roomMatch) {
    return jsonResponse({ error: 'Not found' }, 404);
  }

  const roomId = roomMatch[1];
  const subPath = roomMatch[2] || '';

  // GET /api/rooms/:roomId
  if (method === 'GET' && subPath === '') {
    const payload = await loadRoomPayload(env.DB, roomId);
    if (!payload) {
      return jsonResponse({ error: 'Room not found' }, 404);
    }
    return jsonResponse(payload);
  }

  // PATCH /api/rooms/:roomId/members
  if (method === 'PATCH' && subPath === '/members') {
    const body = await readJsonBody(request);
    if (!body) {
      return jsonResponse({ error: 'Invalid JSON body' }, 400);
    }

    const existing = await env.DB.prepare('SELECT id FROM rooms WHERE id = ?').bind(roomId).first();
    if (!existing) {
      return jsonResponse({ error: 'Room not found' }, 404);
    }

    const nameA = sanitizeMemberName(body.A, DEFAULT_MEMBERS.A);
    const nameB = sanitizeMemberName(body.B, DEFAULT_MEMBERS.B);
    const now = new Date().toISOString();

    await env.DB
      .prepare('UPDATE rooms SET member_a_name = ?, member_b_name = ?, updated_at = ? WHERE id = ?')
      .bind(nameA, nameB, now, roomId)
      .run();

    const payload = await loadRoomPayload(env.DB, roomId);
    console.log(JSON.stringify({ event: 'members_updated', roomId }));
    return jsonResponse(payload);
  }

  // POST /api/rooms/:roomId/entries
  if (method === 'POST' && subPath === '/entries') {
    const body = await readJsonBody(request);
    const { entry, error } = validateEntryInput(body);
    if (error || !entry) {
      return jsonResponse({ error: error || 'Invalid entry' }, 400);
    }

    const room = await env.DB.prepare('SELECT id FROM rooms WHERE id = ?').bind(roomId).first();
    if (!room) {
      return jsonResponse({ error: 'Room not found' }, 404);
    }

    let openSettlement = await env.DB
      .prepare('SELECT id FROM settlements WHERE room_id = ? AND status = ? ORDER BY created_at DESC LIMIT 1')
      .bind(roomId, 'open')
      .first();

    const now = new Date().toISOString();
    const statements = [];

    let settlementId;
    if (!openSettlement) {
      settlementId = crypto.randomUUID();
      statements.push(
        env.DB.prepare('INSERT INTO settlements (id, room_id, status, total_spent, paid_by_a, paid_by_b, net_a, entry_count, created_at, settled_at) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, NULL)')
          .bind(settlementId, roomId, 'open', now)
      );
    } else {
      settlementId = openSettlement.id;
    }

    const entryId = crypto.randomUUID();
    statements.push(
      env.DB.prepare('INSERT INTO entries (id, room_id, settlement_id, payer, target, title, amount, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(entryId, roomId, settlementId, entry.payer, entry.target, entry.title, entry.amount, now),
      env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?').bind(now, roomId)
    );

    await env.DB.batch(statements);
    const payload = await loadRoomPayload(env.DB, roomId);
    console.log(JSON.stringify({ event: 'entry_added', roomId, entryId }));
    return jsonResponse(payload, 201);
  }

  // DELETE /api/rooms/:roomId/entries/:entryId
  const deleteMatch = subPath.match(/^\/entries\/([A-Za-z0-9_-]{1,64})$/);
  if (method === 'DELETE' && deleteMatch) {
    const entryId = deleteMatch[1];
    const room = await env.DB.prepare('SELECT id FROM rooms WHERE id = ?').bind(roomId).first();
    if (!room) {
      return jsonResponse({ error: 'Room not found' }, 404);
    }

    const openSettlement = await env.DB
      .prepare('SELECT id FROM settlements WHERE room_id = ? AND status = ? ORDER BY created_at DESC LIMIT 1')
      .bind(roomId, 'open')
      .first();

    if (openSettlement) {
      const now = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare('DELETE FROM entries WHERE id = ? AND room_id = ? AND settlement_id = ?')
          .bind(entryId, roomId, openSettlement.id),
        env.DB.prepare('UPDATE rooms SET updated_at = ? WHERE id = ?')
          .bind(now, roomId)
      ]);
    }

    const payload = await loadRoomPayload(env.DB, roomId);
    console.log(JSON.stringify({ event: 'entry_deleted', roomId, entryId }));
    return jsonResponse(payload);
  }

  // POST /api/rooms/:roomId/reset
  if (method === 'POST' && subPath === '/reset') {
    const room = await env.DB.prepare('SELECT id FROM rooms WHERE id = ?').bind(roomId).first();
    if (!room) {
      return jsonResponse({ error: 'Room not found' }, 404);
    }

    const openSettlement = await env.DB
      .prepare('SELECT id FROM settlements WHERE room_id = ? AND status = ? ORDER BY created_at DESC LIMIT 1')
      .bind(roomId, 'open')
      .first();

    if (openSettlement) {
      const openEntriesResult = await env.DB
        .prepare('SELECT id, payer, target, title, amount FROM entries WHERE settlement_id = ?')
        .bind(openSettlement.id)
        .all();

      const openEntries = openEntriesResult.results || [];
      if (openEntries.length > 0) {
        const summary = computeSettlementSummary(openEntries);
        const now = new Date().toISOString();
        const nextSettlementId = crypto.randomUUID();

        await env.DB.batch([
          env.DB
            .prepare('UPDATE settlements SET status = ?, total_spent = ?, paid_by_a = ?, paid_by_b = ?, net_a = ?, entry_count = ?, settled_at = ? WHERE id = ?')
            .bind('settled', summary.totalSpent, summary.paidByA, summary.paidByB, summary.totalNetA, summary.count, now, openSettlement.id),
          env.DB
            .prepare('INSERT INTO settlements (id, room_id, status, total_spent, paid_by_a, paid_by_b, net_a, entry_count, created_at, settled_at) VALUES (?, ?, ?, 0, 0, 0, 0, 0, ?, NULL)')
            .bind(nextSettlementId, roomId, 'open', now),
          env.DB
            .prepare('UPDATE rooms SET updated_at = ? WHERE id = ?')
            .bind(now, roomId)
        ]);
      }
    }

    const payload = await loadRoomPayload(env.DB, roomId);
    console.log(JSON.stringify({ event: 'settlement_reset', roomId }));
    return jsonResponse(payload);
  }

  return jsonResponse({ error: 'Method or route not found' }, 404);
}

export default {
  async fetch(request, env, _ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      try {
        return await handleApiRequest(request, env);
      } catch (err) {
        console.error(JSON.stringify({
          event: 'api_error',
          path: url.pathname,
          method: request.method,
          error: err instanceof Error ? err.message : String(err)
        }));
        return jsonResponse({ error: 'サーバーエラーが発生しました。' }, 500);
      }
    }

    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function') {
      return env.ASSETS.fetch(request);
    }

    return new Response('Not Found', { status: 404 });
  }
};
