'use strict';

const {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MediaGalleryBuilder,
  MediaGalleryItemBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');
const { gifBadge, loadAvatar, renderGif, createCanvas } = require('../utils/draw');
const { warn } = require('../utils/errors');
const { resolveEmojiText } = require('../utils/emoji');

// Welcome GIF: pure artwork — the background stays fixed and only the member
// avatar bounces (with a soft static shadow under it). A small "GIF" badge is
// painted in the bottom-left corner of every frame so people know it animates.
// All the wording lives in the Components V2 card the GIF is posted under.
async function renderWelcomeGif(app, member, overrides = {}) {
  const cfg = { ...app.config.welcome, ...overrides };
  const bg =
    (await app.assets.loadImage(app.config.assets.welcomeBackground)) || (await app.assets.loadImage('wlc.png'));
  if (!bg) throw new Error('welcome background unavailable');
  const avatar = await loadAvatar(app, member, cfg.avatarFetchSize || 512, member.displayName);
  const width = bg.width;
  const height = bg.height;

  const frames = Math.max(2, Number(cfg.frames) || 24);
  const amplitude = Number(cfg.bounceAmplitude) || 16;
  const size = Number(cfg.avatarSize) || 200;
  const cx = Number(cfg.centerX) || Math.round(width * 0.74);
  const cy = Number(cfg.centerY) || Math.round(height * 0.48);
  const radius = size / 2;
  const delay = Number(cfg.delayMs ?? cfg.frameDelayMs) || 70;

  // Pre-render the static background + soft shadow once; only the avatar
  // bounce changes between frames.
  let baseCanvas = null;
  return renderGif({ width, height, frames, delay, quality: cfg.quality || 10 }, (ctx, i) => {
    if (!baseCanvas) {
      baseCanvas = createCanvas(width, height);
      const bctx = baseCanvas.getContext('2d');
      bctx.drawImage(bg, 0, 0, width, height);
      bctx.save();
      bctx.globalAlpha = 0.28;
      bctx.fillStyle = '#000000';
      bctx.beginPath();
      bctx.ellipse(cx, cy + radius + 12, radius * 0.66, 10, 0, 0, Math.PI * 2);
      bctx.fill();
      bctx.restore();
    }
    const phase = (i / frames) * Math.PI * 2;
    const offset = Math.round(amplitude * Math.sin(phase));

    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(baseCanvas, 0, 0, width, height);

    // Avatar (the only animated element) with a white ring.
    const y = cy + offset;
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, y, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(avatar, cx - radius, y - radius, size, size);
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, y, radius + 2, 0, Math.PI * 2);
    ctx.lineWidth = 5;
    ctx.strokeStyle = '#ffffff';
    ctx.stroke();
    ctx.restore();

    // Small "GIF" badge in the bottom-left corner of the image.
    gifBadge(ctx, { width, height, app });
  });
}

async function fetchChannel(app, id) {
  if (!id) return null;
  try {
    return app.client.channels.cache.get(id) || (await app.client.channels.fetch(id));
  } catch (err) {
    warn('welcome', `channel ${id} unavailable`, err);
    return null;
  }
}

// The same Components V2 card is sent to BOTH welcome rooms: the chat/
// firstWelcome room (1560996836808855593, primary) and the gifWelcome room
// (1567429021707538562) — the owner's latest call.
//
// Card layout (top to bottom):
//   Section  : the stylized "⌗ ωᥱℓᥴ𐐫꧑ᥱ !" header first, then
//              "Welcome @Member to GLORY!" + rules line + talk-here line +
//              member count (+ invite credit), with the member's avatar as the
//              thumbnail accessory on the RIGHT side of that text.
//   Separator: a divider between the text block and the artwork.
//   Media    : the animated welcome GIF, full width, with its "GIF" corner badge.
const _welcomeInFlight = new Set();

async function sendWelcome(app, member, { force = false, gifOverrides, inviterId = null } = {}) {
  if (!force && !app.settings.welcomeEnabled) return { skipped: true };
  const guildId = member.guild?.id || 'noguild';
  const inflightKey = `${guildId}:${member.id}`;
  if (!force && _welcomeInFlight.has(inflightKey)) return { skipped: true, cooldown: true };
  // Anti rejoin-spam: the same member is welcomed at most once per cooldown window
  // (default 1 minute; config welcome.cooldownSeconds). The .wlc test command forces.
  if (!force) {
    const cooldownMs = (Number(app.config.welcome?.cooldownSeconds) || 60) * 1000;
    const key = `welcomeCooldowns.${guildId}.${member.id}`;
    try {
      if (typeof app.store.reload === 'function') app.store.reload();
    } catch {
      /* cooldown read falls back to cached store */
    }
    const last = Number(app.store.getPath(key, 0)) || 0;
    if (last && Date.now() - last < cooldownMs) return { skipped: true, cooldown: true };
    app.store.setPath(key, Date.now());
    try {
      if (typeof app.store.flush === 'function') app.store.flush();
    } catch {
      /* flush is best-effort; the store keeps the value in memory */
    }
  }
  if (!force) _welcomeInFlight.add(inflightKey);
  try {
    // Welcome delivery:
    // - chat/firstWelcome room (1560996836808855593): simple mention message with role-based text/emoji.
    // - gifWelcome room (1567429021707538562): the full V2 card.
    const chatRoomId = String(app.config.channels.firstWelcome || '1560996836808855593');
    const chatRoomCandidates = [
      app.settings.welcomeChannel('firstWelcome') || app.config.channels.firstWelcome || app.config.channels.chat,
    ].filter(Boolean);
    const primaryGifId = app.settings.welcomeChannel('gifWelcome') || app.config.channels.gifWelcome;
    const fallbackGifId = app.config.channels.gifWelcome;
    const rooms = [];
    for (const id of [...new Set(chatRoomCandidates.map(String))]) {
      const ch = await fetchChannel(app, id);
      if (ch && !rooms.some((r) => r.id === ch.id)) rooms.push(ch);
    }
    // gifWelcome room from settings is primary; config gifWelcome is fallback only.
    const primaryGifRoom = primaryGifId ? await fetchChannel(app, primaryGifId) : null;
    if (primaryGifRoom && !rooms.some((r) => r.id === primaryGifRoom.id)) rooms.push(primaryGifRoom);
    let gifFallbackRoom = null;
    if (!primaryGifRoom && fallbackGifId && String(fallbackGifId) !== String(primaryGifId || '')) {
      gifFallbackRoom = await fetchChannel(app, fallbackGifId);
      if (gifFallbackRoom && !rooms.some((r) => r.id === gifFallbackRoom.id)) rooms.push(gifFallbackRoom);
    }
    if (!rooms.length) return { skipped: true, card: false };

    const mention = `<@${member.id}>`;
    // Discord rejects allowed_mentions.users with the same id twice (50035),
    // and the inviter can be the member themself.
    const users = [...new Set([member.id, inviterId].filter(Boolean).map(String))];
    const allowed = { users };

    const seenKey = `welcomeSeen.${guildId}.${member.id}`;
    const hasSeen = Boolean(app.store.getPath(seenKey));
    const welcomeEmoji =
      (await resolveEmojiText(app.client, '1583899199588794388', member.guild)) || '<:e:1583899199588794388>';
    // His stored /customize text wins; the shipped line is only the fallback.
    const cz = app.customize;
    const welcomeGuild = member?.guild || null;
    const gid = welcomeGuild?.id || app.guildId;
    const vars = {
      user: mention,
      user_name: member?.displayName || member?.user?.username || String(member?.id || ''),
      server: welcomeGuild?.name || '',
    };
    const customChat = cz && gid && cz.isOverridden(gid, 'welcome.message') ? cz.render(gid, 'welcome.message', vars) : '';
    const chatText = customChat
      ? `${customChat} ${welcomeEmoji}`.trim()
      : hasSeen
        ? `Welcome back ${mention} ${welcomeEmoji}`
        : `Welcome ${mention} ${welcomeEmoji}`;
    app.store.setPath(seenKey, Date.now());
    try {
      if (typeof app.store.flush === 'function') app.store.flush();
    } catch {
      /* flush is best-effort; the store keeps the value in memory */
    }

    const welcomeButtons = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setLabel(
          cz && gid && cz.isOverridden(gid, 'welcome.roleButton') ? cz.render(gid, 'welcome.roleButton', vars) : 'Take your role',
        )
        .setStyle(ButtonStyle.Link)
        .setURL('https://discord.com/channels/1539363168579747840/1560996831645798441'),
      new ButtonBuilder()
        .setLabel('Read rules')
        .setStyle(ButtonStyle.Link)
        .setURL('https://discord.com/channels/1539363168579747840/1539365749418762311'),
      new ButtonBuilder()
        .setLabel('Talk with ppl')
        .setStyle(ButtonStyle.Link)
        .setURL('https://discord.com/channels/1539363168579747840/1560996836808855593'),
    );

    let gifBuffer = null;
    // Only render GIF if we actually need to send the V2 card somewhere.
    const needsCard = rooms.some((r) => String(r.id) !== chatRoomId);
    if (needsCard) {
      try {
        gifBuffer = await renderWelcomeGif(app, member, gifOverrides);
      } catch (err) {
        warn('welcome', 'gif generation failed; sending the text card only', err);
      }
    }

    // Channel ids live in config.json so they can be swapped without code edits.
    const rulesId = app.config.channels.rules || '1539365749418762311';
    const chatId = app.config.channels.chat || '1560996836808855593';
    const customGreeting =
      cz && gid && cz.isOverridden(gid, 'welcome.greeting') ? cz.render(gid, 'welcome.greeting', vars) : '';
    const lines = [
      customGreeting || `## Welcome ${mention} to GLORY!`,
      `### pls read the <#${rulesId}>`,
      `### talk with ppl here <#${chatId}>`,
    ];
    if (inviterId) lines.push(`invite by <@${inviterId}>`);

    const avatarUrl =
      (typeof member.displayAvatarURL === 'function' && member.displayAvatarURL({ size: 256 })) ||
      (typeof member.user?.displayAvatarURL === 'function' && member.user.displayAvatarURL({ size: 256 })) ||
      null;

    const container = new ContainerBuilder().setAccentColor(0x2b2d31);
    const text = new TextDisplayBuilder().setContent(lines.join('\n'));
    if (avatarUrl) {
      // Section thumbnail = the member's avatar, top-right of the greeting block.
      container.addSectionComponents(
        new SectionBuilder()
          .addTextDisplayComponents(text)
          .setThumbnailAccessory(new ThumbnailBuilder().setURL(avatarUrl).setSpoiler(false)),
      );
    } else {
      container.addTextDisplayComponents(text);
    }
    // Divider between the text block and the artwork.
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
    if (gifBuffer) {
      container.addMediaGalleryComponents(
        new MediaGalleryBuilder().addItems(new MediaGalleryItemBuilder().setURL('attachment://welcome.gif')),
      );
    }

    const cardPayload = {
      flags: MessageFlags.IsComponentsV2,
      components: [container],
      files: gifBuffer ? [new AttachmentBuilder(gifBuffer, { name: 'welcome.gif' })] : [],
      allowedMentions: allowed,
    };
    let delivered = 0;
    let gifDelivered = false;
    for (const room of rooms) {
      try {
        if (String(room.id) === chatRoomId) {
          const chatPanel = new ContainerBuilder()
            .setAccentColor(0x2b2d31)
            .addTextDisplayComponents(new TextDisplayBuilder().setContent(chatText))
            .addActionRowComponents(welcomeButtons);
          await room.send({ flags: MessageFlags.IsComponentsV2, components: [chatPanel], allowedMentions: allowed });
        } else {
          await room.send(cardPayload);
          gifDelivered = true;
        }
        delivered += 1;
      } catch (err) {
        warn('welcome', `welcome message failed in ${room.id}`, err);
        // Fallback only: if the configured primary gif room failed, try config gifWelcome.
        const isPrimaryGif = primaryGifId && String(room.id) === String(primaryGifId);
        const canFallback =
          isPrimaryGif && fallbackGifId && String(fallbackGifId) !== String(primaryGifId) && !gifDelivered;
        if (canFallback) {
          const fallback = gifFallbackRoom || (await fetchChannel(app, fallbackGifId));
          if (fallback && String(fallback.id) !== String(room.id)) {
            try {
              await fallback.send(cardPayload);
              delivered += 1;
              gifDelivered = true;
            } catch (fallbackErr) {
              warn('welcome', `welcome fallback gif room failed in ${fallback.id}`, fallbackErr);
            }
          }
        }
      }
    }
    if (!delivered) return { skipped: true, card: false, gifBuffer };
    return { card: true, gif: Boolean(gifBuffer), gifBuffer, rooms: delivered };
  } finally {
    _welcomeInFlight.delete(inflightKey);
  }
}

// Humans get the configured autorole; every bot that joins gets the bot role.
async function applyAutorole(app, member) {
  const roleId = member.user?.bot ? app.config.botAutoroleId || null : app.settings.autoroleId;
  if (!roleId) return false;
  const { canSelfAssignRole } = require('../utils/permissions');
  const allowed = canSelfAssignRole(app, member.guild, member.guild?.roles?.cache?.get(String(roleId)));
  if (!allowed.ok) {
    warn('welcome', `autorole ${roleId} skipped: ${allowed.reason}`);
    return false;
  }
  try {
    await member.roles.add(roleId, 'Autorole');
    return true;
  } catch (err) {
    warn('welcome', `autorole ${roleId} could not be granted to ${member.id}`, err);
    return false;
  }
}

module.exports = { renderWelcomeGif, sendWelcome, applyAutorole };
