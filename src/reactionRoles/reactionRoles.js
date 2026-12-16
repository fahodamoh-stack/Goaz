'use strict';

const { resolveEmoji, resolveEmojiText } = require('../utils/emoji');
const { describeError, warn } = require('../utils/errors');
const { buildPanelPayload, handleToggle, sweepDuplicatePanels } = require('./panelView');

const PANEL_TITLE = '🎨 Colors — الالوان';

class ReactionRoles {
  constructor(app) {
    this.app = app;
  }

  get map() {
    return this.app.config.reactionRoles; // roleId -> emojiId
  }

  roleIds() {
    return Object.keys(this.map);
  }

  entries() {
    return Object.entries(this.map).map(([roleId, emojiId]) => ({ roleId, emojiId }));
  }

  roleForEmoji(emojiId) {
    return Object.keys(this.map).find((r) => this.map[r] === String(emojiId)) || null;
  }

  // Components V2 payload: gold header + one accent-bar row per color role,
  // each row ending in a pill button whose label is the wearer count.
  async panelPayload(guild) {
    return buildPanelPayload(this.app, guild, { entries: this.entries(), prefix: 'color', title: PANEL_TITLE });
  }

  // Button presses on the panel: one color at a time (the classic behavior).
  handleToggle(interaction) {
    return handleToggle(this.app, interaction, {
      entries: this.entries(),
      prefix: 'color',
      title: PANEL_TITLE,
      exclusive: true,
    });
  }

  // Legacy plain-text rendering — still used to keep old saved panels alive.
  async panelContent(guild) {
    const lines = [];
    for (const [roleId, emojiId] of Object.entries(this.map)) {
      const emoji = await resolveEmojiText(this.app.client, emojiId, guild);
      lines.push(`❖│<@&${roleId}>˚₊⊹ ${emoji}`.trimEnd());
    }
    return lines.join('\n');
  }

  async addReactions(message, guild) {
    for (const emojiId of Object.values(this.map)) {
      try {
        await message.react(await resolveEmoji(this.app.client, emojiId, guild));
      } catch (err) {
        warn('reactionRoles', `could not add reaction ${emojiId}`, err);
      }
    }
  }

  savedLocation() {
    const { store, config } = this.app;
    return {
      messageId: store.getPath('colorsPanel.messageId') || store.getPath('messages.reactionRoles'),
      channelId:
        store.getPath('messages.reactionRolesChannel') || store.getPath('colorsPanel.channelId') || config.channels.reactionRoles,
    };
  }

  // Manual .color/.clr: send the V2 panel in the current channel, save it,
  // delete the previous panel. Buttons replace reactions on the new panel.
  async sendPanel(channel) {
    const { store, client } = this.app;
    const old = this.savedLocation();
    const sent = await channel.send(await this.panelPayload(channel.guild));
    if (old.messageId && old.channelId && !(old.messageId === sent.id)) {
      try {
        const ch = client.channels.cache.get(old.channelId) || (await client.channels.fetch(old.channelId));
        await (await ch.messages.fetch(old.messageId)).delete();
      } catch (_) { /* old panel already gone */ }
    }
    const swept = await sweepDuplicatePanels(this.app, channel, sent.id, 'color');
    if (swept) console.log(`[reactionRoles] swept ${swept} duplicate color panel(s) out of the channel`);
    store.setPath('colorsPanel', { messageId: sent.id, channelId: channel.id, roles: this.roleIds() });
    store.setPath('messages.reactionRoles', sent.id);
    store.setPath('messages.reactionRolesChannel', channel.id);
    return sent;
  }

  // Startup: update an existing panel only. Never creates one.
  async refreshPanel() {
    const { client } = this.app;
    const { messageId, channelId } = this.savedLocation();
    if (!messageId) {
      console.log('[reactionRoles] no saved color panel; not sending a new one (use .color)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(channelId) || (await client.channels.fetch(channelId));
      const message = await channel.messages.fetch(messageId);
      try {
        await message.edit(await this.panelPayload(channel.guild));
        return 'updated';
      } catch (v2err) {
        // An old plain-text panel cannot always be converted to Components V2:
        // keep it alive with the classic text lines and its reactions instead.
        const content = await this.panelContent(channel.guild);
        if (message.content !== content) await message.edit({ content, allowedMentions: { parse: [], roles: this.roleIds() } });
        for (const emojiId of Object.values(this.map)) {
          const has = message.reactions?.cache?.some?.((r) => r.emoji.id === emojiId && r.me);
          if (!has) {
            try {
              await message.react(await resolveEmoji(client, emojiId, channel.guild));
            } catch (err) {
              warn('reactionRoles', `could not restore reaction ${emojiId}`, err);
            }
          }
        }
        return 'updated';
      }
    } catch (err) {
      warn('reactionRoles', `saved color panel ${messageId} could not be refreshed (it is not re-sent)`, err);
      return 'missing';
    }
  }

  isPanel(message) {
    const { messageId, channelId } = this.savedLocation();
    return Boolean(messageId) && message.id === messageId && (message.channelId || message.channel?.id) === channelId;
  }

  async roleOp(member, roleId, op) {
    try {
      await member.roles[op](roleId, 'Color reaction role');
      return true;
    } catch (err) {
      const hint = err.code === 50013 ? 'missing Manage Roles or the role is above my highest role' : describeError(err);
      warn('reactionRoles', `role ${roleId} ${op} failed for ${member.id}: ${hint}`);
      return false;
    }
  }

  async onAdd(reaction, user) {
    if (user.bot) return null;
    if (reaction.partial) reaction = await reaction.fetch().catch(() => reaction);
    const message = reaction.message.partial ? await reaction.message.fetch().catch(() => reaction.message) : reaction.message;
    if (!this.isPanel(message)) return null;
    const roleId = this.roleForEmoji(reaction.emoji.id);
    if (!roleId) return null;
    const guild = message.guild;
    const member = await guild.members.fetch(user.id).catch(() => null);
    if (!member) return null;
    const result = { granted: await this.roleOp(member, roleId, 'add'), removed: [], reactionsRemoved: [] };
    for (const other of this.roleIds()) {
      if (other === roleId || !member.roles.cache.has(other)) continue;
      if (await this.roleOp(member, other, 'remove')) result.removed.push(other);
    }
    for (const r of message.reactions.cache.values()) {
      if (r.emoji.id === reaction.emoji.id || !this.roleForEmoji(r.emoji.id)) continue;
      try {
        await r.users.remove(user.id);
        result.reactionsRemoved.push(r.emoji.id);
      } catch (err) {
        warn('reactionRoles', `could not remove reaction ${r.emoji.id} of ${user.id}`, err);
      }
    }
    return result;
  }

  async onRemove(reaction, user) {
    if (user.bot) return null;
    if (reaction.partial) reaction = await reaction.fetch().catch(() => reaction);
    const message = reaction.message.partial ? await reaction.message.fetch().catch(() => reaction.message) : reaction.message;
    if (!this.isPanel(message)) return null;
    const roleId = this.roleForEmoji(reaction.emoji.id);
    if (!roleId) return null;
    const member = await message.guild.members.fetch(user.id).catch(() => null);
    if (!member || !member.roles.cache.has(roleId)) return null;
    return { removed: await this.roleOp(member, roleId, 'remove') };
  }
}

module.exports = { ReactionRoles };
