'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { loadConfig } = require('../src/config');
const { createDb } = require('../src/db');
const { createHandler } = require('../src/app');
const arcade = require('../src/arcade');

let server, base, db;
test.before(async () => {
  const config = loadConfig({ JWT_SECRET: 'tes-rahasia', SQLITE_PATH: ':memory:', DEVELOPER_PHONES: '+628111111111', START_COINS: '500' });
  db = createDb(config);
  server = http.createServer(createHandler({ db, config }));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await db.close(); });

async function api(method, path, body, token) {
  const res = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}
async function reg(phone, name) {
  const r = await api('POST', '/api/auth/register', { phone, name, password: 'password12345' });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return r.data.token;
}
let dev, a, b, c, gid, ch, post;

test('daftar akun', async () => {
  dev = await reg('+628111111111', 'Dev'); a = await reg('+628120000011', 'Ani'); b = await reg('+628120000012', 'Budi'); c = await reg('+628120000013', 'Cici');
  const me = await api('GET', '/api/me', null, dev);
  assert.equal((me.data.user || me.data).role, 'Developer');
});
test('grup: buat, kirim pesan, anggota', async () => {
  const r = await api('POST', '/api/groups', { title: 'Geng', phones: ['+628120000012'] }, a);
  assert.equal(r.status, 201);
  gid = r.data.conversation.id;
  assert.equal((await api('GET', '/api/groups/' + gid, null, b)).status, 200);
  assert.equal((await api('GET', '/api/groups/' + gid, null, c)).status, 404);
  const m = await api('POST', `/api/conversations/${gid}/messages`, { text: 'halo grup' }, b);
  assert.equal(m.status, 201);
  const list = await api('GET', '/api/conversations', null, a);
  assert.ok(list.data.conversations.some((x) => x.id === gid));
  assert.equal((await api('POST', `/api/groups/${gid}/members`, { phone: '+628120000013' }, b)).status, 403);
  assert.equal((await api('POST', `/api/groups/${gid}/members`, { phone: '+628120000013' }, a)).status, 200);
});
test('reaksi pesan', async () => {
  const msgs = await api('GET', `/api/conversations/${gid}/messages`, null, a);
  const id = msgs.data.messages[0].id;
  assert.equal((await api('POST', `/api/messages/${id}/react`, { emoji: '👍' }, a)).status, 200);
  assert.equal((await api('POST', `/api/messages/${id}/react`, { emoji: '<' }, a)).status, 400);
});
test('channel: buat, post, hanya pemilik, react', async () => {
  const r = await api('POST', '/api/channels', { name: 'Info' }, a);
  assert.equal(r.status, 201); ch = r.data.channel.id;
  assert.equal((await api('POST', `/api/channels/${ch}/posts`, { text: 'x' }, b)).status, 403);
  const p = await api('POST', `/api/channels/${ch}/posts`, { text: 'Halo semua' }, a);
  assert.equal(p.status, 201); post = p.data.post.id;
  assert.equal((await api('POST', `/api/posts/${post}/react`, { emoji: '🔥' }, b)).data.post.reactions['🔥'], 1);
  assert.equal((await api('POST', `/api/channels/${ch}/verify`, { verified: true }, a)).status, 403);
  assert.equal((await api('POST', `/api/channels/${ch}/verify`, { verified: true }, dev)).data.channel.verified, true);
});
test('status 24 jam', async () => {
  assert.equal((await api('POST', '/api/statuses', { text: 'lagi makan' }, a)).status, 201);
  await api('POST', '/api/conversations', { phone: '+628120000011' }, b);
  const l = await api('GET', '/api/statuses', null, b);
  assert.ok(l.data.statuses.length >= 1);
});
test('dompet: klaim harian sekali sehari', async () => {
  assert.equal((await api('POST', '/api/wallet/claim-daily', null, b)).status, 200);
  assert.equal((await api('POST', '/api/wallet/claim-daily', null, b)).status, 409);
});
test('shop: beli, tidak cukup koin, tidak dobel', async () => {
  const items = (await api('GET', '/api/shop/items', null, c)).data.items;
  assert.equal(items.length, 65);
  const cheap = items.filter((i) => i.kind === 'perk').sort((x, y) => x.price - y.price)[0];
  const r = await api('POST', '/api/shop/buy', { key: cheap.key }, c);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal((await api('POST', '/api/shop/buy', { key: cheap.key }, c)).status, 409);
  const exp = items.sort((x, y) => y.price - x.price)[0];
  assert.equal((await api('POST', '/api/shop/buy', { key: exp.key, newPhone: '+628199999999' }, c)).status, 402);
  assert.equal((await api('POST', '/api/shop/buy', { key: 'tidak-ada' }, c)).status, 404);
});
test('kosmetik wajib dimiliki', async () => {
  assert.equal((await api('PATCH', '/api/me/cosmetics', { frame: 'emas-palsu' }, c)).status, 403);
  assert.equal((await api('PATCH', '/api/me/cosmetics', { nameColor: 'merah' }, c)).status, 400);
});
test('redeem: dev buat, user pakai sekali', async () => {
  assert.equal((await api('POST', '/api/dev/redeems', { code: 'HADIAH1', coins: 100 }, a)).status, 403);
  assert.equal((await api('POST', '/api/dev/redeems', { code: 'HADIAH1', coins: 100, quota: 2 }, dev)).status, 201);
  const before = (await api('GET', '/api/wallet', null, a)).data.coins;
  assert.equal((await api('POST', '/api/redeem', { code: 'hadiah1' }, a)).status, 200);
  assert.equal((await api('GET', '/api/wallet', null, a)).data.coins, before + 100);
  assert.equal((await api('POST', '/api/redeem', { code: 'HADIAH1' }, a)).status, 409);
  assert.equal((await api('POST', '/api/redeem', { code: 'HADIAH1' }, b)).status, 200);
  assert.equal((await api('POST', '/api/redeem', { code: 'HADIAH1' }, c)).status, 404); // kuota habis
});
test('inbox hadiah dari developer', async () => {
  assert.equal((await api('POST', '/api/dev/inbox', { phone: '+628120000012', coins: 50, note: 'tes' }, dev)).status, 201);
  const l = (await api('GET', '/api/inbox', null, b)).data.inbox;
  assert.equal((await api('POST', `/api/inbox/${l[0].id}/claim`, null, b)).status, 200);
  assert.equal((await api('POST', `/api/inbox/${l[0].id}/claim`, null, b)).status, 409);
});
test('role: grant Sport sementara menaikkan role efektif; Developer tak bisa dibuat', async () => {
  assert.equal((await api('POST', '/api/dev/grant', { phone: '+628120000013', role: 'Sport', days: 3, reason: 'tes' }, dev)).status, 200);
  const me = await api('GET', '/api/me', null, c);
  assert.equal((me.data.user || me.data).role, 'Sport');
  assert.equal((await api('POST', '/api/dev/role', { phone: '+628120000013', role: 'Developer', reason: 'x' }, dev)).status, 400);
});
test('arcade: validasi taruhan dan saldo konsisten', async () => {
  assert.equal((await api('POST', '/api/arcade/spin', { game: 'slots', bet: 5 }, a)).status, 400);
  assert.equal((await api('POST', '/api/arcade/spin', { game: 'slots', bet: 1.5 }, a)).status, 400);
  const w0 = (await api('GET', '/api/wallet', null, a)).data.coins;
  const r = await api('POST', '/api/arcade/spin', { game: 'slots', bet: 100 }, a);
  assert.equal(r.status, 200);
  assert.equal(r.data.coins, w0 - 100 + r.data.payout);
});
test('RTP slot sekitar 96%', () => {
  const v = arcade.rtp();
  assert.ok(v > 0.9 && v < 1, 'rtp ' + v);
});
test('laporan, ban, audit', async () => {
  assert.equal((await api('POST', '/api/reports', { type: 'user', targetId: 'x1', reason: 'spam' }, b)).status, 201);
  assert.equal((await api('POST', '/api/reports', { type: 'user', targetId: 'x1', reason: 'spam' }, b)).status, 409);
  assert.equal((await api('GET', '/api/mod/reports', null, b)).status, 403);
  assert.equal((await api('GET', '/api/mod/reports', null, dev)).data.reports.length, 1);
  assert.equal((await api('POST', '/api/mod/ban', { phone: '+628120000012', reason: 'spam' }, a)).status, 403);
  assert.equal((await api('POST', '/api/mod/ban', { phone: '+628120000012', reason: 'spam' }, dev)).status, 200);
  assert.equal((await api('GET', '/api/me', null, b)).status, 401);
  assert.ok((await api('GET', '/api/mod/audit', null, dev)).data.audit.length >= 2);
  assert.equal((await api('POST', '/api/admin/announcements', { text: 'Halo' }, dev)).status, 201);
  assert.equal((await api('GET', '/api/announcements', null, a)).data.announcements.length, 1);
});
