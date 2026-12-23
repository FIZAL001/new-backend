'use strict';

function loadConfig(env = process.env) {
  const startCoins = parseInt(env.START_COINS || '500', 10);
  return {
    isProduction: env.NODE_ENV === 'production' || !!env.VERCEL,
    jwtSecret: env.JWT_SECRET || '',
    databaseUrl: env.DATABASE_URL || '',
    sqlitePath: env.SQLITE_PATH || 'data/chat.db',
    developerPhones: env.DEVELOPER_PHONES || '',
    startCoins: Number.isFinite(startCoins) && startCoins >= 0 ? startCoins : 500,
    port: parseInt(env.PORT || '3000', 10),
  };
}

module.exports = { loadConfig };
