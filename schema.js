'use strict';

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    phone TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    country TEXT NOT NULL DEFAULT 'ID',
    lang TEXT NOT NULL DEFAULT 'id',
    role TEXT NOT NULL DEFAULT 'User',
    pass_salt TEXT NOT NULL,
    pass_hash TEXT NOT NULL,
    coins BIGINT NOT NULL DEFAULT 0,
    banned INTEGER NOT NULL DEFAULT 0,
    token_ver INTEGER NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    user_a TEXT NOT NULL,
    user_b TEXT NOT NULL,
    last_text TEXT NOT NULL DEFAULT '',
    last_ts BIGINT NOT NULL DEFAULT 0,
    created_at BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_conv_a ON conversations(user_a)`,
  `CREATE INDEX IF NOT EXISTS idx_conv_b ON conversations(user_b)`,
  `CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conv_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    text TEXT NOT NULL,
    reply_to TEXT,
    ts BIGINT NOT NULL,
    edited_ts BIGINT NOT NULL DEFAULT 0,
    deleted INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS idx_msg_conv_ts ON messages(conv_id, ts)`,
  `CREATE TABLE IF NOT EXISTS reads (
    conv_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    last_read_ts BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (conv_id, user_id)
  )`,
  `CREATE TABLE IF NOT EXISTS login_fail (
    phone TEXT NOT NULL,
    ts BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_login_fail ON login_fail(phone, ts)`,
  `CREATE TABLE IF NOT EXISTS txns (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    amount BIGINT NOT NULL,
    descr TEXT NOT NULL,
    ts BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_txn_user ON txns(user_id, ts)`,
  `CREATE TABLE IF NOT EXISTS conv_members (conv_id TEXT NOT NULL, user_id TEXT NOT NULL, mrole TEXT NOT NULL DEFAULT 'member', joined_at BIGINT NOT NULL, PRIMARY KEY (conv_id, user_id))`,
  `CREATE INDEX IF NOT EXISTS idx_cm_user ON conv_members(user_id)`,
  `CREATE TABLE IF NOT EXISTS groups_info (conv_id TEXT PRIMARY KEY, title TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '', invite TEXT NOT NULL UNIQUE, created_by TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS msg_reactions (message_id TEXT NOT NULL, user_id TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY (message_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS channels (id TEXT PRIMARY KEY, name TEXT NOT NULL, descr TEXT NOT NULL DEFAULT '', owner_id TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, official INTEGER NOT NULL DEFAULT 0, invite TEXT NOT NULL UNIQUE, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS channel_follows (channel_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY (channel_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, channel_id TEXT NOT NULL, author_id TEXT NOT NULL, text TEXT NOT NULL, ts BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_posts_ch ON posts(channel_id, ts)`,
  `CREATE TABLE IF NOT EXISTS post_reactions (post_id TEXT NOT NULL, user_id TEXT NOT NULL, emoji TEXT NOT NULL, PRIMARY KEY (post_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS statuses (id TEXT PRIMARY KEY, author_id TEXT NOT NULL, text TEXT NOT NULL, bg TEXT NOT NULL DEFAULT '', ts BIGINT NOT NULL, expires_at BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_status_exp ON statuses(expires_at)`,
  `CREATE TABLE IF NOT EXISTS status_views (status_id TEXT NOT NULL, user_id TEXT NOT NULL, ts BIGINT NOT NULL, PRIMARY KEY (status_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS perks (user_id TEXT NOT NULL, pkey TEXT NOT NULL, until BIGINT NOT NULL DEFAULT 0, PRIMARY KEY (user_id, pkey))`,
  `CREATE TABLE IF NOT EXISTS cosmetics (user_id TEXT PRIMARY KEY, bubble TEXT NOT NULL DEFAULT '', wall TEXT NOT NULL DEFAULT '', name_color TEXT NOT NULL DEFAULT '', frame TEXT NOT NULL DEFAULT '', prof_bg TEXT NOT NULL DEFAULT '', badge TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS claims (user_id TEXT NOT NULL, kind TEXT NOT NULL, day BIGINT NOT NULL, PRIMARY KEY (user_id, kind, day))`,
  `CREATE TABLE IF NOT EXISTS redeems (code TEXT PRIMARY KEY, coins BIGINT NOT NULL DEFAULT 0, role TEXT NOT NULL DEFAULT '', days INTEGER NOT NULL DEFAULT 0, quota INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, expires_at BIGINT NOT NULL DEFAULT 0, created_by TEXT NOT NULL, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS redeem_uses (code TEXT NOT NULL, user_id TEXT NOT NULL, ts BIGINT NOT NULL, PRIMARY KEY (code, user_id))`,
  `CREATE TABLE IF NOT EXISTS inbox (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, coins BIGINT NOT NULL DEFAULT 0, role TEXT NOT NULL DEFAULT '', days INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', claimed INTEGER NOT NULL DEFAULT 0, ts BIGINT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS idx_inbox_user ON inbox(user_id, ts)`,
  `CREATE TABLE IF NOT EXISTS announcements (id TEXT PRIMARY KEY, text TEXT NOT NULL, author_id TEXT NOT NULL, ts BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS reports (id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL, rtype TEXT NOT NULL, target_id TEXT NOT NULL, reason TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', ts BIGINT NOT NULL, UNIQUE (reporter_id, rtype, target_id))`,
  `CREATE TABLE IF NOT EXISTS audit (id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, reason TEXT NOT NULL, ts BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS config (ckey TEXT PRIMARY KEY, cval TEXT NOT NULL)`,
];

async function ensureSchema(db) {
  for (const s of STATEMENTS) await db.exec(s);
}

module.exports = { ensureSchema };
