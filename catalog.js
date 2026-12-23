'use strict';
/** Katalog CHAT Shop (harga bisa diubah lewat tabel config: kunci "price_<key>"). */

const BUBBLES = ['b_lav', 'b_peach', 'b_aqua', 'b_lime', 'b_coral', 'b_gold', 'b_mocha', 'b_slate', 'b_hot', 'b_teal'];
const WALLS = ['w_lilac', 'w_peach', 'w_ocean', 'w_sand', 'w_ice', 'w_forest', 'w_graphite', 'w_sunset'];
const FRAMES = ['purple', 'orange', 'red', 'cyan', 'lime', 'white'];
const PROFBGS = ['ffe0b2', 'e1bee7', 'b2ebf2', 'dcedc8', 'ffcdd2', 'cfd8dc'];
const NAMECOLORS = ['e0518f', '19b5c9', 'e0a100', '7bc742', 'c2185b', '00897B'.toLowerCase()];
const BADGEPACKS = ['animals', 'food', 'sport', 'nature', 'cool'];
const STICKERPACKS = ['cat', 'food', 'music', 'green', 'face'];
const BUNDLE = ['bubble', 'wall', 'namecolor', 'frame', 'profbg', 'statuscolor', 'emoji', 'sticker', 'biggroup'];

// jenis: perk (permanen) | boost (berwaktu, kunci perk) | sport (role sementara) | badge | number | bundle
const ITEMS = [
  { key: 'bubble', name: 'Paket Gelembung Premium', price: 600, kind: 'perk' },
  { key: 'wall', name: 'Paket Wallpaper Premium', price: 600, kind: 'perk' },
  { key: 'namecolor', name: 'Warna Nama', price: 500, kind: 'perk' },
  { key: 'frame', name: 'Bingkai Avatar', price: 700, kind: 'perk' },
  { key: 'profbg', name: 'Latar Profil', price: 700, kind: 'perk' },
  { key: 'statuscolor', name: 'Desain Status Premium', price: 400, kind: 'perk' },
  { key: 'emoji', name: 'Emoji dan Stiker Premium', price: 500, kind: 'perk' },
  { key: 'sticker', name: 'Sticker Maker', price: 500, kind: 'perk' },
  { key: 'biggroup', name: 'Grup Besar (200 anggota)', price: 900, kind: 'perk' },
  { key: 'boostdaily', name: 'Booster Koin Harian x2 (7 hari)', price: 400, kind: 'boost', days: 7, perk: 'boostdaily' },
  { key: 'boostmission', name: 'Booster Misi x2 (7 hari)', price: 300, kind: 'boost', days: 7, perk: 'boostmission' },
  { key: 'badge', name: 'Lencana Profil', price: 300, kind: 'perk' },
  { key: 'number', name: 'Ganti Nomor ID', price: 2000, kind: 'number' },
  { key: 'sportmini', name: 'Sport 7 Hari', price: 450, kind: 'sport', days: 7 },
  { key: 'bundle', name: 'Paket Kosmetik Lengkap', price: 3500, kind: 'bundle' },
];
for (const b of BUBBLES) ITEMS.push({ key: 'bubble_' + b, name: 'Gelembung ' + b, price: 150, kind: 'perk' });
for (const w of WALLS) ITEMS.push({ key: 'wall_' + w, name: 'Wallpaper ' + w, price: 200, kind: 'perk' });
for (const f of FRAMES) ITEMS.push({ key: 'frame_' + f, name: 'Bingkai ' + f, price: 250, kind: 'perk' });
for (const c of PROFBGS) ITEMS.push({ key: 'profbg_' + c, name: 'Latar Profil #' + c, price: 250, kind: 'perk' });
for (const c of NAMECOLORS) ITEMS.push({ key: 'namecolor_' + c, name: 'Warna Nama #' + c, price: 200, kind: 'perk' });
for (const p of BADGEPACKS) ITEMS.push({ key: 'badgepack_' + p, name: 'Paket Lencana ' + p, price: 300, kind: 'perk' });
for (const p of STICKERPACKS) ITEMS.push({ key: 'stickerpack_' + p, name: 'Paket Stiker ' + p, price: 350, kind: 'perk' });
ITEMS.push({ key: 'boostdaily30', name: 'Booster Koin Harian 30 Hari', price: 1200, kind: 'boost', days: 30, perk: 'boostdaily' });
ITEMS.push({ key: 'boostmission30', name: 'Booster Misi 30 Hari', price: 900, kind: 'boost', days: 30, perk: 'boostmission' });
ITEMS.push({ key: 'sport3', name: 'Sport 3 Hari', price: 200, kind: 'sport', days: 3 });
ITEMS.push({ key: 'sport14', name: 'Sport 14 Hari', price: 800, kind: 'sport', days: 14 });

const BY_KEY = new Map(ITEMS.map((i) => [i.key, i]));

// aturan kosmetik: nilai gratis, nilai paket dasar, dan nilai satuan
const COSMETIC = {
  bubble: { free: ['', 'wa', 'red', 'yellow', 'blue', 'green'], base: ['pink', 'orange', 'purple'], basePerk: 'bubble', extra: BUBBLES, extraPrefix: 'bubble_' },
  wall: { free: ['', 'cream', 'mint'], base: ['night', 'rose', 'sky'], basePerk: 'wall', extra: WALLS, extraPrefix: 'wall_' },
  frame: { free: [''], base: ['gold', 'blue', 'green', 'pink'], basePerk: 'frame', extra: FRAMES, extraPrefix: 'frame_' },
};
const HEX_BASE = {
  nameColor: { base: ['b91f1c', '2864f0', '269b43', '8e5bd8'.replace('d8', 'e8'), 'ff8a3d'], basePerk: 'namecolor', extra: NAMECOLORS, extraPrefix: 'namecolor_' },
  profBg: { base: ['fff3c4', 'd4f0dc', 'cfe3ff', 'f6d4dc'], basePerk: 'profbg', extra: PROFBGS, extraPrefix: 'profbg_' },
};

module.exports = { ITEMS, BY_KEY, BUNDLE, COSMETIC, HEX_BASE };
