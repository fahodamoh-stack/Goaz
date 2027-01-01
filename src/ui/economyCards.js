'use strict';

// The economy and shop cards, in the one Nocturne card language.
//
//   [picture]              the member's banner with their avatar, name and the
//                          headline number (balance, reward, count)
//   Wallet                 the title line, carrying the bot's application emoji
//   fahd                   the subject, plain
//   ───────────────        one row per fact:
//   Balance        [30]    English label on the left, value in a pill on the right
//
// Nothing here chains two facts with a dash, and no fact is appended to a
// sentence: every value has its own row and its own pill. Labels are English
// (the product language); a member's name, an item name or a reason stays in
// whatever language the person wrote it in.
const { MessageFlags } = require('discord.js');
const { card, statRow, detailRow, avatarUrl } = require('./cardMessage');
const { emojiFor } = require('./fieldEmoji');
const { profileHeader } = require('./profileHeader');
const { COLORS, CONTAINER_NEUTRAL, NOCTURNE } = require('./tokens');

const ACCENT = CONTAINER_NEUTRAL;
const NOT_SET = 'Not set';
const COIN = 'coins';

// Which emoji a row label wears. The label is the key, so a row written in a
// command or in a builder gets the same emoji without repeating the field. The
// Arabic keys stay as aliases so older call sites still resolve an emoji.
const LABEL_FIELDS = Object.freeze({
  Balance: 'balance',
  'Your balance': 'balance',
  Wallet: 'balance',
  Amount: 'balance',
  Coins: 'balance',
  Reward: 'reward',
  'Rewards claimed': 'reward',
  'Streak bonus': 'bonus',
  'XP multiplier': 'bonus',
  'Daily streak': 'streak',
  Shifts: 'shifts',
  Shift: 'wait',
  Daily: 'wait',
  Left: 'wait',
  Job: 'job',
  'Shop items': 'items',
  Available: 'items',
  Item: 'items',
  Remaining: 'items',
  Price: 'price',
  Recipient: 'recipient',
  XP: 'level',
  Messages: 'members',
  'Voice minutes': 'voice',
  Result: 'status',
  // aliases from the Arabic-era call sites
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

/** The title line: the bot's application emoji for the field, then the word. */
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

// The card's picture: the member's banner with their avatar tucked into its
// lower-left corner, their name, and one headline number (src/ui/profileHeader).
async function pictureFor(user, options = {}) {
  const { accent = NOCTURNE.accentPrimary, name = '', eyebrow = '', value = '', caption = '' } = options;
  if (!user && !name) return { avatar: null, files: [] };
  const art = await profileHeader({
    member: user,
    name: name || user?.username || '',
    accent,
    eyebrow,
    value,
    caption,
    attachmentName: 'card-banner',
  });
  return art ? { avatar: art.url, files: art.files } : { avatar: null, files: [] };
}

// One card, from a title, a subject line and a list of [label, value, field]
// rows. The third cell is optional: the label picks its own field from
// LABEL_FIELDS when it is left out.
async function factCard({
  guild,
  field,
  title,
  subject,
  rows = [],
  notes = [],
  accent = ACCENT,
  user = null,
  avatar = null,
  files = [],
  headline = null,
}) {
  const parts = rows
    .filter(Boolean)
    .map(([label, value, rowField]) =>
      statRow(String(label), String(value), { guild, field: rowField || LABEL_FIELDS[label] || null }),
    );
  for (const note of notes) if (note) parts.push(detailRow(note));
  const art = avatar ? { avatar, files: [] } : await pictureFor(user, { name: subject, ...(headline || {}) });
  const container = card({
    accent,
    avatar: art.avatar,
    title: heading(guild, field, title),
    // The picture already names the member; repeating the name under the title
    // is one more line that says nothing new.
    intro: art.avatar ? null : subject || null,
    parts,
    separators: false,
  });
  const built = payload(container);
  const attachments = [...(art.files || []), ...(files || [])];
  if (attachments.length) built.files = attachments;
  return built;
}

// ---- the wallet ----
function walletCard({ guild, name, profile, user = null, avatar = null, files = [] }) {
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'balance',
    title: 'Wallet',
    subject: name || NOT_SET,
    headline: { eyebrow: 'Balance', value: num(profile?.balance), caption: COIN },
    rows: [
      ['Balance', coins(profile?.balance)],
      ['Daily streak', `${num(profile?.dailyStreak)} days`],
      ['Shifts', num(profile?.workCount)],
      ['Shop items', num(profile?.itemsCount)],
    ],
  });
}

// ---- the inventory: one row per thing he owns, the count in the pill ----
function inventoryCard({ guild, name, entries = [], user = null, avatar = null, files = [] }) {
  const rows = entries.map((entry) => [entry.name, entry.qty > 1 ? `× ${num(entry.qty)}` : entry.note || 'Owned', 'items']);
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'items',
    title: 'Inventory',
    subject: name || NOT_SET,
    headline: { eyebrow: 'Items', value: num(entries.length) },
    rows,
    notes: rows.length ? [] : ['Your inventory is empty. Buy something from the shop first.'],
  });
}

// ---- the shop: the section's items, each price in its own pill, then the wallet ----
function shopSectionCard({ guild, name, title, items = [], balance, notes = [], user = null, avatar = null, files = [] }) {
  const rows = items.map((item) => [item.name, `${num(item.price)} ${COIN}`, 'price']);
  rows.push(['Your balance', coins(balance), 'balance']);
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'price',
    title,
    subject: name || NOT_SET,
    headline: { eyebrow: 'Balance', value: num(balance), caption: COIN },
    rows,
    notes,
  });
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
    headline: { eyebrow: 'Price', value: num(price), caption: COIN },
    rows: [
      ['Price', `${num(price)} ${COIN}`, 'price'],
      ['Available', available, 'items'],
      ['Your balance', coins(balance), 'balance'],
    ],
    notes,
  });
}

// ---- the daily claim ----
function dailyCard({ guild, name, amount, bonus, streak, balance, user = null, avatar = null, files = [] }) {
  const rows = [['Reward', coins(amount), 'reward']];
  if (bonus > 0) rows.push(['Streak bonus', coins(bonus), 'bonus']);
  rows.push(['Daily streak', `${num(streak)} days`, 'streak'], ['Balance', coins(balance), 'balance']);
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'balance',
    title: 'Daily',
    subject: name || NOT_SET,
    headline: { eyebrow: 'Reward', value: num(amount), caption: COIN },
    rows,
  });
}

// ---- the work shift ----
function workCard({ guild, name, job, amount, shifts, balance, user = null, avatar = null, files = [] }) {
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'shifts',
    title: 'Shift',
    subject: name || NOT_SET,
    headline: { eyebrow: 'Earned', value: num(amount), caption: COIN },
    rows: [
      ['Job', job || NOT_SET, 'job'],
      ['Reward', coins(amount), 'reward'],
      ['Shifts', num(shifts), 'shifts'],
      ['Balance', coins(balance), 'balance'],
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
    title: 'Transfer',
    subject: name || NOT_SET,
    headline: { eyebrow: 'Sent', value: num(amount), caption: COIN },
    rows: [
      ['Recipient', to || NOT_SET, 'recipient'],
      ['Amount', coins(amount), 'balance'],
      ['Your balance', coins(balance), 'balance'],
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
    headline: { eyebrow: 'Ready in', value: String(wait) },
    rows: [['Left', wait, 'wait']],
  });
}

// ---- rewards: the same rows, given by the caller ----
function rewardsCard({ guild, name, rows = [], notes = [], user = null, avatar = null, files = [] }) {
  return factCard({
    guild,
    user,
    avatar,
    files,
    field: 'rank',
    title: 'Rewards',
    subject: name || NOT_SET,
    rows,
    notes,
  });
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
    title: 'Leaderboard',
    subject: entries.length ? `Top ${entries.length}` : null,
    rows,
    notes: rows.length ? [] : ['No balances recorded yet.'],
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
