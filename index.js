'use strict';
// Satu fungsi Vercel untuk semua rute /api/* (lihat vercel.json).
const { loadConfig } = require('../src/config');
const { createDb } = require('../src/db');
const { createHandler } = require('../src/app');

let handler;

module.exports = (req, res) => {
  if (!handler) {
    const config = loadConfig();
    handler = createHandler({ db: createDb(config), config });
  }
  return handler(req, res);
};
