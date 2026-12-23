'use strict';
const crypto = require('node:crypto');

// Slot 3 gulungan, diputuskan di server. Bobot sumbu dan pembayaran tetap di sini.
const SYMBOLS = ['🍒', '🍋', '🔔', '🍀', '💎', '7️⃣'];
const WEIGHTS = [30, 25, 20, 12, 8, 5];
const TRIPLE = [5, 8, 14, 28, 55, 140];
const TOTAL = WEIGHTS.reduce((a, b) => a + b, 0);

function pick() {
  let r = crypto.randomInt(TOTAL);
  for (let i = 0; i < WEIGHTS.length; i++) {
    if (r < WEIGHTS[i]) return i;
    r -= WEIGHTS[i];
  }
  return 0;
}

/** Pengali pembayaran untuk tiga indeks simbol. */
function multiplier(r) {
  if (r[0] === r[1] && r[1] === r[2]) return TRIPLE[r[0]];
  const cherries = r.filter((x) => x === 0).length;
  if (cherries === 2) return 2;
  const pair = r[0] === r[1] || r[1] === r[2] || r[0] === r[2];
  return pair ? 0.4 : 0;
}

function spin() {
  const r = [pick(), pick(), pick()];
  return { reels: r.map((i) => SYMBOLS[i]), mult: multiplier(r) };
}

/** RTP teoretis (enumerasi penuh). */
function rtp() {
  let e = 0;
  for (let a = 0; a < 6; a++)
    for (let b = 0; b < 6; b++)
      for (let c = 0; c < 6; c++) e += (WEIGHTS[a] * WEIGHTS[b] * WEIGHTS[c] / TOTAL ** 3) * multiplier([a, b, c]);
  return e;
}

module.exports = { spin, rtp, SYMBOLS };
