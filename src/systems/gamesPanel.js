'use strict';

const { buildInlinePayload, handleToggle, sweepDuplicatePanels } = require('../reactionRoles/panelView');
const { warn } = require('../utils/errors');

const TITLE = '🎮 Games — الالعاب';

// The games roles panel: every role on one line with all the count pills side
// by side underneath (the color panel keeps one row per role). Entries live in
// the store so an admin can add/remove/retag them at runtime with .games.
class GamesPanel {
  constructor(app) {
    this.app = app;
    // Seed the configured role/emoji pairs exactly once; after that the stored
    // list is the source of truth (so clearing it stays cleared).
    if (app.store.getPath('gamesPanel.entries') == null) {
      app.store.setPath(
        'gamesPanel.entries',
        (app.config.games?.roles || []).map((e) => ({ roleId: String(e.roleId), emojiId: String(e.emojiId) })),
      );
    }
  }

  get entries() {
    return this.app.store.getPath('gamesPanel.entries', []) || [];
  }

  set entries(value) {
    this.app.store.setPath('gamesPanel.entries', value);
  }

  savedLocation() {
    return {
      messageId: this.app.store.getPath('gamesPanel.messageId'),
      channelId: this.app.store.getPath('gamesPanel.channelId'),
    };
  }

  async panelPayload(guild) {
    return buildInlinePayload(this.app, guild, { entries: this.entries, prefix: 'games', title: TITLE });
  }

  // Button presses: game roles are independent (no exclusivity).
  handleToggle(interaction) {
    return handleToggle(this.app, interaction, {
      entries: this.entries,
      prefix: 'games',
      title: TITLE,
      exclusive: false,
      inline: true,
    });
  }

  async sendPanel(channel) {
    const { store, client } = this.app;
    const old = this.savedLocation();
    const sent = await channel.send(await this.panelPayload(channel.guild));
    if (old.messageId && old.channelId && old.messageId !== sent.id) {
      try {
        const ch = client.channels.cache.get(old.channelId) || (await client.channels.fetch(old.channelId));
        await (await ch.messages.fetch(old.messageId)).delete();
      } catch (_) { /* old panel already gone */ }
    }
    const swept = await sweepDuplicatePanels(this.app, channel, sent.id, 'games');
    if (swept) console.log(`[games] swept ${swept} duplicate games panel(s) out of the channel`);
    store.setPath('gamesPanel.messageId', sent.id);
    store.setPath('gamesPanel.channelId', channel.id);
    return sent;
  }

  // Repost the saved panel: delete old message, send a fresh one, save new IDs.
  async repostPanel() {
    const { client, store } = this.app;
    const old = this.savedLocation();
    if (!old.messageId || !old.channelId) {
      console.log('[games] no saved games panel; not sending a new one (use .games)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(old.channelId) || (await client.channels.fetch(old.channelId));
      const sent = await channel.send(await this.panelPayload(channel.guild));
      if (old.messageId && old.messageId !== sent.id) {
        try {
          const oldMsg = await channel.messages.fetch(old.messageId).catch(() => null);
          if (oldMsg) await oldMsg.delete();
        } catch (_) { /* old panel already gone */ }
      }
      const swept = await sweepDuplicatePanels(this.app, channel, sent.id, 'games');
      if (swept) console.log(`[games] swept ${swept} duplicate games panel(s) out of the channel`);
      store.setPath('gamesPanel.messageId', sent.id);
      store.setPath('gamesPanel.channelId', channel.id);
      return 'reposted';
    } catch (err) {
      warn('games', `saved games panel ${old.messageId} could not be reposted`, err);
      return 'missing';
    }
  }

  // Startup / hourly: update an existing panel only (one edit call, never a
  // delete + re-send). Never creates one.
  async refreshPanel() {
    const { client } = this.app;
    const { messageId, channelId } = this.savedLocation();
    if (!messageId) {
      console.log('[games] no saved games panel; not sending a new one (use .games)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(channelId) || (await client.channels.fetch(channelId));
      const message = await channel.messages.fetch(messageId);
      await message.edit(await this.panelPayload(channel.guild));
      return 'updated';
    } catch (err) {
      warn('games', `saved games panel ${messageId} could not be refreshed (it is not re-sent)`, err);
      return 'missing';
    }
  }

  add(roleId, emojiId) {
    roleId = String(roleId);
    if (this.entries.some((e) => e.roleId === roleId)) return false;
    this.entries = [...this.entries, { roleId, emojiId: String(emojiId) }];
    return true;
  }

  remove(roleId) {
    const before = this.entries.length;
    this.entries = this.entries.filter((e) => e.roleId !== String(roleId));
    return this.entries.length < before;
  }

  setEmoji(roleId, emojiId) {
    let changed = false;
    this.entries = this.entries.map((e) => {
      if (e.roleId !== String(roleId)) return e;
      changed = true;
      return { ...e, emojiId: String(emojiId) };
    });
    return changed;
  }

  // Keep the live panel in step after an edit (best effort — it may be gone).
  async syncPanel() {
    if (!this.savedLocation().messageId) return 'none';
    return this.refreshPanel();
  }
}

module.exports = { GamesPanel, TITLE };
