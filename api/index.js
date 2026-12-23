'use strict';

const { loadConfig } = require('../src/config');
const { createDb } = require('../src/db');
const { createHandler } = require('../src/app');

let handler;

module.exports = (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const originalPath = url.searchParams.get('__originalPath');

  if (originalPath) {
    url.searchParams.delete('__originalPath');
    req.url = originalPath + url.search;
  }

  if (!handler) {
    const config = loadConfig();
    handler = createHandler({
      db: createDb(config),
      config
    });
  }

  return handler(req, res);
};
