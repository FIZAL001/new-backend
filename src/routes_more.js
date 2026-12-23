'use strict';
const crypto = require('node:crypto');
const { HttpError, normalizePhone, cleanText, now } = require('./util');
const { isUniqueViolation } = require('./db');
const { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE } = require('./catalog');
const arcade = require('./arcade');

const RANK = { User: 0, Sport: 1, Derato: 2, Admin: 3, Developer: 4 };
const DAY = 86400000;
const rank = (u) => RANK[u.eff_role || u.role] || 0;
const rand = (n) => crypto.randomBytes(n).toString('base64url').replace(/[-_]/g, 'x').slice(0, n);

module.exports = function register(env) {
  const { add, db, limit, config, effRole, publicUser, getConvFor, convView, uid } = env;

  const need = (u, role, msg) => {
    if (rank(u) < RANK[role]) throw new HttpError(403, msg || 'Role kamu belum cukup untuk aksi ini.');
  };
  const byPhone = async (phone, tx) => {
    const p = normalizePhone(phone || '');
    if (!p) throw new HttpError(400, 'Nomor tidak valid.');
    const u = await (tx || db).get('SELECT * FROM users WHERE phone = ?', [p]);
    if (!u) throw new HttpError(404, 'Nomor belum terdaftar.');
    return u;
  };
  const audit = (tx, actor, action, target, reason) =>
    tx.run('INSERT INTO audit (id, actor_id, action, target, reason, ts) VALUES (?, ?, ?, ?, ?, ?)', [uid(), actor, action, String(target).slice(0, 200), String(reason || '').slice(0, 300), now()]);
  const credit = async (tx, userId, amount, descr) => {
    await tx.run('UPDATE users SET coins = coins + ? WHERE id = ?', [amount, userId]);
    await tx.run('INSERT INTO txns (id, user_id, amount, descr, ts) VALUES (?, ?, ?, ?, ?)', [uid(), userId, amount, descr, now()]);
  };
  const debit = async (tx, userId, amount, descr) => {
    const r = await tx.run('UPDATE users SET coins = coins - ? WHERE id = ? AND coins >= ?', [amount, userId, amount]);
    if (!r.changes) throw new HttpError(402, 'Koin tidak cukup.');
    await tx.run('INSERT INTO txns (id, user_id, amount, descr, ts) VALUES (?, ?, ?, ?, ?)', [uid(), userId, -amount, descr, now()]);
  };
  async function grantPerk(tx, userId, key, days) {
    const ex = await tx.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [userId, key]);
    let until = 0;
    if (days > 0) {
      const base = ex && ex.until > now() ? ex.until : now();
      until = base + days * DAY;
    }
    if (ex && ex.until === 0) return; // sudah permanen
    await tx.run(
      `INSERT INTO perks (user_id, pkey, until) VALUES (?, ?, ?)
       ON CONFLICT (user_id, pkey) DO UPDATE SET until = excluded.until`,
      [userId, key, until]
    );
  }
  async function hasPerk(user, key) {
    if (rank(user) >= RANK.Sport && !/^boost|^role_/.test(key)) return true; // Sport ke atas: semua kosmetik
    const r = await db.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [user.id, key]);
    return !!r && (r.until === 0 || r.until > now());
  }
  async function perkMult(userId, key) {
    const r = await db.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [userId, key]);
    return r && (r.until === 0 || r.until > now()) ? 2 : 1;
  }
  const price = async (item) => {
    const c = await db.get('SELECT cval FROM config WHERE ckey = ?', ['price_' + item.key]);
    const v = c ? parseInt(c.cval, 10) : NaN;
    return Number.isFinite(v) && v >= 0 ? v : item.price;
  };
  const jakartaDay = () => Math.floor((now() + 7 * 3600000) / DAY);
  const emojiOk = (e) => typeof e === 'string' && e.length >= 1 && e.length <= 8 && !/[\u0000-\u001F<>]/.test(e);
  const userBrief = (u) => ({ id: u.id, name: u.name, phone: u.phone, role: u.role });

  // =================================================================== reaksi pesan
  add('POST', '/api/messages/:id/react', true, async ({ user, params, body }) => {
    const m = await db.get('SELECT id, conv_id FROM messages WHERE id = ? AND deleted = 0', [params.id]);
    if (!m) throw new HttpError(404, 'Pesan tidak ditemukan.');
    await getConvFor(user, m.conv_id);
    if (body.emoji === '' || body.emoji === null) {
      await db.run('DELETE FROM msg_reactions WHERE message_id = ? AND user_id = ?', [m.id, user.id]);
      return { ok: true };
    }
    if (!emojiOk(body.emoji)) throw new HttpError(400, 'Emoji tidak valid.');
    await db.run(
      `INSERT INTO msg_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)
       ON CONFLICT (message_id, user_id) DO UPDATE SET emoji = excluded.emoji`,
      [m.id, user.id, body.emoji]
    );
    return { ok: true };
  });

  // =================================================================== grup
  async function groupLimit(creatorId) {
    const r = await db.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [creatorId, 'biggroup']);
    const cu = await db.get('SELECT role FROM users WHERE id = ?', [creatorId]);
    const big = (r && (r.until === 0 || r.until > now())) || (cu && RANK[cu.role] >= RANK.Sport);
    return big ? 200 : 30;
  }
  async function requireGroupAdmin(user, convId) {
    const c = await getConvFor(user, convId);
    if (c.type !== 'group') throw new HttpError(400, 'Bukan grup.');
    const m = await db.get('SELECT mrole FROM conv_members WHERE conv_id = ? AND user_id = ?', [c.id, user.id]);
    if (!m || (m.mrole !== 'admin' && rank(user) < RANK.Admin)) throw new HttpError(403, 'Hanya admin grup.');
    return c;
  }

  add('POST', '/api/groups', true, async ({ user, body }) => {
    const title = cleanText(body.title, 40);
    if (!title) throw new HttpError(400, 'Nama grup 1 sampai 40 karakter.');
    const phones = Array.isArray(body.phones) ? body.phones.slice(0, 199) : [];
    const ids = new Set([user.id]);
    for (const p of phones) {
      const np = normalizePhone(p || '');
      if (!np) throw new HttpError(400, 'Ada nomor yang tidak valid: ' + String(p).slice(0, 20));
      const u = await db.get('SELECT id, banned FROM users WHERE phone = ?', [np]);
      if (!u || u.banned) throw new HttpError(404, 'Nomor belum terdaftar: ' + np);
      ids.add(u.id);
    }
    const lim = await groupLimit(user.id);
    if (ids.size > lim) throw new HttpError(400, `Maksimal ${lim} anggota.`);
    const id = 'g_' + uid();
    const t = now();
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO conversations (id, type, user_a, user_b, last_text, last_ts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [id, 'group', user.id, user.id, '', 0, t]);
      await tx.run('INSERT INTO groups_info (conv_id, title, descr, invite, created_by) VALUES (?, ?, ?, ?, ?)', [id, title, '', rand(10), user.id]);
      for (const m of ids) await tx.run('INSERT INTO conv_members (conv_id, user_id, mrole, joined_at) VALUES (?, ?, ?, ?)', [id, m, m === user.id ? 'admin' : 'member', t]);
    });
    const c = await db.get('SELECT * FROM conversations WHERE id = ?', [id]);
    return { status: 201, data: { conversation: await convView(user, c) } };
  });

  add('GET', '/api/groups/:id', true, async ({ user, params }) => {
    const c = await getConvFor(user, params.id);
    if (c.type !== 'group') throw new HttpError(400, 'Bukan grup.');
    const g = await db.get('SELECT * FROM groups_info WHERE conv_id = ?', [c.id]);
    const members = await db.all('SELECT u.id, u.name, u.phone, u.role, m.mrole FROM conv_members m JOIN users u ON u.id = m.user_id WHERE m.conv_id = ? ORDER BY m.joined_at', [c.id]);
    const me = members.find((x) => x.id === user.id);
    return { group: { id: c.id, title: g.title, description: g.descr, createdBy: g.created_by, invite: me && me.mrole === 'admin' ? g.invite : undefined, members } };
  });

  add('PATCH', '/api/groups/:id', true, async ({ user, params, body }) => {
    const c = await requireGroupAdmin(user, params.id);
    if (body.title !== undefined) {
      const t = cleanText(body.title, 40);
      if (!t) throw new HttpError(400, 'Nama grup 1 sampai 40 karakter.');
      await db.run('UPDATE groups_info SET title = ? WHERE conv_id = ?', [t, c.id]);
    }
    if (body.description !== undefined) {
      if (typeof body.description !== 'string' || body.description.length > 200) throw new HttpError(400, 'Deskripsi maksimal 200 karakter.');
      await db.run('UPDATE groups_info SET descr = ? WHERE conv_id = ?', [body.description.trim(), c.id]);
    }
    return { conversation: await convView(user, c) };
  });

  add('POST', '/api/groups/join', true, async ({ user, body }) => {
    const g = typeof body.code === 'string' ? await db.get('SELECT * FROM groups_info WHERE invite = ?', [body.code]) : null;
    if (!g) throw new HttpError(404, 'Kode undangan tidak berlaku.');
    const n = await db.get('SELECT COUNT(*) AS n FROM conv_members WHERE conv_id = ?', [g.conv_id]);
    if (n.n >= (await groupLimit(g.created_by))) throw new HttpError(400, 'Grup sudah penuh.');
    await db.run('INSERT INTO conv_members (conv_id, user_id, mrole, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [g.conv_id, user.id, 'member', now()]);
    const c = await db.get('SELECT * FROM conversations WHERE id = ?', [g.conv_id]);
    return { conversation: await convView(user, c) };
  });

  add('POST', '/api/groups/:id/members', true, async ({ user, params, body }) => {
    const c = await requireGroupAdmin(user, params.id);
    const g = await db.get('SELECT created_by FROM groups_info WHERE conv_id = ?', [c.id]);
    const u = await byPhone(body.phone);
    if (u.banned) throw new HttpError(404, 'Pengguna tidak ditemukan.');
    const n = await db.get('SELECT COUNT(*) AS n FROM conv_members WHERE conv_id = ?', [c.id]);
    if (n.n >= (await groupLimit(g.created_by))) throw new HttpError(400, 'Grup sudah penuh.');
    await db.run('INSERT INTO conv_members (conv_id, user_id, mrole, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING', [c.id, u.id, 'member', now()]);
    return { ok: true };
  });

  add('DELETE', '/api/groups/:id/members/:userId', true, async ({ user, params }) => {
    const c = await getConvFor(user, params.id);
    if (c.type !== 'group') throw new HttpError(400, 'Bukan grup.');
    if (params.userId !== user.id) await requireGroupAdmin(user, c.id);
    await db.tx(async (tx) => {
      const me = await tx.get('SELECT mrole FROM conv_members WHERE conv_id = ? AND user_id = ?', [c.id, params.userId]);
      if (!me) throw new HttpError(404, 'Bukan anggota.');
      await tx.run('DELETE FROM conv_members WHERE conv_id = ? AND user_id = ?', [c.id, params.userId]);
      const rest = await tx.all('SELECT user_id, mrole FROM conv_members WHERE conv_id = ? ORDER BY joined_at', [c.id]);
      if (!rest.length) {
        await tx.run('DELETE FROM messages WHERE conv_id = ?', [c.id]);
        await tx.run('DELETE FROM groups_info WHERE conv_id = ?', [c.id]);
        await tx.run('DELETE FROM reads WHERE conv_id = ?', [c.id]);
        await tx.run('DELETE FROM conversations WHERE id = ?', [c.id]);
      } else if (!rest.some((r) => r.mrole === 'admin')) {
        await tx.run("UPDATE conv_members SET mrole = 'admin' WHERE conv_id = ? AND user_id = ?", [c.id, rest[0].user_id]);
      }
    });
    return { ok: true };
  });

  add('POST', '/api/groups/:id/admins', true, async ({ user, params, body }) => {
    const c = await requireGroupAdmin(user, params.id);
    const r = await db.run("UPDATE conv_members SET mrole = 'admin' WHERE conv_id = ? AND user_id = ?", [c.id, String(body.userId || '')]);
    if (!r.changes) throw new HttpError(404, 'Bukan anggota.');
    return { ok: true };
  });

  // =================================================================== channel
  const chView = async (ch, user) => {
    const n = await db.get('SELECT COUNT(*) AS n FROM channel_follows WHERE channel_id = ?', [ch.id]);
    const f = await db.get('SELECT 1 AS x FROM channel_follows WHERE channel_id = ? AND user_id = ?', [ch.id, user.id]);
    return { id: ch.id, name: ch.name, description: ch.descr, ownerId: ch.owner_id, verified: !!ch.verified, official: !!ch.official, followers: n.n, following: !!f, invite: ch.owner_id === user.id || rank(user) >= RANK.Admin ? ch.invite : undefined, createdAt: ch.created_at };
  };
  const getChannel = async (id) => {
    const ch = await db.get('SELECT * FROM channels WHERE id = ?', [id]);
    if (!ch) throw new HttpError(404, 'Channel tidak ditemukan.');
    return ch;
  };

  add('POST', '/api/channels', true, async ({ user, body }) => {
    const name = cleanText(body.name, 40);
    if (!name) throw new HttpError(400, 'Nama channel 1 sampai 40 karakter.');
    const descr = typeof body.description === 'string' ? body.description.trim().slice(0, 200) : '';
    const mine = await db.get('SELECT COUNT(*) AS n FROM channels WHERE owner_id = ?', [user.id]);
    if (mine.n >= (rank(user) >= RANK.Sport ? 20 : 5)) throw new HttpError(400, 'Batas jumlah channel tercapai.');
    const id = 'c_' + uid();
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO channels (id, name, descr, owner_id, verified, official, invite, created_at) VALUES (?, ?, ?, ?, 0, 0, ?, ?)', [id, name, descr, user.id, rand(10), now()]);
      await tx.run('INSERT INTO channel_follows (channel_id, user_id) VALUES (?, ?)', [id, user.id]);
    });
    return { status: 201, data: { channel: await chView(await getChannel(id), user) } };
  });

  add('GET', '/api/channels', true, async ({ user, query }) => {
    const filter = query.get('filter') || 'all';
    const q = (query.get('q') || '').trim().toLowerCase().slice(0, 40);
    let rows = await db.all('SELECT * FROM channels ORDER BY created_at DESC LIMIT 500');
    if (q) rows = rows.filter((c) => c.name.toLowerCase().includes(q));
    if (filter === 'official') rows = rows.filter((c) => c.official || c.verified);
    if (filter === 'owned') rows = rows.filter((c) => c.owner_id === user.id);
    let views = [];
    for (const c of rows.slice(0, 100)) views.push(await chView(c, user));
    if (filter === 'following') views = views.filter((v) => v.following);
    if (filter === 'popular') views.sort((a, b) => b.followers - a.followers);
    return { channels: views };
  });

  add('GET', '/api/channels/code/:code', true, async ({ user, params }) => {
    const ch = await db.get('SELECT * FROM channels WHERE invite = ?', [params.code]);
    if (!ch) throw new HttpError(404, 'Link channel tidak berlaku.');
    return { channel: await chView(ch, user) };
  });

  add('GET', '/api/channels/:id', true, async ({ user, params }) => ({ channel: await chView(await getChannel(params.id), user) }));

  add('POST', '/api/channels/:id/follow', true, async ({ user, params }) => {
    const ch = await getChannel(params.id);
    await db.run('INSERT INTO channel_follows (channel_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING', [ch.id, user.id]);
    return { channel: await chView(ch, user) };
  });
  add('DELETE', '/api/channels/:id/follow', true, async ({ user, params }) => {
    const ch = await getChannel(params.id);
    if (ch.owner_id === user.id) throw new HttpError(400, 'Pemilik tidak bisa berhenti mengikuti channelnya.');
    await db.run('DELETE FROM channel_follows WHERE channel_id = ? AND user_id = ?', [ch.id, user.id]);
    return { channel: await chView(ch, user) };
  });

  add('POST', '/api/channels/:id/verify', true, async ({ user, params, body }) => {
    need(user, 'Developer', 'Hanya Developer yang boleh memverifikasi channel.');
    const ch = await getChannel(params.id);
    await db.tx(async (tx) => {
      if (body.verified !== undefined) await tx.run('UPDATE channels SET verified = ? WHERE id = ?', [body.verified ? 1 : 0, ch.id]);
      if (body.official !== undefined) await tx.run('UPDATE channels SET official = ? WHERE id = ?', [body.official ? 1 : 0, ch.id]);
      await audit(tx, user.id, 'channel-verify', ch.name, JSON.stringify({ v: body.verified, o: body.official }));
    });
    return { channel: await chView(await getChannel(ch.id), user) };
  });

  const postView = async (p, user) => {
    const rx = await db.all('SELECT emoji, COUNT(*) AS n FROM post_reactions WHERE post_id = ? GROUP BY emoji', [p.id]);
    const mine = await db.get('SELECT emoji FROM post_reactions WHERE post_id = ? AND user_id = ?', [p.id, user.id]);
    const counts = {};
    for (const r of rx) counts[r.emoji] = r.n;
    return { id: p.id, channelId: p.channel_id, authorId: p.author_id, text: p.text, ts: p.ts, reactions: counts, myReaction: mine ? mine.emoji : '' };
  };

  add('GET', '/api/channels/:id/posts', true, async ({ user, params, query }) => {
    const ch = await getChannel(params.id);
    const before = parseInt(query.get('before') || '0', 10) || 0;
    const lim = Math.min(Math.max(parseInt(query.get('limit') || '30', 10) || 30, 1), 100);
    const rows = before
      ? await db.all('SELECT * FROM posts WHERE channel_id = ? AND ts < ? ORDER BY ts DESC LIMIT ?', [ch.id, before, lim])
      : await db.all('SELECT * FROM posts WHERE channel_id = ? ORDER BY ts DESC LIMIT ?', [ch.id, lim]);
    const out = [];
    for (const p of rows.reverse()) out.push(await postView(p, user));
    return { posts: out };
  });

  add('POST', '/api/channels/:id/posts', true, async ({ user, params, body }) => {
    if (!limit('post:' + user.id, 10, 60 * 1000)) throw new HttpError(429, 'Terlalu cepat memposting.');
    const ch = await getChannel(params.id);
    const ok = ch.owner_id === user.id || rank(user) >= RANK.Developer || (ch.official && rank(user) >= RANK.Admin);
    if (!ok) throw new HttpError(403, 'Hanya pemilik channel yang boleh memposting.');
    const text = cleanText(body.text, 4000);
    if (!text) throw new HttpError(400, 'Postingan kosong atau lebih dari 4000 karakter.');
    const id = uid();
    await db.run('INSERT INTO posts (id, channel_id, author_id, text, ts) VALUES (?, ?, ?, ?, ?)', [id, ch.id, user.id, text, now()]);
    return { status: 201, data: { post: await postView(await db.get('SELECT * FROM posts WHERE id = ?', [id]), user) } };
  });

  add('POST', '/api/posts/:id/react', true, async ({ user, params, body }) => {
    const p = await db.get('SELECT * FROM posts WHERE id = ?', [params.id]);
    if (!p) throw new HttpError(404, 'Postingan tidak ditemukan.');
    if (body.emoji === '' || body.emoji === null) await db.run('DELETE FROM post_reactions WHERE post_id = ? AND user_id = ?', [p.id, user.id]);
    else {
      if (!emojiOk(body.emoji)) throw new HttpError(400, 'Emoji tidak valid.');
      await db.run('INSERT INTO post_reactions (post_id, user_id, emoji) VALUES (?, ?, ?) ON CONFLICT (post_id, user_id) DO UPDATE SET emoji = excluded.emoji', [p.id, user.id, body.emoji]);
    }
    return { post: await postView(p, user) };
  });

  add('DELETE', '/api/posts/:id', true, async ({ user, params }) => {
    const p = await db.get('SELECT * FROM posts WHERE id = ?', [params.id]);
    if (!p) throw new HttpError(404, 'Postingan tidak ditemukan.');
    if (p.author_id !== user.id && rank(user) < RANK.Derato) throw new HttpError(403, 'Tidak boleh menghapus postingan ini.');
    await db.tx(async (tx) => {
      await tx.run('DELETE FROM post_reactions WHERE post_id = ?', [p.id]);
      await tx.run('DELETE FROM posts WHERE id = ?', [p.id]);
      if (p.author_id !== user.id) await audit(tx, user.id, 'hapus-post', p.channel_id, 'moderasi');
    });
    return { ok: true };
  });

  // =================================================================== status 24 jam
  add('POST', '/api/statuses', true, async ({ user, body }) => {
    if (!limit('status:' + user.id, 20, 60 * 60 * 1000)) throw new HttpError(429, 'Terlalu banyak status.');
    const text = cleanText(body.text, 200);
    if (!text) throw new HttpError(400, 'Status 1 sampai 200 karakter.');
    let bg = typeof body.bg === 'string' ? body.bg : '';
    if (bg && !/^#[0-9a-fA-F]{6}$/.test(bg)) throw new HttpError(400, 'Warna latar tidak valid.');
    if (bg && !(await hasPerk(user, 'statuscolor'))) bg = ''; // warna khusus butuh item Shop
    const id = uid();
    const t = now();
    await db.run('INSERT INTO statuses (id, author_id, text, bg, ts, expires_at) VALUES (?, ?, ?, ?, ?, ?)', [id, user.id, text, bg, t, t + DAY]);
    return { status: 201, data: { status: { id, text, bg, ts: t, expiresAt: t + DAY } } };
  });

  add('GET', '/api/statuses', true, async ({ user }) => {
    const t = now();
    await db.run('DELETE FROM statuses WHERE expires_at < ?', [t - DAY]);
    const rows = await db.all(
      `SELECT s.*, u.name AS aname FROM statuses s JOIN users u ON u.id = s.author_id
       WHERE s.expires_at > ? AND (s.author_id = ?
         OR s.author_id IN (SELECT CASE WHEN user_a = ? THEN user_b ELSE user_a END FROM conversations WHERE type = 'private' AND (user_a = ? OR user_b = ?))
         OR s.author_id IN (SELECT m2.user_id FROM conv_members m1 JOIN conv_members m2 ON m1.conv_id = m2.conv_id WHERE m1.user_id = ?))
       ORDER BY s.ts DESC LIMIT 100`,
      [t, user.id, user.id, user.id, user.id, user.id]
    );
    const out = [];
    for (const s of rows) {
      const v = await db.get('SELECT 1 AS x FROM status_views WHERE status_id = ? AND user_id = ?', [s.id, user.id]);
      const o = { id: s.id, authorId: s.author_id, authorName: s.aname, text: s.text, bg: s.bg, ts: s.ts, expiresAt: s.expires_at, viewed: !!v };
      if (s.author_id === user.id) o.viewCount = (await db.get('SELECT COUNT(*) AS n FROM status_views WHERE status_id = ?', [s.id])).n;
      out.push(o);
    }
    return { statuses: out };
  });

  add('POST', '/api/statuses/:id/view', true, async ({ user, params }) => {
    const s = await db.get('SELECT id, author_id, expires_at FROM statuses WHERE id = ?', [params.id]);
    if (!s || s.expires_at < now()) throw new HttpError(404, 'Status tidak ditemukan.');
    if (s.author_id !== user.id) await db.run('INSERT INTO status_views (status_id, user_id, ts) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [s.id, user.id, now()]);
    return { ok: true };
  });

  add('GET', '/api/statuses/:id/viewers', true, async ({ user, params }) => {
    const s = await db.get('SELECT author_id FROM statuses WHERE id = ?', [params.id]);
    if (!s || s.author_id !== user.id) throw new HttpError(404, 'Status tidak ditemukan.');
    const rows = await db.all('SELECT u.id, u.name, v.ts FROM status_views v JOIN users u ON u.id = v.user_id WHERE v.status_id = ? ORDER BY v.ts DESC LIMIT 200', [params.id]);
    return { viewers: rows };
  });

  add('DELETE', '/api/statuses/:id', true, async ({ user, params }) => {
    const s = await db.get('SELECT author_id FROM statuses WHERE id = ?', [params.id]);
    if (!s || (s.author_id !== user.id && rank(user) < RANK.Derato)) throw new HttpError(404, 'Status tidak ditemukan.');
    await db.run('DELETE FROM status_views WHERE status_id = ?', [params.id]);
    await db.run('DELETE FROM statuses WHERE id = ?', [params.id]);
    return { ok: true };
  });

  // =================================================================== dompet, Shop, kosmetik
  add('GET', '/api/wallet', true, async ({ user }) => {
    const tx = await db.all('SELECT amount, descr, ts FROM txns WHERE user_id = ? ORDER BY ts DESC LIMIT 50', [user.id]);
    const u = await db.get('SELECT coins FROM users WHERE id = ?', [user.id]);
    return { coins: u.coins, transactions: tx };
  });

  add('POST', '/api/wallet/claim-daily', true, async ({ user }) => {
    const base = parseInt(process.env.DAILY_COINS || '50', 10) || 50;
    let mult = (await perkMult(user.id, 'boostdaily')) * (rank(user) >= RANK.Sport ? 2 : 1);
    const amount = base * mult;
    const day = jakartaDay();
    const out = await db.tx(async (tx) => {
      const r = await tx.run('INSERT INTO claims (user_id, kind, day) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [user.id, 'daily', day]);
      if (!r.changes) return null;
      await credit(tx, user.id, amount, 'Klaim harian');
      return amount;
    });
    if (out === null) throw new HttpError(409, 'Klaim harian hari ini sudah diambil.');
    return { claimed: out, coins: (await db.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins };
  });

  add('GET', '/api/shop/items', true, async ({ user }) => {
    const perks = await db.all('SELECT pkey, until FROM perks WHERE user_id = ?', [user.id]);
    const live = new Map(perks.filter((p) => p.until === 0 || p.until > now()).map((p) => [p.pkey, p.until]));
    const out = [];
    for (const it of ITEMS) {
      const key = it.perk || it.key;
      out.push({ key: it.key, name: it.name, price: await price(it), kind: it.kind, days: it.days || 0, owned: it.kind === 'perk' || it.kind === 'boost' ? live.has(key) : false, until: it.kind === 'boost' && live.has(key) ? live.get(key) : 0 });
    }
    return { coins: (await db.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins, items: out };
  });

  add('POST', '/api/shop/buy', true, async ({ user, body }) => {
    if (!limit('buy:' + user.id, 20, 60 * 1000)) throw new HttpError(429, 'Terlalu cepat.');
    const it = BY_KEY.get(String(body.key || ''));
    if (!it) throw new HttpError(404, 'Item tidak ada.');
    const cost = await price(it);
    let newPhone = null;
    if (it.kind === 'number') {
      newPhone = normalizePhone(body.newPhone || '');
      if (!newPhone) throw new HttpError(400, 'Isi "newPhone" dengan nomor baru yang valid.');
    }
    if (it.kind === 'sport' && (user.role !== 'User')) throw new HttpError(400, 'Sport berwaktu hanya untuk akun User.');
    await db.tx(async (tx) => {
      if (it.kind === 'perk') {
        const ex = await tx.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [user.id, it.key]);
        if (ex && ex.until === 0) throw new HttpError(409, 'Item ini sudah kamu miliki.');
      }
      if (it.kind === 'bundle') {
        let all = true;
        for (const k of BUNDLE) {
          const ex = await tx.get('SELECT until FROM perks WHERE user_id = ? AND pkey = ?', [user.id, k]);
          if (!ex || ex.until !== 0) all = false;
        }
        if (all) throw new HttpError(409, 'Semua isi paket sudah kamu miliki.');
      }
      if (newPhone) {
        const taken = await tx.get('SELECT id FROM users WHERE phone = ?', [newPhone]);
        if (taken) throw new HttpError(409, 'Nomor itu sudah dipakai.');
      }
      await debit(tx, user.id, cost, 'Shop: ' + it.name);
      if (it.kind === 'perk') await grantPerk(tx, user.id, it.key, 0);
      else if (it.kind === 'boost') await grantPerk(tx, user.id, it.perk, it.days);
      else if (it.kind === 'sport') await grantPerk(tx, user.id, 'role_sport', it.days);
      else if (it.kind === 'bundle') for (const k of BUNDLE) await grantPerk(tx, user.id, k, 0);
      else if (it.kind === 'number') {
        try {
          await tx.run('UPDATE users SET phone = ? WHERE id = ?', [newPhone, user.id]);
        } catch (e) {
          if (isUniqueViolation(e)) throw new HttpError(409, 'Nomor itu sudah dipakai.');
          throw e;
        }
      }
    });
    return { ok: true, coins: (await db.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins };
  });

  async function allowedCosmetic(user, field, value) {
    if (typeof value !== 'string') throw new HttpError(400, `Nilai ${field} tidak valid.`);
    if (value === '') return;
    if (field === 'badge') {
      if (value.length > 8 || /[\u0000-\u001F<>]/.test(value)) throw new HttpError(400, 'Lencana tidak valid.');
      const packs = await db.all("SELECT pkey FROM perks WHERE user_id = ? AND pkey LIKE 'badgepack_%'", [user.id]);
      if (!(await hasPerk(user, 'badge')) && !packs.length) throw new HttpError(403, 'Belum punya Lencana. Beli di CHAT Shop.');
      return;
    }
    const sel = COSMETIC[field];
    const hx = HEX_BASE[field];
    if (sel) {
      if (sel.free.includes(value)) return;
      if (sel.base.includes(value) && (await hasPerk(user, sel.basePerk))) return;
      if (sel.extra.includes(value) && (await hasPerk(user, sel.extraPrefix + value))) return;
    } else if (hx) {
      const m = /^#([0-9a-fA-F]{6})$/.exec(value);
      if (!m) throw new HttpError(400, 'Warna harus berbentuk #RRGGBB.');
      const h = m[1].toLowerCase();
      if (hx.base.includes(h) && (await hasPerk(user, hx.basePerk))) return;
      if (hx.extra.includes(h) && (await hasPerk(user, hx.extraPrefix + h))) return;
    }
    throw new HttpError(403, 'Pilihan ini belum kamu miliki. Beli di CHAT Shop.');
  }

  const cosView = (c) => (c ? { bubble: c.bubble, wall: c.wall, nameColor: c.name_color, frame: c.frame, profBg: c.prof_bg, badge: c.badge } : { bubble: '', wall: '', nameColor: '', frame: '', profBg: '', badge: '' });

  add('GET', '/api/me/cosmetics', true, async ({ user }) => ({ cosmetics: cosView(await db.get('SELECT * FROM cosmetics WHERE user_id = ?', [user.id])) }));

  add('PATCH', '/api/me/cosmetics', true, async ({ user, body }) => {
    const map = { bubble: 'bubble', wall: 'wall', nameColor: 'name_color', frame: 'frame', profBg: 'prof_bg', badge: 'badge' };
    const sets = [];
    const vals = [];
    for (const f of Object.keys(map)) {
      if (body[f] === undefined) continue;
      await allowedCosmetic(user, f, body[f]);
      sets.push(`${map[f]} = ?`);
      vals.push(body[f]);
    }
    if (!sets.length) throw new HttpError(400, 'Tidak ada yang diubah.');
    await db.run('INSERT INTO cosmetics (user_id) VALUES (?) ON CONFLICT DO NOTHING', [user.id]);
    await db.run(`UPDATE cosmetics SET ${sets.join(', ')} WHERE user_id = ?`, [...vals, user.id]);
    return { cosmetics: cosView(await db.get('SELECT * FROM cosmetics WHERE user_id = ?', [user.id])) };
  });

  // =================================================================== redeem dan Kotak Hadiah
  async function applyReward(tx, userId, coins, role, days, descr) {
    if (coins > 0) await credit(tx, userId, coins, descr);
    if (role === 'Sport' || role === 'Derato') await grantPerk(tx, userId, 'role_' + role.toLowerCase(), days || 7);
  }

  add('POST', '/api/redeem', true, async ({ user, body }) => {
    if (!limit('redeem:' + user.id, 10, 10 * 60 * 1000)) throw new HttpError(429, 'Terlalu banyak percobaan kode.');
    const code = String(body.code || '').trim().toUpperCase();
    if (!/^[A-Z0-9]{4,32}$/.test(code)) throw new HttpError(400, 'Kode tidak valid.');
    const res = await db.tx(async (tx) => {
      const r = await tx.get('SELECT * FROM redeems WHERE code = ?', [code]);
      if (!r || (r.expires_at && r.expires_at < now()) || r.used >= r.quota) throw new HttpError(404, 'Kode tidak berlaku.');
      const ins = await tx.run('INSERT INTO redeem_uses (code, user_id, ts) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [code, user.id, now()]);
      if (!ins.changes) throw new HttpError(409, 'Kode ini sudah pernah kamu pakai.');
      const up = await tx.run('UPDATE redeems SET used = used + 1 WHERE code = ? AND used < quota', [code]);
      if (!up.changes) throw new HttpError(404, 'Kode tidak berlaku.');
      if (r.role && user.role !== 'User' && (r.role === 'Sport' || r.role === 'Derato')) {
        // akun staf tetap dapat koinnya, role sementara tidak berlaku
        await applyReward(tx, user.id, r.coins, '', 0, 'Redeem ' + code);
      } else await applyReward(tx, user.id, r.coins, r.role, r.days, 'Redeem ' + code);
      return { coins: r.coins, role: r.role, days: r.days };
    });
    return { redeemed: res };
  });

  add('GET', '/api/inbox', true, async ({ user }) => {
    const rows = await db.all('SELECT * FROM inbox WHERE user_id = ? ORDER BY ts DESC LIMIT 100', [user.id]);
    return { inbox: rows.map((r) => ({ id: r.id, coins: r.coins, role: r.role, days: r.days, note: r.note, claimed: !!r.claimed, ts: r.ts })) };
  });

  add('POST', '/api/inbox/:id/claim', true, async ({ user, params }) => {
    await db.tx(async (tx) => {
      const r = await tx.get('SELECT * FROM inbox WHERE id = ? AND user_id = ?', [params.id, user.id]);
      if (!r) throw new HttpError(404, 'Hadiah tidak ditemukan.');
      const up = await tx.run('UPDATE inbox SET claimed = 1 WHERE id = ? AND claimed = 0', [r.id]);
      if (!up.changes) throw new HttpError(409, 'Hadiah sudah diambil.');
      await applyReward(tx, user.id, r.coins, user.role === 'User' ? r.role : '', r.days, 'Kotak Hadiah');
    });
    return { ok: true, coins: (await db.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins };
  });

  add('GET', '/api/announcements', true, async () => {
    const rows = await db.all('SELECT id, text, ts FROM announcements ORDER BY ts DESC LIMIT 30');
    return { announcements: rows };
  });

  // =================================================================== arcade (hasil dari server)
  add('POST', '/api/arcade/spin', true, async ({ user, body }) => {
    if (!limit('spin:' + user.id, 30, 60 * 1000)) throw new HttpError(429, 'Terlalu cepat memutar.');
    const bet = body.bet;
    if (!Number.isInteger(bet) || bet < 100 || bet > 10000) throw new HttpError(400, 'Taruhan 100 sampai 10000 koin (bilangan bulat).');
    const s = arcade.spin();
    const payout = Math.floor(bet * s.mult);
    const coins = await db.tx(async (tx) => {
      await debit(tx, user.id, bet, 'Arcade slots: taruhan');
      if (payout > 0) await credit(tx, user.id, payout, 'Arcade slots: hadiah');
      return (await tx.get('SELECT coins FROM users WHERE id = ?', [user.id])).coins;
    });
    return { reels: s.reels, multiplier: s.mult, bet, payout, coins };
  });

  // =================================================================== laporan dan moderasi
  add('POST', '/api/reports', true, async ({ user, body }) => {
    const type = ['user', 'channel', 'group', 'message', 'post'].includes(body.type) ? body.type : null;
    if (!type) throw new HttpError(400, 'Jenis laporan tidak valid.');
    const target = typeof body.targetId === 'string' ? body.targetId.slice(0, 80) : '';
    const reason = cleanText(body.reason, 300);
    if (!target || !reason) throw new HttpError(400, 'Isi targetId dan alasan (maks 300 karakter).');
    const r = await db.run('INSERT INTO reports (id, reporter_id, rtype, target_id, reason, status, ts) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING', [uid(), user.id, type, target, reason, 'open', now()]);
    if (!r.changes) throw new HttpError(409, 'Kamu sudah melaporkan ini.');
    return { status: 201, data: { ok: true } };
  });

  add('GET', '/api/mod/reports', true, async ({ user, query }) => {
    need(user, 'Derato');
    const st = query.get('status') || 'open';
    const rows = await db.all('SELECT * FROM reports WHERE status = ? ORDER BY ts DESC LIMIT 100', [st]);
    return { reports: rows.map((r) => ({ id: r.id, reporterId: r.reporter_id, type: r.rtype, targetId: r.target_id, reason: r.reason, status: r.status, ts: r.ts })) };
  });

  add('POST', '/api/mod/reports/:id/resolve', true, async ({ user, params, body }) => {
    need(user, 'Derato');
    const st = body.status === 'dismissed' ? 'dismissed' : 'resolved';
    const r = await db.run('UPDATE reports SET status = ? WHERE id = ? AND status = ?', [st, params.id, 'open']);
    if (!r.changes) throw new HttpError(404, 'Laporan tidak ditemukan atau sudah diputuskan.');
    await audit(db, user.id, 'report-' + st, params.id, '');
    return { ok: true };
  });

  add('POST', '/api/mod/ban', true, async ({ user, body }) => {
    need(user, 'Admin', 'Hanya Admin ke atas yang boleh memblokir.');
    const reason = cleanText(body.reason, 300);
    if (!reason) throw new HttpError(400, 'Alasan wajib diisi.');
    const t = await byPhone(body.phone);
    if (t.id === user.id) throw new HttpError(400, 'Tidak bisa memblokir diri sendiri.');
    if (RANK[t.role] >= rank(user)) throw new HttpError(403, 'Tidak bisa memblokir akun dengan role setara atau lebih tinggi.');
    await db.tx(async (tx) => {
      await tx.run('UPDATE users SET banned = 1, token_ver = token_ver + 1 WHERE id = ?', [t.id]);
      await audit(tx, user.id, 'ban', t.phone, reason);
    });
    return { ok: true };
  });

  add('POST', '/api/mod/unban', true, async ({ user, body }) => {
    need(user, 'Admin');
    const t = await byPhone(body.phone);
    await db.tx(async (tx) => {
      await tx.run('UPDATE users SET banned = 0 WHERE id = ?', [t.id]);
      await audit(tx, user.id, 'unban', t.phone, cleanText(body.reason || 'unban', 300) || 'unban');
    });
    return { ok: true };
  });

  add('GET', '/api/mod/audit', true, async ({ user }) => {
    need(user, 'Admin');
    const rows = await db.all('SELECT * FROM audit ORDER BY ts DESC LIMIT 200');
    return { audit: rows.map((a) => ({ id: a.id, actorId: a.actor_id, action: a.action, target: a.target, reason: a.reason, ts: a.ts })) };
  });

  add('POST', '/api/admin/announcements', true, async ({ user, body }) => {
    need(user, 'Admin');
    const text = cleanText(body.text, 500);
    if (!text) throw new HttpError(400, 'Pengumuman 1 sampai 500 karakter.');
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO announcements (id, text, author_id, ts) VALUES (?, ?, ?, ?)', [uid(), text, user.id, now()]);
      await audit(tx, user.id, 'pengumuman', text.slice(0, 60), '');
    });
    return { status: 201, data: { ok: true } };
  });

  // =================================================================== alat Developer
  add('POST', '/api/dev/role', true, async ({ user, body }) => {
    need(user, 'Developer');
    const role = body.role;
    if (!['User', 'Sport', 'Derato', 'Admin'].includes(role)) throw new HttpError(400, 'Role harus User, Sport, Derato, atau Admin. Developer hanya lewat DEVELOPER_PHONES.');
    const reason = cleanText(body.reason, 300);
    if (!reason) throw new HttpError(400, 'Alasan wajib diisi.');
    const t = await byPhone(body.phone);
    if (t.role === 'Developer') throw new HttpError(403, 'Role Developer tidak bisa diubah dari API.');
    await db.tx(async (tx) => {
      await tx.run('UPDATE users SET role = ? WHERE id = ?', [role, t.id]);
      await audit(tx, user.id, 'set-role', t.phone, role + ': ' + reason);
    });
    return { ok: true };
  });

  add('POST', '/api/dev/grant', true, async ({ user, body }) => {
    need(user, 'Developer');
    const reason = cleanText(body.reason, 300);
    if (!reason) throw new HttpError(400, 'Alasan wajib diisi.');
    const t = await byPhone(body.phone);
    const coins = body.coins === undefined ? 0 : body.coins;
    if (!Number.isInteger(coins) || coins < 0 || coins > 10000000) throw new HttpError(400, 'Koin harus bilangan bulat 0 sampai 10.000.000.');
    if (body.role !== undefined && !['Sport', 'Derato'].includes(body.role)) throw new HttpError(400, 'Role sementara: Sport atau Derato.');
    const days = body.days === undefined ? 7 : body.days;
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'Hari 1 sampai 365.');
    await db.tx(async (tx) => {
      await applyReward(tx, t.id, coins, body.role || '', days, 'Pemberian Developer');
      await audit(tx, user.id, 'grant', t.phone, `${coins} koin, ${body.role || '-'} ${days}h: ${reason}`);
    });
    return { ok: true };
  });

  add('POST', '/api/dev/inbox', true, async ({ user, body }) => {
    need(user, 'Developer');
    const t = await byPhone(body.phone);
    const coins = body.coins === undefined ? 0 : body.coins;
    if (!Number.isInteger(coins) || coins < 0 || coins > 10000000) throw new HttpError(400, 'Koin tidak valid.');
    const role = body.role === undefined ? '' : body.role;
    if (role && !['Sport', 'Derato'].includes(role)) throw new HttpError(400, 'Role hadiah: Sport atau Derato.');
    const days = body.days === undefined ? 7 : body.days;
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'Hari 1 sampai 365.');
    if (!coins && !role) throw new HttpError(400, 'Isi koin atau role.');
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO inbox (id, user_id, coins, role, days, note, claimed, ts) VALUES (?, ?, ?, ?, ?, ?, 0, ?)', [uid(), t.id, coins, role, days, cleanText(body.note || 'Hadiah', 100) || 'Hadiah', now()]);
      await audit(tx, user.id, 'kirim-hadiah', t.phone, `${coins} koin ${role}`);
    });
    return { status: 201, data: { ok: true } };
  });

  add('POST', '/api/dev/redeems', true, async ({ user, body }) => {
    need(user, 'Developer');
    const coins = body.coins === undefined ? 0 : body.coins;
    const quota = body.quota === undefined ? 1 : body.quota;
    const days = body.days === undefined ? 7 : body.days;
    const role = body.role === undefined ? '' : body.role;
    if (!Number.isInteger(coins) || coins < 0 || coins > 10000000) throw new HttpError(400, 'Koin tidak valid.');
    if (!Number.isInteger(quota) || quota < 1 || quota > 100000) throw new HttpError(400, 'Kuota 1 sampai 100000.');
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new HttpError(400, 'Hari 1 sampai 365.');
    if (role && !['Sport', 'Derato'].includes(role)) throw new HttpError(400, 'Role kode: Sport atau Derato.');
    if (!coins && !role) throw new HttpError(400, 'Isi koin atau role.');
    const code = (typeof body.code === 'string' && /^[A-Za-z0-9]{4,32}$/.test(body.code) ? body.code : rand(10)).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
    const expires = Number.isInteger(body.expiresInDays) && body.expiresInDays > 0 ? now() + body.expiresInDays * DAY : 0;
    try {
      await db.tx(async (tx) => {
        await tx.run('INSERT INTO redeems (code, coins, role, days, quota, used, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)', [code, coins, role, days, quota, expires, user.id, now()]);
        await audit(tx, user.id, 'buat-redeem', code, `${coins} koin ${role} kuota ${quota}`);
      });
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, 'Kode sudah ada.');
      throw e;
    }
    return { status: 201, data: { code } };
  });

  add('GET', '/api/dev/redeems', true, async ({ user }) => {
    need(user, 'Developer');
    return { redeems: await db.all('SELECT code, coins, role, days, quota, used, expires_at AS expiresAt FROM redeems ORDER BY created_at DESC LIMIT 200') };
  });

  add('PATCH', '/api/dev/price', true, async ({ user, body }) => {
    need(user, 'Developer');
    const it = BY_KEY.get(String(body.key || ''));
    if (!it) throw new HttpError(404, 'Item tidak ada.');
    if (!Number.isInteger(body.price) || body.price < 0 || body.price > 10000000) throw new HttpError(400, 'Harga tidak valid.');
    await db.tx(async (tx) => {
      await tx.run('INSERT INTO config (ckey, cval) VALUES (?, ?) ON CONFLICT (ckey) DO UPDATE SET cval = excluded.cval', ['price_' + it.key, String(body.price)]);
      await audit(tx, user.id, 'ubah-harga', it.key, String(body.price));
    });
    return { ok: true };
  });

  add('GET', '/api/dev/stats', true, async ({ user }) => {
    need(user, 'Developer');
    const c = async (t) => (await db.get(`SELECT COUNT(*) AS n FROM ${t}`)).n;
    return { users: await c('users'), conversations: await c('conversations'), messages: await c('messages'), channels: await c('channels'), posts: await c('posts'), statuses: await c('statuses'), reports: await c('reports') };
  });
};
