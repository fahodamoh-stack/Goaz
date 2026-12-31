'use strict';

// One timestamp format for every card: day/month/year then 24-hour clock, no
// AM/PM and no Latin month names, so no surface can reintroduce an English time.
const TIME_ZONE = 'Africa/Cairo';

const stampFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function formatStamp(value) {
  const ms = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(ms)) return 'مش متظبط';
  const parts = stampFormat.formatToParts(new Date(ms)).reduce((acc, p) => {
    acc[p.type] = p.value;
    return acc;
  }, {});
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `${parts.day}/${parts.month}/${parts.year} ${hour}:${parts.minute}`;
}

module.exports = { formatStamp, TIME_ZONE };
