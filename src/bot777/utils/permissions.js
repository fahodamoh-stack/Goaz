'use strict';

const { COIN_ADMIN_ROLE_ID } = require('../config');

function isOwner(userId) {
  return Boolean(process.env.OWNER_ID) && String(userId) === String(process.env.OWNER_ID);
}

function isCoinAdmin(member, userId) {
  if (isOwner(userId)) return true;
  if (!member) return false;
  return member.roles?.cache?.has(COIN_ADMIN_ROLE_ID);
}

module.exports = { isOwner, isCoinAdmin };
