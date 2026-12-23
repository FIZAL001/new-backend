'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { loadConfig } = require('../src/config');
const { createDb } = require('../src/db');
const { createHandler } = require('../src/app');

let server, base, db;

test.before(async () => {
  const config = loadConfig({ JWT_SECRET: 'tes-rahasia', SQLITE_PATH: ':memory:', DEVELOPER_PHONES: '+628111111111', START_COINS: '500' });
  db = createDb(config);
  server = http.createServer(createHandler({ db, config }));
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  server.close();
  await db.close();
});

async function api(method, path, body, token) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {}
  return { status: res.status, data };
}

const A = { phone: '+62 812-0000-0001', name: 'Alfa', password: 'passwordAlfa1' };
const B = { phone: '+628120000002', name: 'Bravo', password: 'passwordBravo1' };
let ta, tb, convId, m1;

test('health', async () => {
  const r = await api('GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
});

test('alamat utama menjawab status', async () => {
  const r = await api('GET', '/');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
});

test('daftar: validasi', async () => {
  assert.equal((await api('POST', '/api/auth/register', { ...A, phone: '0812' })).status, 400);
  assert.equal((await api('POST', '/api/auth/register', { ...A, password: 'pendek' })).status, 400);
  assert.equal((await api('POST', '/api/auth/register', { ...A, name: '   ' })).status, 400);
});

test('daftar: sukses, nomor dinormalkan, koin awal, bukan Developer', async () => {
  const r = await api('POST', '/api/auth/register', A);
  assert.equal(r.status, 201);
  assert.equal(r.data.user.phone, '+6281200000001');
  assert.equal(r.data.user.coins, 500);
  assert.equal(r.data.user.role, 'User');
  assert.ok(!('pass_hash' in r.data.user));
  ta = r.data.token;
  const rb = await api('POST', '/api/auth/register', B);
  assert.equal(rb.status, 201);
  tb = rb.data.token;
});

test('daftar: nomor ganda ditolak', async () => {
  assert.equal((await api('POST', '/api/auth/register', A)).status, 409);
});

test('nomor di DEVELOPER_PHONES otomatis Developer', async () => {
  const r = await api('POST', '/api/auth/register', { phone: '+628111111111', name: 'Owner', password: 'passwordOwner1' });
  assert.equal(r.data.user.role, 'Developer');
});

test('login: sukses dan gagal', async () => {
  const ok = await api('POST', '/api/auth/login', { phone: A.phone, password: A.password });
  assert.equal(ok.status, 200);
  assert.ok(ok.data.token);
  const bad = await api('POST', '/api/auth/login', { phone: A.phone, password: 'salah-salah' });
  assert.equal(bad.status, 401);
  const unk = await api('POST', '/api/auth/login', { phone: '+628199999999', password: 'apapun123' });
  assert.equal(unk.status, 401);
  assert.equal(bad.data.error, unk.data.error); // tidak membocorkan nomor terdaftar atau tidak
});

test('login: dikunci setelah 5 gagal', async () => {
  const p = '+628120000003';
  await api('POST', '/api/auth/register', { phone: p, name: 'Charlie', password: 'passwordCharlie1' });
  for (let i = 0; i < 5; i++) assert.equal((await api('POST', '/api/auth/login', { phone: p, password: 'salah-salah' + i })).status, 401);
  const locked = await api('POST', '/api/auth/login', { phone: p, password: 'passwordCharlie1' });
  assert.equal(locked.status, 429);
});

test('butuh token', async () => {
  assert.equal((await api('GET', '/api/me')).status, 401);
  assert.equal((await api('GET', '/api/me', null, 'abc.def.ghi')).status, 401);
  const tampered = ta.slice(0, -2) + (ta.endsWith('AA') ? 'BB' : 'AA');
  assert.equal((await api('GET', '/api/me', null, tampered)).status, 401);
});

test('profil: lihat dan ubah, role tidak bisa diubah', async () => {
  const me = await api('GET', '/api/me', null, ta);
  assert.equal(me.data.user.name, 'Alfa');
  const up = await api('PATCH', '/api/me', { name: 'Alfa Baru', bio: 'halo', role: 'Developer', coins: 999999 }, ta);
  assert.equal(up.status, 200);
  assert.equal(up.data.user.name, 'Alfa Baru');
  assert.equal(up.data.user.role, 'User');
  assert.equal(up.data.user.coins, 500);
  assert.equal((await api('PATCH', '/api/me', { name: '' }, ta)).status, 400);
  assert.equal((await api('PATCH', '/api/me', {}, ta)).status, 400);
});

test('lookup nomor', async () => {
  const r = await api('GET', '/api/users/lookup?phone=%2B628120000002', null, ta);
  assert.equal(r.status, 200);
  assert.equal(r.data.user.name, 'Bravo');
  assert.ok(!('coins' in r.data.user));
  assert.equal((await api('GET', '/api/users/lookup?phone=%2B628177777777', null, ta)).status, 404);
  assert.equal((await api('GET', '/api/users/lookup?phone=abc', null, ta)).status, 400);
});

test('buat percakapan pribadi (idempoten, tidak dengan diri sendiri)', async () => {
  const r = await api('POST', '/api/conversations', { phone: B.phone }, ta);
  assert.equal(r.status, 201);
  convId = r.data.conversation.id;
  assert.equal(r.data.conversation.peer.name, 'Bravo');
  const again = await api('POST', '/api/conversations', { phone: A.phone }, tb);
  assert.equal(again.status, 200);
  assert.equal(again.data.conversation.id, convId);
  assert.equal((await api('POST', '/api/conversations', { phone: A.phone }, ta)).status, 400);
});

test('kirim pesan, unread, tandai dibaca', async () => {
  const s = await api('POST', `/api/conversations/${convId}/messages`, { text: 'Halo Bravo' }, ta);
  assert.equal(s.status, 201);
  m1 = s.data.message;
  assert.equal(m1.senderId.length > 10, true);
  await api('POST', `/api/conversations/${convId}/messages`, { text: 'Apa kabar?', replyTo: m1.id }, ta);

  const listB = await api('GET', '/api/conversations', null, tb);
  assert.equal(listB.data.conversations[0].unread, 2);
  assert.equal(listB.data.conversations[0].lastText, 'Apa kabar?');
  const listA = await api('GET', '/api/conversations', null, ta);
  assert.equal(listA.data.conversations[0].unread, 0);

  const msgs = await api('GET', `/api/conversations/${convId}/messages`, null, tb);
  assert.equal(msgs.data.messages.length, 2);
  assert.equal(msgs.data.messages[0].text, 'Halo Bravo');
  assert.equal(msgs.data.messages[1].replyTo, m1.id);

  await api('POST', `/api/conversations/${convId}/read`, null, tb);
  const after = await api('GET', '/api/conversations', null, tb);
  assert.equal(after.data.conversations[0].unread, 0);
  const forA = await api('GET', `/api/conversations/${convId}/messages`, null, ta);
  assert.ok(forA.data.peerLastRead > 0);
});

test('polling since: hanya pesan baru, tanpa kehilangan', async () => {
  const first = await api('GET', `/api/conversations/${convId}/messages`, null, tb);
  const last = first.data.messages[first.data.messages.length - 1];
  await api('POST', `/api/conversations/${convId}/messages`, { text: 'Pesan ketiga' }, ta);
  const poll = await api('GET', `/api/conversations/${convId}/messages?since=${last.ts}`, null, tb);
  assert.ok(poll.data.messages.some((m) => m.text === 'Pesan ketiga'));
});

test('orang luar tidak bisa baca atau kirim', async () => {
  const r = await api('POST', '/api/auth/register', { phone: '+628120000009', name: 'Intruder', password: 'passwordIntruder1' });
  const ti = r.data.token;
  assert.equal((await api('GET', `/api/conversations/${convId}/messages`, null, ti)).status, 404);
  assert.equal((await api('POST', `/api/conversations/${convId}/messages`, { text: 'hai' }, ti)).status, 404);
  assert.equal((await api('PATCH', `/api/messages/${m1.id}`, { text: 'x' }, ti)).status, 404);
  assert.equal((await api('DELETE', `/api/messages/${m1.id}`, null, ti)).status, 404);
});

test('pesan: validasi', async () => {
  assert.equal((await api('POST', `/api/conversations/${convId}/messages`, { text: '   ' }, ta)).status, 400);
  assert.equal((await api('POST', `/api/conversations/${convId}/messages`, { text: 'x'.repeat(4001) }, ta)).status, 400);
  assert.equal((await api('POST', `/api/conversations/${convId}/messages`, { text: 'a', replyTo: 'tidak-ada' }, ta)).status, 400);
});

test('edit dan hapus: hanya pengirim', async () => {
  assert.equal((await api('PATCH', `/api/messages/${m1.id}`, { text: 'diedit lawan' }, tb)).status, 403);
  const ed = await api('PATCH', `/api/messages/${m1.id}`, { text: 'Halo Bravo (edit)' }, ta);
  assert.equal(ed.status, 200);
  assert.ok(ed.data.message.editedTs > 0);
  assert.equal((await api('DELETE', `/api/messages/${m1.id}`, null, tb)).status, 403);
  assert.equal((await api('DELETE', `/api/messages/${m1.id}`, null, ta)).status, 200);
  const msgs = await api('GET', `/api/conversations/${convId}/messages`, null, tb);
  const del = msgs.data.messages.find((m) => m.id === m1.id);
  assert.equal(del.deleted, true);
  assert.equal(del.text, '');
});

test('ganti password mencabut token lama', async () => {
  const r = await api('POST', '/api/me/password', { oldPassword: 'salah-salah', newPassword: 'passwordBaru123' }, tb);
  assert.equal(r.status, 403);
  const ok = await api('POST', '/api/me/password', { oldPassword: B.password, newPassword: 'passwordBaru123' }, tb);
  assert.equal(ok.status, 200);
  assert.equal((await api('GET', '/api/me', null, tb)).status, 401);
  assert.equal((await api('GET', '/api/me', null, ok.data.token)).status, 200);
  assert.equal((await api('POST', '/api/auth/login', { phone: B.phone, password: 'passwordBaru123' })).status, 200);
});

test('akun diblokir tidak bisa memakai token', async () => {
  await db.run("UPDATE users SET banned = 1 WHERE phone = '+628120000009'");
  const l = await api('POST', '/api/auth/login', { phone: '+628120000009', password: 'passwordIntruder1' });
  assert.equal(l.status, 403);
});

test('rute tak dikenal dan metode salah', async () => {
  assert.equal((await api('GET', '/api/tidak-ada', null, ta)).status, 404);
  assert.equal((await api('DELETE', '/api/me', null, ta)).status, 405);
});

test('JSON rusak ditolak', async () => {
  const res = await fetch(base + '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{rusak' });
  assert.equal(res.status, 400);
});
