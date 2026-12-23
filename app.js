'use strict';
const crypto = require('node:crypto');
const { HttpError, normalizePhone, cleanText, now, sendJson, readBody, makeLimiter, clientIp } = require('./util');
const { hashPassword, verifyPassword, signToken, verifyToken } = require('./auth');
const { isUniqueViolation } = require('./db');
const { ensureSchema } = require('./schema');

const TOKEN_TTL = 30 * 24 * 3600; // 30 hari
const EDIT_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 5;
const FAIL_WINDOW_MS = 15 * 60 * 1000;

const uid = () => crypto.randomUUID();

function publicUser(u, self) {
  const o = {
    id: u.id,
    phone: u.phone,
    name: u.name,
    bio: u.bio,
    country: u.country,
    role: u.eff_role || u.role,
    createdAt: u.created_at,
  };
  if (self) {
    o.lang = u.lang;
    o.coins = u.coins;
  }
  return o;
}

function msgView(m) {
  return {
    id: m.id,
    convId: m.conv_id,
    senderId: m.sender_id,
    text: m.deleted ? '' : m.text,
    replyTo: m.reply_to || null,
    ts: m.ts,
    editedTs: m.edited_ts || 0,
    deleted: !!m.deleted,
  };
}

function privateConvId(a, b) {
  return 'p_' + [a, b].sort().join('_');
}

function createHandler({ db, config }) {
  const limit = makeLimiter();
  let ready = null;
  const init = () => (ready = ready || ensureSchema(db));

  if (config.isProduction && !config.jwtSecret) {
    console.error('JWT_SECRET belum diatur di produksi.');
  }
  const secret = config.jwtSecret || require('node:crypto').randomBytes(32).toString('hex');
  const developers = new Set(
    (config.developerPhones || '')
      .split(',')
      .map((s) => normalizePhone(s.trim()))
      .filter(Boolean)
  );

  const issue = (u) => signToken({ sub: u.id, ver: u.token_ver }, secret, TOKEN_TTL);

  async function authUser(req) {
    const h = req.headers['authorization'] || '';
    const m = /^Bearer (.+)$/.exec(h);
    if (!m) throw new HttpError(401, 'Perlu login.');
    const p = verifyToken(m[1], secret);
    if (!p) throw new HttpError(401, 'Sesi tidak valid atau sudah berakhir. Login lagi.');
    const u = await db.get('SELECT * FROM users WHERE id = ?', [p.sub]);
    if (!u || u.token_ver !== p.ver) throw new HttpError(401, 'Sesi tidak valid atau sudah berakhir. Login lagi.');
    if (u.banned) throw new HttpError(403, 'Akun ini diblokir.');
    u.eff_role = await effRole(u);
    return u;
  }

  /** Role efektif: User yang punya Sport/Derato berwaktu aktif naik sementara. */
  async function effRole(u) {
    if (u.role !== 'User') return u.role;
    const rows = await db.all("SELECT pkey FROM perks WHERE user_id = ? AND pkey IN ('role_sport','role_derato') AND (until = 0 OR until > ?)", [u.id, now()]);
    const keys = rows.map((r) => r.pkey);
    return keys.includes('role_derato') ? 'Derato' : keys.includes('role_sport') ? 'Sport' : 'User';
  }

  async function getConvFor(user, convId) {
    const c = await db.get('SELECT * FROM conversations WHERE id = ?', [convId]);
    // 404 yang sama untuk "tidak ada" dan "bukan anggota" agar tidak membocorkan ID
    let member = false;
    if (c) {
      if (c.type === 'group') member = !!(await db.get('SELECT 1 AS x FROM conv_members WHERE conv_id = ? AND user_id = ?', [c.id, user.id]));
      else member = c.user_a === user.id || c.user_b === user.id;
    }
    if (!member) throw new HttpError(404, 'Percakapan tidak ditemukan.');
    return c;
  }

  async function convView(user, c) {
    if (c.type === 'group') {
      const g = await db.get('SELECT title, descr, invite FROM groups_info WHERE conv_id = ?', [c.id]);
      const n = await db.get('SELECT COUNT(*) AS n FROM conv_members WHERE conv_id = ?', [c.id]);
      const un = await db.get(
        `SELECT COUNT(*) AS n FROM messages m WHERE m.conv_id = ? AND m.sender_id <> ? AND m.deleted = 0
         AND m.ts > COALESCE((SELECT last_read_ts FROM reads r WHERE r.conv_id = ? AND r.user_id = ?), 0)`,
        [c.id, user.id, c.id, user.id]
      );
      return { id: c.id, type: 'group', title: g ? g.title : '', description: g ? g.descr : '', members: n ? n.n : 0, lastText: c.last_text, lastTs: c.last_ts, unread: un ? un.n : 0 };
    }
    const peerId = c.user_a === user.id ? c.user_b : c.user_a;
    const p = await db.get('SELECT id, phone, name, country, role, bio, created_at FROM users WHERE id = ?', [peerId]);
    const unread = await db.get(
      `SELECT COUNT(*) AS n FROM messages m WHERE m.conv_id = ? AND m.sender_id <> ? AND m.deleted = 0
       AND m.ts > COALESCE((SELECT last_read_ts FROM reads r WHERE r.conv_id = ? AND r.user_id = ?), 0)`,
      [c.id, user.id, c.id, user.id]
    );
    return {
      id: c.id,
      type: c.type,
      peer: p ? publicUser(p, false) : null,
      lastText: c.last_text,
      lastTs: c.last_ts,
      unread: unread ? unread.n : 0,
    };
  }

  // ------------------------------------------------------------------ rute
  const routes = [];
  const add = (method, path, auth, fn) => {
    const keys = [];
    const re = new RegExp('^' + path.replace(/:([a-zA-Z]+)/g, (_, k) => (keys.push(k), '([^/]+)')) + '/?$');
    routes.push({ method, re, keys, auth, fn });
  };

  add('GET', '/', false, async () => ({ name: 'CHAT backend', ok: true, health: '/api/health' }));

  add('GET', '/api/health', false, async () => {
    await db.get('SELECT 1 AS ok');
    return { ok: true, db: db.kind, time: now() };
  });

  add('POST', '/api/auth/register', false, async ({ body, req }) => {
    if (!limit('reg:' + clientIp(req), 10, 60 * 60 * 1000)) throw new HttpError(429, 'Terlalu banyak pendaftaran. Coba lagi nanti.');
    const phone = normalizePhone(body.phone);
    if (!phone) throw new HttpError(400, 'Nomor tidak valid. Pakai format internasional, mis. +628123456789.');
    const name = cleanText(body.name, 40);
    if (!name) throw new HttpError(400, 'Nama wajib diisi (maksimal 40 karakter).');
    const pass = body.password;
    if (typeof pass !== 'string' || pass.length < 8 || pass.length > 128) throw new HttpError(400, 'Password 8 sampai 128 karakter.');
    const country = typeof body.country === 'string' && /^[A-Za-z]{2}$/.test(body.country) ? body.country.toUpperCase() : 'ID';
    const lang = typeof body.lang === 'string' && /^[a-z]{2}$/.test(body.lang) ? body.lang : 'id';

    const exists = await db.get('SELECT id FROM users WHERE phone = ?', [phone]);
    if (exists) throw new HttpError(409, 'Nomor ini sudah terdaftar.');
    const { salt, hash } = await hashPassword(pass);
    const id = uid();
    const role = developers.has(phone) ? 'Developer' : 'User';
    const coins = config.startCoins;
    const t = now();
    try {
      await db.tx(async (tx) => {
        await tx.run(
          `INSERT INTO users (id, phone, name, bio, country, lang, role, pass_salt, pass_hash, coins, banned, token_ver, created_at)
           VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
          [id, phone, name, country, lang, role, salt, hash, coins, t]
        );
        if (coins > 0) await tx.run('INSERT INTO txns (id, user_id, amount, descr, ts) VALUES (?, ?, ?, ?, ?)', [uid(), id, coins, 'Koin awal', t]);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, 'Nomor ini sudah terdaftar.');
      throw e;
    }
    const u = await db.get('SELECT * FROM users WHERE id = ?', [id]);
    return { status: 201, data: { token: issue(u), user: publicUser(u, true) } };
  });

  add('POST', '/api/auth/login', false, async ({ body, req }) => {
    if (!limit('login:' + clientIp(req), 30, 10 * 60 * 1000)) throw new HttpError(429, 'Terlalu banyak percobaan. Coba lagi nanti.');
    const phone = normalizePhone(body.phone);
    const pass = body.password;
    const bad = new HttpError(401, 'Nomor atau password salah.');
    if (!phone || typeof pass !== 'string' || pass.length > 128) throw bad;
    const since = now() - FAIL_WINDOW_MS;
    const fails = await db.get('SELECT COUNT(*) AS n FROM login_fail WHERE phone = ? AND ts > ?', [phone, since]);
    if (fails && fails.n >= MAX_FAILS) throw new HttpError(429, 'Terlalu banyak percobaan gagal. Coba lagi dalam 15 menit.');
    const u = await db.get('SELECT * FROM users WHERE phone = ?', [phone]);
    // tetap hitung hash agar waktu respons tidak membocorkan apakah nomor terdaftar
    const ok = u ? await verifyPassword(pass, u.pass_salt, u.pass_hash) : (await hashPassword(pass, '00'.repeat(8)), false);
    if (!ok) {
      await db.run('INSERT INTO login_fail (phone, ts) VALUES (?, ?)', [phone, now()]);
      throw bad;
    }
    if (u.banned) throw new HttpError(403, 'Akun ini diblokir.');
    await db.run('DELETE FROM login_fail WHERE phone = ?', [phone]);
    return { token: issue(u), user: publicUser(u, true) };
  });

  add('GET', '/api/me', true, async ({ user }) => ({ user: publicUser(user, true) }));

  add('PATCH', '/api/me', true, async ({ user, body }) => {
    const sets = [];
    const vals = [];
    if (body.name !== undefined) {
      const n = cleanText(body.name, 40);
      if (!n) throw new HttpError(400, 'Nama 1 sampai 40 karakter.');
      sets.push('name = ?');
      vals.push(n);
    }
    if (body.bio !== undefined) {
      if (typeof body.bio !== 'string' || body.bio.length > 140) throw new HttpError(400, 'Bio maksimal 140 karakter.');
      sets.push('bio = ?');
      vals.push(cleanText(body.bio, 140) || '');
    }
    if (body.lang !== undefined) {
      if (typeof body.lang !== 'string' || !/^[a-z]{2}$/.test(body.lang)) throw new HttpError(400, 'Kode bahasa tidak valid.');
      sets.push('lang = ?');
      vals.push(body.lang);
    }
    if (body.country !== undefined) {
      if (typeof body.country !== 'string' || !/^[A-Za-z]{2}$/.test(body.country)) throw new HttpError(400, 'Kode negara tidak valid.');
      sets.push('country = ?');
      vals.push(body.country.toUpperCase());
    }
    if (!sets.length) throw new HttpError(400, 'Tidak ada yang diubah.');
    await db.run(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...vals, user.id]);
    const u = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
    return { user: publicUser(u, true) };
  });

  add('POST', '/api/me/password', true, async ({ user, body }) => {
    if (typeof body.oldPassword !== 'string' || !(await verifyPassword(body.oldPassword, user.pass_salt, user.pass_hash)))
      throw new HttpError(403, 'Password lama salah.');
    const np = body.newPassword;
    if (typeof np !== 'string' || np.length < 8 || np.length > 128) throw new HttpError(400, 'Password baru 8 sampai 128 karakter.');
    const { salt, hash } = await hashPassword(np);
    await db.run('UPDATE users SET pass_salt = ?, pass_hash = ?, token_ver = token_ver + 1 WHERE id = ?', [salt, hash, user.id]);
    const u = await db.get('SELECT * FROM users WHERE id = ?', [user.id]);
    return { token: issue(u) };
  });

  add('GET', '/api/users/lookup', true, async ({ query, req, user }) => {
    if (!limit('lookup:' + user.id, 30, 60 * 1000)) throw new HttpError(429, 'Terlalu banyak pencarian. Pelan-pelan.');
    const phone = normalizePhone(query.get('phone') || '');
    if (!phone) throw new HttpError(400, 'Nomor tidak valid.');
    const u = await db.get('SELECT * FROM users WHERE phone = ?', [phone]);
    if (!u || u.banned) throw new HttpError(404, 'Nomor belum terdaftar di CHAT.');
    return { user: publicUser(u, false) };
  });

  add('GET', '/api/conversations', true, async ({ user }) => {
    const rows = await db.all(
      'SELECT * FROM conversations WHERE user_a = ? OR user_b = ? OR id IN (SELECT conv_id FROM conv_members WHERE user_id = ?) ORDER BY last_ts DESC, created_at DESC LIMIT 200',
      [user.id, user.id, user.id]
    );
    const out = [];
    for (const c of rows) out.push(await convView(user, c));
    return { conversations: out };
  });

  add('POST', '/api/conversations', true, async ({ user, body }) => {
    let peer = null;
    if (typeof body.phone === 'string') {
      const phone = normalizePhone(body.phone);
      if (!phone) throw new HttpError(400, 'Nomor tidak valid.');
      peer = await db.get('SELECT * FROM users WHERE phone = ?', [phone]);
    } else if (typeof body.userId === 'string') {
      peer = await db.get('SELECT * FROM users WHERE id = ?', [body.userId]);
    } else {
      throw new HttpError(400, 'Isi "phone" atau "userId".');
    }
    if (!peer || peer.banned) throw new HttpError(404, 'Pengguna tidak ditemukan.');
    if (peer.id === user.id) throw new HttpError(400, 'Tidak bisa chat dengan diri sendiri.');
    const id = privateConvId(user.id, peer.id);
    let c = await db.get('SELECT * FROM conversations WHERE id = ?', [id]);
    let created = false;
    if (!c) {
      const [a, b] = [user.id, peer.id].sort();
      try {
        await db.run('INSERT INTO conversations (id, type, user_a, user_b, last_text, last_ts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, 'private', a, b, '', 0, now()]);
        created = true;
      } catch (e) {
        if (!isUniqueViolation(e)) throw e;
      }
      c = await db.get('SELECT * FROM conversations WHERE id = ?', [id]);
    }
    return { status: created ? 201 : 200, data: { conversation: await convView(user, c) } };
  });

  add('GET', '/api/conversations/:id/messages', true, async ({ user, params, query }) => {
    const c = await getConvFor(user, params.id);
    let limitN = parseInt(query.get('limit') || '50', 10);
    if (!Number.isFinite(limitN) || limitN < 1) limitN = 50;
    limitN = Math.min(limitN, 100);
    const since = parseInt(query.get('since') || '0', 10) || 0;
    const before = parseInt(query.get('before') || '0', 10) || 0;
    let rows;
    if (since > 0) {
      // >= agar pesan dengan milidetik sama tidak terlewat; klien membuang duplikat berdasarkan id
      rows = await db.all('SELECT * FROM messages WHERE conv_id = ? AND ts >= ? ORDER BY ts ASC, id ASC LIMIT ?', [c.id, since, limitN]);
    } else if (before > 0) {
      rows = (await db.all('SELECT * FROM messages WHERE conv_id = ? AND ts < ? ORDER BY ts DESC, id DESC LIMIT ?', [c.id, before, limitN])).reverse();
    } else {
      rows = (await db.all('SELECT * FROM messages WHERE conv_id = ? ORDER BY ts DESC, id DESC LIMIT ?', [c.id, limitN])).reverse();
    }
    let peerLastRead = 0;
    if (c.type !== 'group') {
      const peerId = c.user_a === user.id ? c.user_b : c.user_a;
      const pr = await db.get('SELECT last_read_ts FROM reads WHERE conv_id = ? AND user_id = ?', [c.id, peerId]);
      peerLastRead = pr ? pr.last_read_ts : 0;
    }
    const views = rows.map(msgView);
    if (views.length) {
      const marks = views.map(() => '?').join(',');
      const rx = await db.all(`SELECT message_id, user_id, emoji FROM msg_reactions WHERE message_id IN (${marks})`, views.map((v) => v.id));
      for (const v of views) v.reactions = {};
      const byId = new Map(views.map((v) => [v.id, v]));
      for (const r of rx) byId.get(r.message_id).reactions[r.user_id] = r.emoji;
    }
    return { messages: views, peerLastRead, serverTime: now() };
  });

  add('POST', '/api/conversations/:id/messages', true, async ({ user, params, body }) => {
    if (!limit('msg:' + user.id, 20, 10 * 1000)) throw new HttpError(429, 'Terlalu cepat mengirim pesan.');
    const c = await getConvFor(user, params.id);
    const text = cleanText(body.text, 4000);
    if (!text) throw new HttpError(400, 'Pesan kosong atau lebih dari 4000 karakter.');
    let replyTo = null;
    if (body.replyTo !== undefined && body.replyTo !== null) {
      if (typeof body.replyTo !== 'string') throw new HttpError(400, 'replyTo tidak valid.');
      const r = await db.get('SELECT id FROM messages WHERE id = ? AND conv_id = ?', [body.replyTo, c.id]);
      if (!r) throw new HttpError(400, 'Pesan yang dibalas tidak ditemukan.');
      replyTo = r.id;
    }
    const id = uid();
    const t = now();
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO messages (id, conv_id, sender_id, text, reply_to, ts, edited_ts, deleted) VALUES (?, ?, ?, ?, ?, ?, 0, 0)', [id, c.id, user.id, text, replyTo, t]);
      await tx.run('UPDATE conversations SET last_text = ?, last_ts = ? WHERE id = ?', [text.slice(0, 100), t, c.id]);
      await tx.run(
        `INSERT INTO reads (conv_id, user_id, last_read_ts) VALUES (?, ?, ?)
         ON CONFLICT (conv_id, user_id) DO UPDATE SET last_read_ts = excluded.last_read_ts`,
        [c.id, user.id, t]
      );
    });
    const m = await db.get('SELECT * FROM messages WHERE id = ?', [id]);
    return { status: 201, data: { message: msgView(m) } };
  });

  add('POST', '/api/conversations/:id/read', true, async ({ user, params }) => {
    const c = await getConvFor(user, params.id);
    await db.run(
      `INSERT INTO reads (conv_id, user_id, last_read_ts) VALUES (?, ?, ?)
       ON CONFLICT (conv_id, user_id) DO UPDATE SET last_read_ts = excluded.last_read_ts`,
      [c.id, user.id, now()]
    );
    return { ok: true };
  });

  async function ownMessage(user, id) {
    const m = await db.get('SELECT * FROM messages WHERE id = ?', [id]);
    if (!m) throw new HttpError(404, 'Pesan tidak ditemukan.');
    await getConvFor(user, m.conv_id); // pastikan anggota
    if (m.sender_id !== user.id) throw new HttpError(403, 'Hanya pengirim yang boleh mengubah pesan ini.');
    if (m.deleted) throw new HttpError(404, 'Pesan sudah dihapus.');
    return m;
  }

  add('PATCH', '/api/messages/:id', true, async ({ user, params, body }) => {
    const m = await ownMessage(user, params.id);
    if (now() - m.ts > EDIT_WINDOW_MS) throw new HttpError(403, 'Pesan hanya bisa diedit dalam 15 menit.');
    const text = cleanText(body.text, 4000);
    if (!text) throw new HttpError(400, 'Pesan kosong atau lebih dari 4000 karakter.');
    const t = now();
    await db.tx(async (tx) => {
      await tx.run('UPDATE messages SET text = ?, edited_ts = ? WHERE id = ?', [text, t, m.id]);
      await tx.run('UPDATE conversations SET last_text = ? WHERE id = ? AND last_ts = ?', [text.slice(0, 100), m.conv_id, m.ts]);
    });
    return { message: msgView(await db.get('SELECT * FROM messages WHERE id = ?', [m.id])) };
  });

  add('DELETE', '/api/messages/:id', true, async ({ user, params }) => {
    const m = await ownMessage(user, params.id);
    await db.tx(async (tx) => {
      await tx.run("UPDATE messages SET deleted = 1, text = '' WHERE id = ?", [m.id]);
      await tx.run("UPDATE conversations SET last_text = 'Pesan dihapus' WHERE id = ? AND last_ts = ?", [m.conv_id, m.ts]);
    });
    return { ok: true };
  });

  require('./routes_more')({ add, db, limit, config, effRole, publicUser, getConvFor, convView, uid, secret });

  // ------------------------------------------------------------------ penanganan
  return async function handler(req, res) {
    try {
      if (config.isProduction && !config.jwtSecret) throw new HttpError(500, 'Server belum dikonfigurasi (JWT_SECRET).');
      await init();
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname.replace(/\/+$/, '') || '/';
      let matched = null;
      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(path);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== req.method) continue;
        const params = {};
        r.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1])));
        matched = { r, params };
        break;
      }
      if (!matched) {
        if (pathMatched) throw new HttpError(405, 'Metode tidak didukung.');
        throw new HttpError(404, 'Rute tidak ditemukan.');
      }
      const ctx = { req, params: matched.params, query: url.searchParams, body: {} };
      if (req.method === 'POST' || req.method === 'PATCH' || req.method === 'PUT') ctx.body = await readBody(req);
      if (matched.r.auth) ctx.user = await authUser(req);
      const out = await matched.r.fn(ctx);
      if (out && out.status && out.data) sendJson(res, out.status, out.data);
      else sendJson(res, 200, out);
    } catch (e) {
      if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
      console.error('Kesalahan tak terduga:', e);
      sendJson(res, 500, { error: 'Terjadi kesalahan di server.' });
    }
  };
}

module.exports = { createHandler };
