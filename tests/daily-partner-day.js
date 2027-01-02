'use strict';

// The daily partner queue rolls over at midnight in Cairo, not UTC. A UTC
// rollover would reset the queue at 2am (winter) or 3am (summer) his time,
// which is the middle of the night for the people posting links.
const { test, eq, assert, run } = require('./helpers/harness');
const { dayKey, ROLLOVER_TIMEZONE } = require('../src/systems/dailyPartner');

test('daily partner: the rollover day is the Cairo calendar day', () => {
  eq(ROLLOVER_TIMEZONE, 'Africa/Cairo', 'the rollover timezone is pinned');

  // Winter: Cairo is UTC+2, so midnight local is 22:00 UTC.
  eq(dayKey(new Date('2027-01-01T21:59:59Z')), '2027-01-01', 'one second before Cairo midnight');
  eq(dayKey(new Date('2027-01-01T22:00:00Z')), '2027-01-02', 'Cairo midnight starts the new day');
  eq(dayKey(new Date('2027-01-01T23:30:00Z')), '2027-01-02', 'still the same Cairo day late at night');

  // Summer: Cairo is UTC+3, so the boundary moves to 21:00 UTC.
  eq(dayKey(new Date('2027-07-01T20:59:59Z')), '2027-07-01', 'one second before Cairo midnight in summer');
  eq(dayKey(new Date('2027-07-01T21:00:00Z')), '2027-07-02', 'summer midnight starts the new day');
});

test('daily partner: the UTC date is not the queue date', () => {
  const late = new Date('2027-01-01T22:30:00Z');
  eq(late.toISOString().slice(0, 10), '2027-01-01', 'UTC still says the old date');
  eq(dayKey(late), '2027-01-02', 'the queue already rolled over in Cairo');
});

test('daily partner: a timestamp and a Date give the same key', () => {
  const at = Date.parse('2027-03-15T22:05:00Z');
  eq(dayKey(at), dayKey(new Date(at)), 'numbers and Dates agree');
  eq(dayKey(at), '2027-03-16', 'and land on the Cairo day');
  assert(/^\d{4}-\d{2}-\d{2}$/.test(dayKey()), 'the key keeps the YYYY-MM-DD shape');
});

run('daily partner day key');
