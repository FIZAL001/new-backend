'use strict';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const PHONE_RE = /^\+[1-9]\d{7,14}$/;

/** Menormalkan nomor ke E.164. Mengembalikan null bila tidak valid. */
function normalizePhone(input) {
  if (typeof input !== 'string') return null;
  let s = input.replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  return PHONE_RE.test(s) ? s : null;
}

function cleanText(s, max) {
  if (typeof s !== 'string') return null;
  // buang karakter kontrol kecuali baris baru dan tab
  const t = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  if (t.length === 0 || t.length > max) return null;
  return t;
}

function now() {
  return Date.now();
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(body);
}

const MAX_BODY = 100 * 1024;

async function readBody(req) {
  // Vercel kadang sudah mem-parse body
  if (req.body !== undefined && req.body !== null) {
    if (Buffer.isBuffer(req.body)) return parseJson(req.body.toString('utf8'));
    if (typeof req.body === 'string') return parseJson(req.body);
    if (typeof req.body === 'object') return req.body;
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Isi permintaan terlalu besar.');
    chunks.push(c);
  }
  return parseJson(Buffer.concat(chunks).toString('utf8'));
}

function parseJson(text) {
  if (!text || !text.trim()) return {};
  try {
    const v = JSON.parse(text);
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('bukan objek');
    return v;
  } catch (e) {
    throw new HttpError(400, 'Isi permintaan bukan JSON yang valid.');
  }
}

/** Pembatas laju sederhana di memori (per instance; hanya pengaman tambahan). */
function makeLimiter() {
  const hits = new Map();
  return function limit(key, max, windowMs) {
    const t = Date.now();
    const arr = (hits.get(key) || []).filter((x) => t - x < windowMs);
    if (arr.length >= max) {
      hits.set(key, arr);
      return false;
    }
    arr.push(t);
    hits.set(key, arr);
    if (hits.size > 5000) {
      for (const [k, v] of hits) if (!v.length || t - v[v.length - 1] > windowMs) hits.delete(k);
    }
    return true;
  };
}

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  if (typeof xf === 'string' && xf) return xf.split(',')[0].trim();
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

module.exports = { HttpError, normalizePhone, cleanText, now, sendJson, readBody, makeLimiter, clientIp };
