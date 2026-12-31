'use strict';

// Admin-built reaction-role panels. Unlike the fixed colour panel in
// ./reactionRoles.js (one panel, one role at a time, seeded from config.json),
// this is the general system: an admin opens any number of panels, each with
// its own message and its own emoji -> role list. A member gets a role by
// reacting and loses it by removing the reaction. Everything lives in the
// store, so panels survive restarts, and every sync prunes entries whose role
// no longer exists and re-renders the message.

const { warn } = require('../utils/errors');
const { canSelfAssignRole } = require('../utils/permissions');
const { resolveEmoji, isRawId } = require('../utils/emoji');

// Discord allows 20 reactions on one message.
const MAX_ENTRIES = 20;
const MODES = new Set(['multi', 'single']);
const DEFAULT_TITLE = 'Roles — الرتب';

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function normalize(panel) {
  if (!isPlainObject(panel)) return null;
  const entries = Array.isArray(panel.entries)
    ? panel.entries
        .filter((e) => isPlainObject(e) && e.roleId && e.emojiId !== undefined && e.emojiId !== null)
        .map((e) => ({ roleId: String(e.roleId), emojiId: String(e.emojiId) }))
    : [];
  return {
    messageId: String(panel.messageId || ''),
    channelId: String(panel.channelId || ''),
    title: String(panel.title || DEFAULT_TITLE),
    mode: MODES.has(panel.mode) ? panel.mode : 'multi',
    entries,
    createdAt: Number(panel.createdAt) || 0,
    missing: Boolean(panel.missing),
  };
}

// Reaction emoji -> the key an entry is stored under: the custom emoji id when
// there is one, otherwise the unicode glyph itself.
function reactionKey(emoji) {
  if (!emoji) return '';
  if (emoji.id) return String(emoji.id);
  return String(emoji.name || '');
}

class RolePanels {
  constructor(app) {
    this.app = app;
  }

  get raw() {
    const panels = this.app.store.getPath('rolePanels.panels', null);
    return isPlainObject(panels) ? panels : {};
  }

  saveRaw(panels) {
    this.app.store.setPath('rolePanels.panels', panels);
  }

  panels() {
    return Object.values(this.raw)
      .map(normalize)
      .filter(Boolean)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  get(messageId) {
    const found = this.raw[String(messageId)];
    return found ? normalize(found) : null;
  }

  // The panel an admin most likely means when they leave the id out.
  latest() {
    return this.panels()[0] || null;
  }

  find(messageId) {
    return messageId ? this.get(messageId) : this.latest();
  }

  store(panel) {
    const panels = { ...this.raw };
    panels[panel.messageId] = { ...panel };
    this.saveRaw(panels);
    return normalize(panel);
  }

  drop(messageId) {
    const panels = { ...this.raw };
    const existed = Boolean(panels[String(messageId)]);
    delete panels[String(messageId)];
    if (existed) this.saveRaw(panels);
    return existed;
  }

  guild() {
    const client = this.app.client;
    const id = this.app.guildId;
    return (id && client.guilds?.cache?.get?.(id)) || client.guilds?.cache?.first?.() || null;
  }

  // Plain names, never <@&…>: a panel must never ping a role.
  content(panel, guild) {
    const lines = [`# ${panel.title}`];
    if (!panel.entries.length) {
      lines.push('_No roles yet — an admin can add one._');
    } else {
      for (const entry of panel.entries) {
        const name = guild?.roles?.cache?.get?.(entry.roleId)?.name || `role ${entry.roleId}`;
        lines.push(`${entry.emojiId} — **${name}**`);
      }
    }
    lines.push('');
    lines.push(
      panel.mode === 'single'
        ? 'React to take the role (one at a time), remove the reaction to drop it.'
        : 'React to take the role, remove the reaction to drop it.',
    );
    return lines.join('\n');
  }

  async channel(panel) {
    const client = this.app.client;
    const id = panel.channelId;
    if (!id) return null;
    return client.channels?.cache?.get?.(id) || (await client.channels?.fetch?.(id).catch(() => null)) || null;
  }

  async create({ channel, title, mode } = {}) {
    if (!channel || typeof channel.send !== 'function') return { ok: false, reason: 'Channel not found.' };
    const panel = {
      messageId: '',
      channelId: String(channel.id),
      title: String(title || DEFAULT_TITLE).slice(0, 100),
      mode: MODES.has(mode) ? mode : 'multi',
      entries: [],
      createdAt: Date.now(),
      missing: false,
    };
    const sent = await channel.send({ content: this.content(panel, channel.guild), allowedMentions: { parse: [] } });
    panel.messageId = String(sent.id);
    return { ok: true, panel: this.store(panel), message: sent };
  }

  // Validate one emoji -> role entry. Returns {ok, emojiId, reason}.
  async validateEntry(guild, roleId, emojiInput) {
    const role = guild?.roles?.cache?.get?.(String(roleId)) || null;
    const allowed = canSelfAssignRole(this.app, guild, role);
    if (!allowed.ok) return { ok: false, reason: allowed.reason };
    const raw = String(emojiInput || '').trim();
    if (!raw) return { ok: false, reason: 'Give an emoji.' };
    // A custom emoji arrives as <:name:id>, <a:name:id> or a bare id; anything
    // else is a unicode glyph and is stored as typed.
    const custom = raw.match(/^<a?:\w+:(\d+)>$/);
    const emojiId = custom ? custom[1] : isRawId(raw) ? raw : raw;
    if (custom || isRawId(raw)) {
      const resolved = await resolveEmoji(this.app.client, emojiId, guild);
      if (isRawId(resolved) && String(resolved) === String(emojiId)) {
        // Unresolvable: keep it only if it is a guild/application emoji we can
        // still react with. resolveEmoji returns the raw id when unknown.
        const known =
          guild?.emojis?.cache?.has?.(emojiId) || this.app.client?.application?.emojis?.cache?.has?.(emojiId);
        if (!known) return { ok: false, reason: 'I cannot use that emoji — add it to the server or the app first.' };
      }
      return { ok: true, emojiId: String(emojiId) };
    }
    if (raw.length > 32) return { ok: false, reason: 'That does not look like an emoji.' };
    return { ok: true, emojiId: raw };
  }

  async addEntry(messageId, roleId, emojiInput) {
    const panel = this.find(messageId);
    if (!panel) return { ok: false, reason: 'No reaction-role panel found. Create one first.' };
    const guild = this.guild();
    if (!guild) return { ok: false, reason: 'Server not available.' };
    const checked = await this.validateEntry(guild, roleId, emojiInput);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    if (panel.entries.some((e) => e.roleId === String(roleId))) {
      return { ok: false, reason: 'That role is already on this panel.' };
    }
    if (panel.entries.some((e) => e.emojiId === checked.emojiId)) {
      return { ok: false, reason: 'That emoji is already used on this panel.' };
    }
    if (panel.entries.length >= MAX_ENTRIES) {
      return { ok: false, reason: `A panel holds at most ${MAX_ENTRIES} roles.` };
    }
    panel.entries = [...panel.entries, { roleId: String(roleId), emojiId: checked.emojiId }];
    const saved = this.store(panel);
    await this.sync(saved.messageId);
    return { ok: true, panel: this.get(saved.messageId) };
  }

  async removeEntry(messageId, roleId) {
    const panel = this.find(messageId);
    if (!panel) return { ok: false, reason: 'No reaction-role panel found.' };
    const entry = panel.entries.find((e) => e.roleId === String(roleId));
    if (!entry) return { ok: false, reason: 'That role is not on this panel.' };
    panel.entries = panel.entries.filter((e) => e.roleId !== String(roleId));
    const saved = this.store(panel);
    await this.dropReaction(saved, entry.emojiId);
    await this.sync(saved.messageId);
    return { ok: true, panel: this.get(saved.messageId) };
  }

  async removePanel(messageId, { deleteMessage = true } = {}) {
    const panel = this.find(messageId);
    if (!panel) return { ok: false, reason: 'No reaction-role panel found.' };
    if (deleteMessage) {
      const channel = await this.channel(panel);
      const message = await channel?.messages?.fetch?.(panel.messageId).catch(() => null);
      if (message && typeof message.delete === 'function') await message.delete().catch(() => null);
    }
    this.drop(panel.messageId);
    return { ok: true, panel };
  }

  async dropReaction(panel, emojiId) {
    const channel = await this.channel(panel);
    const message = await channel?.messages?.fetch?.(panel.messageId).catch(() => null);
    const reaction = this.findReaction(message, emojiId);
    if (!reaction) return false;
    try {
      if (typeof reaction.remove === 'function') await reaction.remove();
      else if (reaction.users?.remove) await reaction.users.remove(this.app.client.user?.id);
      return true;
    } catch (err) {
      warn('rolePanels', `could not remove the ${emojiId} reaction from panel ${panel.messageId}`, err);
      return false;
    }
  }

  findReaction(message, emojiId) {
    const cache = message?.reactions?.cache;
    if (!cache) return null;
    const key = String(emojiId);
    for (const [id, reaction] of cache) {
      if (String(id) === key) return reaction;
      const emoji = reaction?.emoji;
      if (emoji && (String(emoji.id || '') === key || String(emoji.name || '') === key)) return reaction;
    }
    return null;
  }

  // Re-render one panel: prune dead roles, edit the message, make the bot's
  // reactions match the entries exactly.
  async sync(messageId) {
    const panel = this.get(messageId);
    if (!panel) return 'none';
    const guild = this.guild();
    let changed = false;
    if (guild) {
      const before = panel.entries.length;
      panel.entries = panel.entries.filter((e) => guild.roles.cache.has(e.roleId));
      changed = panel.entries.length !== before;
    }
    const channel = await this.channel(panel);
    const message = await channel?.messages?.fetch?.(panel.messageId).catch(() => null);
    if (!message) {
      panel.missing = true;
      this.store(panel);
      console.log(`[rolePanels] panel ${panel.messageId} is gone from its channel; it is kept, not re-sent`);
      return 'missing';
    }
    panel.missing = false;
    this.store(panel);
    const content = this.content(panel, guild);
    if (message.content !== content) {
      try {
        await message.edit({ content, allowedMentions: { parse: [] } });
      } catch (err) {
        warn('rolePanels', `could not edit panel ${panel.messageId}`, err);
        return 'failed';
      }
    }
    await this.syncReactions(message, panel, guild);
    return changed ? 'pruned' : 'updated';
  }

  async syncReactions(message, panel, guild) {
    const wanted = new Map(panel.entries.map((e) => [e.emojiId, e]));
    for (const [key, reaction] of [...(message.reactions?.cache || new Map())]) {
      const id = String(key);
      if (wanted.has(id)) continue;
      // A reaction the bot added for an entry that no longer exists.
      if (!reaction?.me) continue;
      try {
        if (typeof reaction.remove === 'function') await reaction.remove();
        else if (reaction.users?.remove) await reaction.users.remove(this.app.client.user?.id);
      } catch (err) {
        warn('rolePanels', `could not clear the stale ${id} reaction on ${panel.messageId}`, err);
      }
    }
    for (const entry of panel.entries) {
      if (this.findReaction(message, entry.emojiId)) continue;
      try {
        const emoji = await resolveEmoji(this.app.client, entry.emojiId, guild);
        await message.react(emoji);
      } catch (err) {
        warn('rolePanels', `could not add the ${entry.emojiId} reaction to ${panel.messageId}`, err);
      }
    }
  }

  // Startup + hourly: refresh every panel. Never creates one.
  async refreshAll() {
    const panels = this.panels();
    let updated = 0;
    for (const panel of panels) {
      const result = await this.sync(panel.messageId);
      if (result === 'updated' || result === 'pruned') updated += 1;
    }
    return { total: panels.length, updated };
  }

  // A role was deleted or changed: prune it everywhere and re-render the panels
  // that used it.
  async onRoleGone(roleId) {
    const id = String(roleId);
    let touched = 0;
    for (const panel of this.panels()) {
      if (!panel.entries.some((e) => e.roleId === id)) continue;
      panel.entries = panel.entries.filter((e) => e.roleId !== id);
      this.store(panel);
      touched += 1;
    }
    for (const panel of this.panels()) await this.sync(panel.messageId);
    return touched;
  }

  async onRoleUpdated(roleId) {
    const id = String(roleId);
    const panels = this.panels().filter((p) => p.entries.some((e) => e.roleId === id));
    for (const panel of panels) await this.sync(panel.messageId);
    return panels.length;
  }

  entryFor(panel, emoji) {
    const key = reactionKey(emoji);
    return panel.entries.find((e) => e.emojiId === key) || null;
  }

  async changeRole(member, roleId, op) {
    const guild = member?.guild;
    const role = guild?.roles?.cache?.get?.(String(roleId)) || null;
    const allowed = canSelfAssignRole(this.app, guild, role);
    if (!allowed.ok) {
      warn('rolePanels', `refusing ${op} of role ${roleId} for ${member?.id}: ${allowed.reason}`);
      return { ok: false, reason: allowed.reason };
    }
    try {
      await member.roles[op](String(roleId), 'Reaction role');
      return { ok: true };
    } catch (err) {
      const hint = err?.code === 50013 ? 'my role is probably below it' : 'the role could not be changed';
      warn('rolePanels', `role ${roleId} ${op} failed for ${member?.id}: ${err?.message || err}`);
      return { ok: false, reason: hint };
    }
  }

  async resolvePanel(reaction) {
    if (reaction?.partial) reaction = await reaction.fetch().catch(() => reaction);
    let message = reaction?.message;
    if (message?.partial) message = await message.fetch().catch(() => message);
    if (!message) return null;
    const panel = this.get(message.id);
    if (!panel) return null;
    return { panel, message };
  }

  async onAdd(reaction, user) {
    if (user?.bot) return null;
    const found = await this.resolvePanel(reaction);
    if (!found) return null;
    const { panel, message } = found;
    const entry = this.entryFor(panel, reaction.emoji);
    if (!entry) {
      // A stray reaction on our panel: take it off again so the message keeps
      // showing exactly the roles it offers.
      try {
        if (typeof reaction.users?.remove === 'function') await reaction.users.remove(user.id);
      } catch (err) {
        warn('rolePanels', `could not clear an unknown reaction of ${user.id}`, err);
      }
      return { ignored: true };
    }
    const guild = message.guild || this.guild();
    const member = await guild?.members?.fetch?.(user.id).catch(() => null);
    if (!member) return null;
    if (member.roles.cache.has(entry.roleId)) return { granted: false, reason: 'already' };
    const result = await this.changeRole(member, entry.roleId, 'add');
    const removed = [];
    if (result.ok && panel.mode === 'single') {
      for (const other of panel.entries) {
        if (other.roleId === entry.roleId || !member.roles.cache.has(other.roleId)) continue;
        if ((await this.changeRole(member, other.roleId, 'remove')).ok) removed.push(other.roleId);
      }
    }
    return { granted: result.ok, roleId: entry.roleId, removed, reason: result.reason };
  }

  async onRemove(reaction, user) {
    if (user?.bot) return null;
    const found = await this.resolvePanel(reaction);
    if (!found) return null;
    const { panel, message } = found;
    const entry = this.entryFor(panel, reaction.emoji);
    if (!entry) return null;
    const guild = message.guild || this.guild();
    const member = await guild?.members?.fetch?.(user.id).catch(() => null);
    if (!member || !member.roles.cache.has(entry.roleId)) return null;
    const result = await this.changeRole(member, entry.roleId, 'remove');
    return { removed: result.ok ? [entry.roleId] : [], reason: result.reason };
  }
}

module.exports = { RolePanels, MAX_ENTRIES, DEFAULT_TITLE };
