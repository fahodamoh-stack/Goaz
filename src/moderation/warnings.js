'use strict';

const { db } = require('../database/store');

function all(userId) {
  return db.collection('warnings')[userId] || [];
}

function save(userId, list) {
  db.collection('warnings')[userId] = list;
  db.scheduleSave();
}

function add(userId, reason, moderatorId) {
  const list = all(userId);
  const entry = {
    number: list.length ? list[list.length - 1].number + 1 : 1,
    reason: reason || 'No reason provided',
    moderatorId,
    at: Date.now(),
  };
  list.push(entry);
  save(userId, list);
  return entry;
}

function remove(userId, number) {
  const list = all(userId);
  const index = list.findIndex((w) => w.number === number);
  if (index === -1) return null;
  const [removed] = list.splice(index, 1);
  save(userId, list);
  return removed;
}

function clear(userId) {
  const count = all(userId).length;
  save(userId, []);
  return count;
}

module.exports = { all, add, remove, clear };
