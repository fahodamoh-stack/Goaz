'use strict';

const { warn } = require('../utils/errors');
const { detectImageType } = require('../utils/assets');

// The bot's own identity, changed from Discord by a superuser only.
// Discord limits how often these can change (avatar especially: a couple of
// changes a day, then it refuses), so every failure is reported in plain words
// instead of being swallowed.
const MAX_AVATAR_BYTES = 8 * 1024 * 1024;
// The bot's bio is fixed. Nothing in the bot writes it except this constant,
// and it is re-asserted after any identity change and on every boot.
const BOT_BIO = 'Dev by فهد اسد السجون';
const USERNAME_RE = /^[a-z0-9._]{2,32}$/;
const NICKNAME_MAX = 32;

function retrySeconds(err) {
  const raw = Number(
    err?.retryAfter ?? err?.rawError?.retry_after ?? err?.rawError?.retryAfter ?? err?.retry_after ?? 0,
  );
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  return raw > 1000 ? Math.ceil(raw / 1000) : Math.ceil(raw);
}

function isRateLimit(err) {
  const status = Number(err?.status ?? err?.httpStatus ?? err?.rawError?.code ?? 0);
  const code = Number(err?.code ?? 0);
  const message = String(err?.message || '').toLowerCase();
  return (
    status === 429 ||
    code === 429 ||
    code === 50035 ||
    message.includes('rate limit') ||
    message.includes('too many') ||
    message.includes('recently')
  );
}

function limitText(what, err) {
  const seconds = retrySeconds(err);
  const wait = seconds
    ? ` Try again in about ${seconds > 60 ? `${Math.ceil(seconds / 60)} minutes` : `${seconds} seconds`}.`
    : '';
  return `Discord refused the ${what} change: it only allows a couple a day.${wait}`;
}

async function readImage(app, { url, buffer } = {}) {
  let data = buffer || null;
  if (!data && url) {
    try {
      data = await app.fetchBuffer(url);
    } catch (err) {
      warn('identity', 'avatar download failed', err);
      return { ok: false, reason: 'I could not download that image.' };
    }
  }
  if (!data || !data.length) return { ok: false, reason: 'Attach an image or give an image link.' };
  if (data.length > MAX_AVATAR_BYTES) return { ok: false, reason: 'That image is larger than 8 MB.' };
  const type = detectImageType(data);
  if (!type) return { ok: false, reason: 'That file is not a PNG, JPEG, GIF or WebP image.' };
  return { ok: true, data, type };
}

/**
 * Keep the profile bio exactly as configured. Discord's bot profile text comes
 * from the application description, so that is what gets written.
 */
async function assertBotBio(app, { force = false } = {}) {
  const wanted = String(app?.config?.botBio || BOT_BIO);
  const application = app?.client?.application;
  if (!application || typeof application.edit !== 'function') return { ok: false, reason: 'no application handle' };
  if (!force && application.description === wanted) return { ok: true, unchanged: true };
  try {
    await application.edit({ description: wanted });
    return { ok: true, bio: wanted };
  } catch (err) {
    warn('identity', 'could not re-assert the bot bio', err);
    return { ok: false, reason: err.message };
  }
}

/** Change the bot's avatar from an attachment buffer or an image URL. */
async function setAvatar(app, source = {}) {
  const image = await readImage(app, source);
  if (!image.ok) return image;
  const before = app.client.user.displayAvatarURL({ size: 128 });
  try {
    await app.client.user.setAvatar(image.data);
  } catch (err) {
    if (isRateLimit(err)) return { ok: false, reason: limitText('avatar', err) };
    warn('identity', 'setAvatar failed', err);
    return { ok: false, reason: `Discord would not take that avatar: ${err.message}` };
  }
  await assertBotBio(app);
  const after = app.client.user.displayAvatarURL({ size: 128 });
  return { ok: true, message: 'Avatar updated.', before, after };
}

/** Change the bot's username (Discord usernames are lowercase, 2-32 chars). */
async function setUsername(app, name) {
  const wanted = String(name ?? '')
    .trim()
    .toLowerCase();
  if (!USERNAME_RE.test(wanted)) {
    return { ok: false, reason: 'Usernames are 2 to 32 characters: lowercase letters, numbers, dots and underscores.' };
  }
  const before = app.client.user.username;
  if (before === wanted) return { ok: false, reason: `My username is already **${before}**.` };
  try {
    await app.client.user.setUsername(wanted);
  } catch (err) {
    if (isRateLimit(err)) return { ok: false, reason: limitText('username', err) };
    warn('identity', 'setUsername failed', err);
    return { ok: false, reason: `Discord would not take that username: ${err.message}` };
  }
  app.store.setPath('settings.botUsername', wanted);
  await assertBotBio(app);
  return { ok: true, message: `Username changed from **${before}** to **${wanted}**.`, before, after: wanted };
}

function storedNickname(app, guildId) {
  const value = app.store.getPath(`settings.branding.${guildId}.nickname`);
  return typeof value === 'string' && value ? value : null;
}

/** Set (or clear, with an empty value) the bot's nickname in one server. */
async function setNickname(app, guild, name) {
  if (!guild) return { ok: false, reason: 'That only works inside a server.' };
  const wanted = String(name ?? '').trim();
  if (wanted.length > NICKNAME_MAX) return { ok: false, reason: `Nicknames are at most ${NICKNAME_MAX} characters.` };
  const me = guild.members?.me;
  if (!me) return { ok: false, reason: 'I could not read my own member record in this server.' };
  const before = me.nickname || app.client.user.username;
  try {
    await me.setNickname(wanted || null, 'Owner changed the server nickname');
  } catch (err) {
    if (isRateLimit(err)) return { ok: false, reason: limitText('nickname', err) };
    warn('identity', 'setNickname failed', err);
    return { ok: false, reason: `Discord would not take that nickname: ${err.message}` };
  }
  if (wanted) app.store.setPath(`settings.branding.${guild.id}.nickname`, wanted);
  else app.store.deletePath(`settings.branding.${guild.id}.nickname`);
  if (typeof app.store.flush === 'function') app.store.flush();
  return {
    ok: true,
    message: wanted
      ? `Nickname in this server changed from **${before}** to **${wanted}**.`
      : `Nickname cleared (back to **${app.client.user.username}**).`,
    before,
    after: wanted || app.client.user.username,
  };
}

/** Re-apply the saved nickname after a restart. */
async function applyStoredBranding(app, guild) {
  try {
    if (!guild) return { applied: false };
    const wanted = storedNickname(app, guild.id);
    if (!wanted) return { applied: false };
    const me = guild.members?.me;
    if (!me) return { applied: false };
    if (me.nickname === wanted) return { applied: false };
    await me.setNickname(wanted, 'Saved server nickname');
    return { applied: true, nickname: wanted };
  } catch (err) {
    warn('identity', 'could not re-apply the saved nickname', err);
    return { applied: false, error: err.message };
  }
}

module.exports = {
  BOT_BIO,
  assertBotBio,
  setAvatar,
  setUsername,
  setNickname,
  applyStoredBranding,
  storedNickname,
  isRateLimit,
  limitText,
  USERNAME_RE,
  NICKNAME_MAX,
};
