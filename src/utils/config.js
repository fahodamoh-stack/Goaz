'use strict';

const path = require('node:path');

const root = path.resolve(__dirname, '..', '..');
const config = require(path.join(root, 'config.json'));

function resolveAsset(relativePath) {
  if (!relativePath) return null;
  return path.isAbsolute(relativePath) ? relativePath : path.join(root, relativePath);
}

function isIdSet(value) {
  return value && value !== '0' && /^\d{15,25}$/.test(String(value));
}

module.exports = { config, root, resolveAsset, isIdSet };
