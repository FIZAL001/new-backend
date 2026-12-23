'use strict';
// Server lokal / Termux. Di Vercel dipakai api/index.js.
try {
  process.loadEnvFile('.env'); // Node 22: baca .env bila ada
} catch (_) {}
const http = require('node:http');
const { loadConfig } = require('./src/config');
const { createDb } = require('./src/db');
const { createHandler } = require('./src/app');

const config = loadConfig();
const db = createDb(config);
const handler = createHandler({ db, config });

http.createServer(handler).listen(config.port, () => {
  console.log(`CHAT backend jalan di http://localhost:${config.port}  (db: ${db.kind})`);
  if (!config.jwtSecret) console.log('Catatan: JWT_SECRET kosong, token akan hilang setiap server dimulai ulang.');
});
