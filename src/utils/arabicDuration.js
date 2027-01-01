'use strict';

// Arabic durations, written the way a person says them.
//
// Every unit carries its own plural forms, so nothing prints Latin shorthand
// ("31m 15s") or a bare number next to a unit that needs agreement:
//   1  → دقيقة            2  → دقيقتين        3-10 → 3 دقائق        11+ → 31 دقيقة
// The same table covers seconds, hours and days, and the parts join with "و".

// The bot speaks English; the module keeps its name so every caller and every
// renderer signature stays as it is. Durations read the way a person says them:
// "45 seconds", "1 minute", "2 hours 4 minutes", never "31m 15s".
const FORMS = {
  second: { one: 'second', many: 'seconds' },
  minute: { one: 'minute', many: 'minutes' },
  hour: { one: 'hour', many: 'hours' },
  day: { one: 'day', many: 'days' },
};

// One unit with the right form for its count.
function arabicUnit(count, unit) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const forms = FORMS[unit];
  if (!forms) return String(n);
  if (n === 0) return '';
  return `${n} ${n === 1 ? forms.one : forms.many}`;
}

// "31 minutes 15 seconds", "2 hours 4 minutes", "45 seconds",
// "less than a second".
function arabicDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (total === 0) return 'less than a second';

  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;

  const parts = [
    arabicUnit(days, 'day'),
    arabicUnit(hours, 'hour'),
    arabicUnit(minutes, 'minute'),
    arabicUnit(seconds, 'second'),
  ].filter(Boolean);

  return parts.join(' ');
}

module.exports = { arabicDuration, arabicUnit, FORMS };
