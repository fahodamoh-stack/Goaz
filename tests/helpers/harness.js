'use strict';

// Minimal async test harness (no external test framework).
const tests = [];
let current = null;

function test(name, fn) {
  tests.push({ name, fn });
}

function assert(cond, message) {
  if (!cond) throw new Error(message || 'assertion failed');
}

function eq(actual, expected, message) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${message || 'not equal'}: expected ${e}, got ${a}`);
}

async function run(title) {
  let passed = 0;
  const failures = [];
  for (const t of tests) {
    current = t;
    try {
      await Promise.race([
        t.fn(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('test timed out after 60s')), 60000).unref()),
      ]);
      passed += 1;
      console.log(`  ok   ${t.name}`);
    } catch (err) {
      failures.push({ name: t.name, err });
      console.log(
        `  FAIL ${t.name}\n       ${err.stack ? err.stack.split('\n').slice(0, 4).join('\n       ') : err.message}`,
      );
    }
  }
  console.log(`\n${title}: ${passed}/${tests.length} passed${failures.length ? `, ${failures.length} failed` : ''}`);
  process.exit(failures.length ? 1 : 0);
}

module.exports = {
  test,
  assert,
  eq,
  run,
  get current() {
    return current;
  },
};
