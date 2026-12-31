'use strict';

// The ticket type label resolution order: his own Arabic label, then the
// built-in Arabic name for a known key, then whatever he configured, then the key.
const assert = require('assert');
const { typeLabel } = require('../src/tickets/types');

let n = 0;
const check = (name, fn) => { fn(); n += 1; console.log(`ok ${n} - ${name}`); };

const appWith = (ticketOptions) => ({ config: { ticketOptions } });

check('a known key gets its built-in Arabic name', () => {
  assert.strictEqual(typeLabel(appWith({}), 'support'), 'دعم فني');
  assert.strictEqual(typeLabel(appWith({}), 'female_verification'), 'تأكيد البنات');
  assert.strictEqual(typeLabel(appWith({}), 'partner'), 'شراكة');
});

check('his own Arabic label wins over the built-in name', () => {
  const app = appWith({ support: { label: 'مساعدة الأعضاء' } });
  assert.strictEqual(typeLabel(app, 'support'), 'مساعدة الأعضاء');
});

check('an explicit Arabic field wins too', () => {
  const app = appWith({ partner: { labelAr: 'شركاء السيرفر' } });
  assert.strictEqual(typeLabel(app, 'partner'), 'شركاء السيرفر');
});

check('an unknown type falls back to his configured name', () => {
  const app = appWith({ custom_thing: { label: 'Custom Thing' } });
  assert.strictEqual(typeLabel(app, 'custom_thing'), 'Custom Thing');
});

check('a known type never returns an English configured name', () => {
  const app = appWith({ support: { label: 'Support' } });
  assert.strictEqual(typeLabel(app, 'support'), 'دعم فني');
});

console.log(`\n${n} checks passed`);
