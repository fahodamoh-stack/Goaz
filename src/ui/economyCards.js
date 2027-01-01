'use strict';

// The economy and shop cards, in the one card language the owner sent:
//
//   [avatar]               the member's picture, at real size
//   <emoji> المحفظة        the title line carries his application emoji
//   fahd                   the subject on the line under it, plain
//   ───────────────        a separator, then one row per fact:
//   <emoji> الرصيد  [30 كوين]   the label on the left, the value in a pill
//
// The strip colour is the one sampled from his own wallet card (#8b7bff).
// Nothing here chains two facts with a dash, and no fact is appended to a
// sentence: every value has its own row and its own pill. Every label carries
// his application emoji too, resolved by id (see fieldEmoji), so the text of
// the card uses the same emoji set as its title.
const { MessageFlags } = require('discord.js');
const { card, statRow, detailRow, avatarUrl } = require('./cardMessage');
const { emojiFor } = require('./fieldEmoji');
const { personBanner } = require('./personBanner');

const ACCENT = 0x8b7bff;
const NOT_SET = 'مش متظبط';
const COIN = 'كوين';

// Which emoji a row label wears. The label is the key, so a row written in a
// command or in a builder gets the same emoji without repeating the field.
const LABEL_FIELDS = Object.freeze({
  الرصيد: 'balance',
  رصيدك: 'balance',
  محفظتك: 'balance',
  المبلغ: 'balance',
  الكوينز: 'balance',
  المكافأة: 'reward',
  'مكافآت مستلمة': 'reward',
  'بونص السلسلة': 'bonus',
  'مضاعف الإكس بي': 'bonus',
  'سلسلة الديلي': 'streak',
  الشيفتات: 'shifts',
  الشيفت: 'wait',
  الديلي: 'wait',
  باقي: 'wait',
  الشغل: 'job',
  'أصناف المتجر': 'items',
  المتوفر: 'items',
  الصنف: 'items',
  الفاضل: 'items',
  السعر: 'price',
  المستلم: 'recipient',
  'الإكس بي': 'level',
  الرسائل: 'members',
  'دقايق الفويس': 'voice',
  النتيجة: 'status',
});

/** A number the profile does not hold reads as not set, never as a fake zero. */
function num(value) {
  return Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-US') : NOT_SET;
}

function coins(value) {
  return `${num(value)} ${COIN}`;
}

/** The title line: his application emoji for the field, then the Arabic word. */
function heading(guild, field, text) {
  const emoji = field ? emojiFor(guild, field) : '';
  return emoji ? `${emoji} ${text}` : text;
}

function payload(container) {
  return { flags: MessageFlags.IsComponentsV2, components: [container], allowedMentions: { parse: [] } };
}

/** The same card, visible only to the member who asked for it. */
function ephemeral(cardPayload) {
  return { ...cardPayload, flags: (cardPayload.flags || 0) | MessageFlags.Ephemeral };
}

// The member's picture, drawn once per card: a banner strip with the avatar as
// a circle over it (src/ui/personBanner.js). No user, no picture.
async function pictureFor(user, accent = ACCENT) {
  if (!user) return { avatar: null, files: [] };
  const art = await personBanner(user, { accent });
  return art ? { avatar: art.url, files: art.files } : { avatar: null, files: [] };
}

// One card, from a title, a subject line and a list of [label, value, field]
// rows. The third cell is optional: the label picks its own field from
// LABEL_FIELDS when it is left out.
async function factCard({ guild, field, title, subject, rows = [], notes = [], accent = ACCENT, user = null, avatar = null, files = [] }) {
  const parts = rows
    .filter(Boolean)
    .map(([label, value, rowField]) =>
      statRow(String(label), String(value), { guild, field: rowField || LABEL_FIELDS[label] || null }),
    );
  for (const note of notes) if (note) parts.push(detailRow(note));
  const art = avatar ? { avatar, files: [] } : await pictureFor(user, accent);
  const container = card({
    accent,
    avatar: art.avatar,
    title: heading(guild, field, title),
    intro: subject || null,
    parts,
  });
  const built = payload(container);
  const attachments = [...(art.files || []), ...(files || [])];
  if (attachments.length) built.files = attachments;
  return built;
}

// ---- the wallet: exactly his card, row for row ----
function walletCard({ guild, name, profile, user = null, avatar = null, files = [] }) {
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'balance',
    title: 'المحفظة',
    subject: name || NOT_SET,
    rows: [
      ['الرصيد', coins(profile?.balance)],
      ['سلسلة الديلي', `${num(profile?.dailyStreak)} يوم`],
      ['الشيفتات', num(profile?.workCount)],
      ['أصناف المتجر', num(profile?.itemsCount)],
    ],
  });
}

// ---- the inventory (الشنطة): one row per thing he owns, the count in the pill ----
function inventoryCard({ guild, name, entries = [], user = null, avatar = null, files = [] }) {
  const rows = entries.map((entry) => [
    entry.name,
    entry.qty > 1 ? `× ${num(entry.qty)}` : entry.note || 'معاك',
    'items',
  ]);
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'items',
    title: 'الشنطة',
    subject: name || NOT_SET,
    rows,
    notes: rows.length ? [] : ['الشنطة فاضية. اشتري حاجة من المتجر الأول.'],
  });
}

// ---- the shop: the section's items, each price in its own pill, then the wallet ----
function shopSectionCard({ guild, name, title, items = [], balance, notes = [], user = null, avatar = null, files = [] }) {
  const rows = items.map((item) => [item.name, `${num(item.price)} ${COIN}`, 'price']);
  rows.push(['محفظتك', coins(balance), 'balance']);
  return factCard({ guild, user, avatar, files, field: 'price', title, subject: name || NOT_SET, rows, notes });
}

// ---- the shop item: what it costs, what is left, what he holds ----
function shopItemCard({ guild, name, title, price, available, balance, notes = [], user = null, avatar = null, files = [] }) {
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'price',
    title,
    subject: name || NOT_SET,
    rows: [
      ['السعر', `${num(price)} ${COIN}`, 'price'],
      ['المتوفر', available, 'items'],
      ['محفظتك', coins(balance), 'balance'],
    ],
    notes,
  });
}

// ---- the daily claim ----
function dailyCard({ guild, name, amount, bonus, streak, balance, user = null, avatar = null, files = [] }) {
  const rows = [['المكافأة', coins(amount), 'reward']];
  if (bonus > 0) rows.push(['بونص السلسلة', coins(bonus), 'bonus']);
  rows.push(['سلسلة الديلي', `${num(streak)} يوم`, 'streak'], ['الرصيد', coins(balance), 'balance']);
  return factCard({ guild, user, avatar, files, field: 'balance', title: 'اليومي', subject: name || NOT_SET, rows });
}

// ---- the work shift ----
function workCard({ guild, name, job, amount, shifts, balance, user = null, avatar = null, files = [] }) {
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'shifts',
    title: 'الشيفت',
    subject: name || NOT_SET,
    rows: [
      ['الشغل', job || NOT_SET, 'job'],
      ['المكافأة', coins(amount), 'reward'],
      ['الشيفتات', num(shifts), 'shifts'],
      ['الرصيد', coins(balance), 'balance'],
    ],
  });
}

// ---- a transfer ----
function transferCard({ guild, name, to, amount, balance, user = null, avatar = null, files = [] }) {
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'balance',
    title: 'التحويل',
    subject: name || NOT_SET,
    rows: [
      ['المستلم', to || NOT_SET, 'recipient'],
      ['المبلغ', coins(amount), 'balance'],
      ['رصيدك', coins(balance), 'balance'],
    ],
  });
}

// ---- a cooldown: the one fact is how long is left ----
function waitCard({ guild, name, title, field, wait, user = null, avatar = null, files = [] }) {
  return factCard({
    guild,
    user,
    avatar,
    files,
    field,
    title,
    subject: name || NOT_SET,
    rows: [['باقي', wait, 'wait']],
  });
}

// ---- rewards: the same rows, given by the caller ----
function rewardsCard({ guild, name, rows = [], notes = [], user = null, avatar = null, files = [] }) {
  return factCard({ guild, user, avatar, files, field: 'rank', title: 'المكافآت', subject: name || NOT_SET, rows, notes });
}

// ---- the coins leaderboard: a name on the left, its balance in the pill ----
function leaderboardCard({ guild, entries = [], user = null, avatar = null, files = [] }) {
  const rows = entries.map((entry, index) => [`${index + 1}. ${entry.name}`, coins(entry.balance), null]);
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'rank',
    title: 'الليدربورد',
    subject: null,
    rows,
    notes: rows.length ? [] : ['مفيش أرصدة متسجلة لسه.'],
  });
}

module.exports = {
  ACCENT,
  LABEL_FIELDS,
  coins,
  num,
  heading,
  factCard,
  ephemeral,
  pictureFor,
  avatarUrl,
  walletCard,
  inventoryCard,
  shopSectionCard,
  shopItemCard,
  dailyCard,
  workCard,
  transferCard,
  waitCard,
  rewardsCard,
  leaderboardCard,
};
