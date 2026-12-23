'use strict';
/**
 * Lapisan database tipis. Satu API untuk dua mesin:
 *  - SQLite bawaan Node (node:sqlite) untuk lokal / Termux
 *  - Postgres (paket "pg") untuk produksi, mis. di Vercel
 * Tulis SQL dengan placeholder "?" dan fitur yang portabel.
 */

function toPg(sql) {
  let i = 0;
  return sql.replace(/\?/g, () => '$' + ++i);
}

function createSqlite(file) {
  const { DatabaseSync } = require('node:sqlite');
  const d = new DatabaseSync(file);
  d.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  let chain = Promise.resolve();
  const lock = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  const raw = {
    all: (sql, p = []) => d.prepare(sql).all(...p).map((r) => ({ ...r })),
    get: (sql, p = []) => {
      const r = d.prepare(sql).get(...p);
      return r ? { ...r } : null;
    },
    run: (sql, p = []) => {
      const r = d.prepare(sql).run(...p);
      return { changes: Number(r.changes) };
    },
  };
  return {
    kind: 'sqlite',
    all: (sql, p) => lock(async () => raw.all(sql, p)),
    get: (sql, p) => lock(async () => raw.get(sql, p)),
    run: (sql, p) => lock(async () => raw.run(sql, p)),
    exec: (sql) => lock(async () => d.exec(sql)),
    tx: (fn) =>
      lock(async () => {
        d.exec('BEGIN IMMEDIATE');
        try {
          const r = await fn({
            all: async (s, p) => raw.all(s, p),
            get: async (s, p) => raw.get(s, p),
            run: async (s, p) => raw.run(s, p),
          });
          d.exec('COMMIT');
          return r;
        } catch (e) {
          try {
            d.exec('ROLLBACK');
          } catch (_) {}
          throw e;
        }
      }),
    close: async () => d.close(),
  };
}

function createPostgres(url) {
  const pg = require('pg');
  pg.types.setTypeParser(20, (v) => parseInt(v, 10)); // BIGINT -> number
  const pool = new pg.Pool({
    connectionString: url,
    max: 3,
    idleTimeoutMillis: 10000,
    ssl: /localhost|127\.0\.0\.1/.test(url) ? false : { rejectUnauthorized: false },
  });
  const q = async (c, sql, p) => (await c.query(toPg(sql), p || [])).rows;
  return {
    kind: 'postgres',
    all: (sql, p) => q(pool, sql, p),
    get: async (sql, p) => (await q(pool, sql, p))[0] || null,
    run: async (sql, p) => ({ changes: (await pool.query(toPg(sql), p || [])).rowCount }),
    exec: async (sql) => {
      await pool.query(sql);
    },
    tx: async (fn) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const r = await fn({
          all: (s, p) => q(c, s, p),
          get: async (s, p) => (await q(c, s, p))[0] || null,
          run: async (s, p) => ({ changes: (await c.query(toPg(s), p || [])).rowCount }),
        });
        await c.query('COMMIT');
        return r;
      } catch (e) {
        try {
          await c.query('ROLLBACK');
        } catch (_) {}
        throw e;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

function createDb(config) {
  if (config.databaseUrl) return createPostgres(config.databaseUrl);
  return createSqlite(config.sqlitePath || 'data/chat.db');
}

function isUniqueViolation(e) {
  return !!e && (e.code === '23505' || /UNIQUE constraint failed/i.test(String(e.message)));
}

module.exports = { createDb, isUniqueViolation };
