'use strict';

// Arabic durations, written the way a person says them.
//
// Every unit carries its own plural forms, so nothing prints Latin shorthand
// ("31m 15s") or a bare number next to a unit that needs agreement:
//   1  → دقيقة            2  → دقيقتين        3-10 → 3 دقائق        11+ → 31 دقيقة
// The same table covers seconds, hours and days, and the parts join with "و".

const FORMS = {
  second: { one: 'ثانية', two: 'ثانيتين', few: 'ثواني', many: 'ثانية' },
  minute: { one: 'دقيقة', two: 'دقيقتين', few: 'دقائق', many: 'دقيقة' },
  hour: { one: 'ساعة', two: 'ساعتين', few: 'ساعات', many: 'ساعة' },
  day: { one: 'يوم', two: 'يومين', few: 'أيام', many: 'يوم' },
};

// One unit with the right form for its count.
function arabicUnit(count, unit) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  const forms = FORMS[unit];
  if (!forms) return String(n);
  if (n === 0) return '';
  if (n === 1) return forms.one;
  if (n === 2) return forms.two;
  if (n >= 3 && n <= 10) return `${n} ${forms.few}`;
  return `${n} ${forms.many}`;
}

// "31 دقيقة و 15 ثانية", "ساعتين و 3 دقائق", "45 ثانية", "أقل من ثانية".
function arabicDuration(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (total === 0) return 'أقل من ثانية';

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

  return parts.join(' و ');
}

module.exports = { arabicDuration, arabicUnit, FORMS };
