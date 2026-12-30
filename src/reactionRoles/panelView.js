'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');
const { resolveEmoji, resolveEmojiText } = require('../utils/emoji');
const { warn } = require('../utils/errors');

// Shared Components V2 view for the role panels (colors + games):
// a gold header, then one row per role — a coloured container (the left accent
// bar), the emoji — role mention line, and a pill button on the right whose
// label is the number of members currently wearing that role. Pressing the pill
// toggles the role. (The owner asked for no hint line under the title.)

// Members currently wearing a role (reads the member cache, real or mocked).
function memberCount(guild, roleId) {
  let n = 0;
  for (const m of guild.members.cache.values()) if (m.roles.cache.has(roleId)) n += 1;
  return n;
}

function countFromMembers(members, wanted) {
  const map = new Map(wanted.map((id) => [id, 0]));
  if (!members || typeof members.values !== 'function') return map;
  for (const m of members.values()) {
    const roles = m?.roles?.cache;
    if (!roles || typeof roles.has !== 'function') continue;
    for (const id of wanted) if (roles.has(id)) map.set(id, map.get(id) + 1);
  }
  return map;
}

// Accurate per-role member counts. Primary source: Discord's role member
// counts API (the local member cache only holds a subset of the guild, so
// cache counting under-reports). Falls back to fetching the full member
// roster, cached for a minute — refetching the whole roster on every panel
// render is exactly the kind of request burst hosts rate-limit.
const rosterCache = new Map(); // guildId -> { at, members }
const ROSTER_TTL_MS = 60000;
async function roleCounts(app, guild, roleIds) {
  const wanted = [...new Set((roleIds || []).map(String))];
  const rest = app?.client?.rest;
  if (rest && typeof rest.get === 'function') {
    try {
      const res = await rest.get(`/guilds/${guild.id}/roles/member-counts`, {
        query: { with_roles: wanted.join(',') },
      });
      const source =
        res && typeof res === 'object' ? (res.counts && typeof res.counts === 'object' ? res.counts : res) : {};
      const map = new Map();
      for (const id of wanted) {
        const n = Number(source[id]);
        map.set(id, Number.isFinite(n) ? n : 0);
      }
      return map;
    } catch (_) {
      /* fall through to the roster count below */
    }
  }
  let members = guild.members?.cache;
  const cached = rosterCache.get(guild.id);
  // Keyed to the live member-cache object: a fresh cache (new world/process)
  // never inherits another roster's snapshot.
  if (cached && cached.roster === guild.members?.cache && Date.now() - cached.at < ROSTER_TTL_MS) {
    members = cached.members;
  } else {
    try {
      if (typeof guild.members?.fetch === 'function') {
        const fetched = await guild.members.fetch();
        if (fetched && typeof fetched.values === 'function') {
          members = fetched;
          rosterCache.set(guild.id, { at: Date.now(), members: fetched, roster: guild.members?.cache });
        }
      }
    } catch (_) {
      /* keep the cache snapshot */
    }
  }
  return countFromMembers(members, wanted);
}

async function rowContainer(app, guild, entry, prefix, count = 0) {
  const role = guild.roles.cache.get(entry.roleId);
  const textEmoji = await resolveEmojiText(app.client, entry.emojiId, guild);
  const buttonEmoji = await resolveEmoji(app.client, entry.emojiId, guild);
  const button = new ButtonBuilder()
    .setCustomId(`${prefix}:toggle:${entry.roleId}`)
    .setStyle(ButtonStyle.Secondary)
    .setLabel(String(count));
  if (buttonEmoji) button.setEmoji(buttonEmoji);
  const section = new SectionBuilder()
    .addTextDisplayComponents(
      new TextDisplayBuilder().setContent(
        `${textEmoji ? `${textEmoji} ` : ''}— **${guild.roles.cache.get(entry.roleId)?.name || entry.roleId}**`,
      ),
    )
    .setButtonAccessory(button);
  const container = new ContainerBuilder().setAccentColor(role?.color || 0x2b2d31);
  container.addSectionComponents(section);
  return container;
}

// One row per role: a role id listed twice (a duplicated stored entry, or two
// config entries for the same role) would emit two buttons with the same
// custom_id and Discord rejects the whole payload (50035). Keep the first.
function uniqueEntries(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries || []) {
    const id = String(entry?.roleId ?? '');
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(entry);
  }
  return out;
}

async function buildPanelPayload(app, guild, { entries, prefix, title }) {
  const header = new ContainerBuilder().setAccentColor(0x2b2d31);
  header.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
  const list = uniqueEntries(entries);
  const counts = await roleCounts(
    app,
    guild,
    list.map((e) => e.roleId),
  );
  const rows = [];
  for (const entry of list) {
    rows.push(await rowContainer(app, guild, entry, prefix, counts.get(String(entry.roleId)) || 0));
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [header, ...rows],
    // Old colored role mentions restored (owner request): the panel roles
    // are allow-listed so <@&…> renders as the colored mention pills again.
    allowedMentions: { parse: [] },
  };
}

// Inline layout: every role on a single line with all the count pills side by
// side right underneath (one Action Row — up to 5 buttons — per group of 5).
async function buildInlinePayload(app, guild, { entries, prefix, title }) {
  const container = new ContainerBuilder().setAccentColor(0x2b2d31);
  container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`# ${title}`));
  const list = uniqueEntries(entries);
  if (list.length) {
    const counts = await roleCounts(
      app,
      guild,
      list.map((e) => e.roleId),
    );
    const labels = [];
    const buttons = [];
    for (const entry of list) {
      const textEmoji = await resolveEmojiText(app.client, entry.emojiId, guild);
      labels.push(
        `${textEmoji ? `${textEmoji} ` : ''}— **${guild.roles.cache.get(entry.roleId)?.name || entry.roleId}**`,
      );
      const buttonEmoji = await resolveEmoji(app.client, entry.emojiId, guild);
      const button = new ButtonBuilder()
        .setCustomId(`${prefix}:toggle:${entry.roleId}`)
        .setStyle(ButtonStyle.Secondary)
        .setLabel(String(counts.get(String(entry.roleId)) || 0));
      if (buttonEmoji) button.setEmoji(buttonEmoji);
      buttons.push(button);
    }
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(labels.join('   •   ')));
    container.addSeparatorComponents(new SeparatorBuilder().setDivider(true).setSpacing(1));
    for (let i = 0; i < buttons.length; i += 5) {
      container.addActionRowComponents(new ActionRowBuilder().addComponents(buttons.slice(i, i + 5)));
    }
  }
  return {
    flags: MessageFlags.IsComponentsV2,
    components: [container],
    allowedMentions: { parse: [] },
  };
}

// Button press: toggle the role (optionally exclusive — only one at a time),
// re-render the panel so every count pill is fresh, then confirm ephemerally.
async function handleToggle(app, interaction, { entries, prefix, title, exclusive, inline }) {
  const build = inline ? buildInlinePayload : buildPanelPayload;
  const roleId = String(interaction.customId || '').split(':')[2];
  const entry = entries.find((e) => String(e.roleId) === roleId);
  const guild = interaction.guild;
  const denied = (content) =>
    interaction.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  if (!entry || !guild) return denied('That entry no longer exists.');
  const member = interaction.member || (await guild.members.fetch(interaction.user.id).catch(() => null));
  if (!member) return denied('Member not found.');

  const had = member.roles.cache.has(roleId);
  let ok;
  if (had) {
    ok = await app.reactionRoles.roleOp(member, roleId, 'remove');
  } else {
    ok = await app.reactionRoles.roleOp(member, roleId, 'add');
    if (ok && exclusive) {
      for (const other of entries) {
        if (String(other.roleId) === roleId || !member.roles.cache.has(other.roleId)) continue;
        await app.reactionRoles.roleOp(member, other.roleId, 'remove');
      }
    }
  }

  const roleName = guild.roles.cache.get(roleId)?.name || roleId;
  const text = !ok
    ? `I couldn't change **${roleName}** - my role is probably below it.`
    : had
      ? `Removed **${roleName}**.`
      : `Added **${roleName}**.`;
  const confirm = { content: text, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
  const channel = interaction.channel || interaction.message?.channel;
  const repost = async () => {
    try {
      if (channel && typeof channel.send === 'function') {
        const sent = await channel.send(await build(app, guild, { entries, prefix, title }));
        persistRepostedPanel(app, prefix, sent, channel.id);
      }
    } catch (repostErr) {
      warn('panelView', `could not repost the ${prefix} panel after a toggle`, repostErr);
    }
  };
  // Acknowledge inside Discord's 3-second window BEFORE the panel rebuild:
  // the rebuild does REST work (role member counts) and answering late is
  // what used to surface as "Unknown interaction (10062)" — and the old
  // catch-all then posted a brand-new panel next to the still-existing one.
  // deferUpdate + editReply refreshes the panel in place instead.
  let acked = false;
  try {
    if (typeof interaction.deferUpdate === 'function') {
      await interaction.deferUpdate();
      acked = true;
    }
  } catch (err) {
    warn('panelView', `could not acknowledge the ${prefix} panel toggle`, err);
    // 40060 = already acknowledged (double delivery/race). Still confirm via followUp.
    if (err && Number(err.code) === 40060) {
      await interaction.followUp(confirm).catch(() => {});
      return true;
    }
    if (err && Number(err.code) === 10008) {
      // Panel message gone but token still valid: confirm then repost a fresh panel.
      const sent = await interaction
        .reply(confirm)
        .then(() => true)
        .catch(() => false);
      if (!sent) await interaction.followUp(confirm).catch(() => {});
      await repost();
      return true;
    }
    // 10062 (expired token): can't answer; don't repost (avoids duplicate panels).
    return true;
  }
  try {
    const payload = await build(app, guild, { entries, prefix, title });
    delete payload.flags; // the panel message is already V2; updates must not set flags
    await interaction.editReply(payload);
    // Happy path: panel refreshed in place, confirm alongside.
    await interaction.followUp(confirm).catch(() => {});
  } catch (err) {
    // Only a vanished panel message (Unknown Message 10008) may repost ?
    // any other failure leaves the existing panel alone so no duplicates.
    warn('panelView', `could not refresh the ${prefix} panel after a toggle`, err);
    const sent = await interaction
      .followUp(confirm)
      .then(() => true)
      .catch(() => false);
    if (!sent && !acked) await interaction.reply(confirm).catch(() => {});
    if (err && Number(err.code) === 10008) await repost();
  }
  return true;
}

// Where a reposted panel lives after its old message was deleted, per panel kind.
function persistRepostedPanel(app, prefix, sent, channelId) {
  const store = app.store;
  if (prefix === 'color') {
    store.setPath('colorsPanel.messageId', sent.id);
    store.setPath('colorsPanel.channelId', channelId);
    store.setPath('messages.reactionRoles', sent.id);
    store.setPath('messages.reactionRolesChannel', channelId);
  } else if (prefix === 'games') {
    store.setPath('gamesPanel.messageId', sent.id);
    store.setPath('gamesPanel.channelId', channelId);
  } else if (prefix === 'picture') {
    store.setPath('picturePanel.messageId', sent.id);
    store.setPath('picturePanel.channelId', channelId);
  }
}

// After a fresh panel goes out, sweep the channel for stray duplicates of the
// SAME panel kind: the old toggle-error path reposted a new panel on every
// failed press, so channels can hold a pile of them. Only our own messages
// carrying this panel's toggle buttons are touched — other cards (tickets,
// other panels, user messages) are never considered.
async function sweepDuplicatePanels(app, channel, keepId, prefix) {
  try {
    if (!channel || typeof channel.messages?.fetch !== 'function') return 0;
    const msgs = await channel.messages.fetch({ limit: 50 });
    const me = String(app?.client?.user?.id || '');
    let removed = 0;
    for (const msg of msgs.values()) {
      if (String(msg.id) === String(keepId)) continue;
      if (msg.deleted) continue;
      if (me && msg.author?.id && String(msg.author.id) !== me) continue;
      if (!Array.isArray(msg.components) || msg.components.length === 0) continue;
      if (!JSON.stringify(msg.components).includes(`${prefix}:toggle:`)) continue;
      if (typeof msg.delete !== 'function') continue;
      const ok = await msg
        .delete()
        .then(() => true)
        .catch(() => false);
      if (ok) removed += 1;
    }
    return removed;
  } catch (_) {
    return 0; // best-effort: never fail the panel post itself
  }
}

module.exports = { buildPanelPayload, buildInlinePayload, handleToggle, memberCount, roleCounts, sweepDuplicatePanels };
