'use strict';

const { buildInlinePayload, handleToggle, sweepDuplicatePanels } = require('../reactionRoles/panelView');
const { warn } = require('../utils/errors');

const TITLE = '🎮 Games — الالعاب';
const FINGERPRINT_PATH = 'gamesPanel.seededFrom';

function configEntries(app) {
  return (app.config.games?.roles || []).map((e) => ({ roleId: String(e.roleId), emojiId: String(e.emojiId) }));
}

// Stable key for a games list (the config keeps intentional duplicates).
function entryFingerprint(entries) {
  return JSON.stringify((entries || []).map((e) => [String(e.roleId), String(e.emojiId)]));
}

// The games roles panel: every role on one line with all the count pills side
// by side underneath (the color panel keeps one row per role). Entries live in
// the store so an admin can add/remove/retag them at runtime with .games.
class GamesPanel {
  constructor(app) {
    this.app = app;
    this.migration = this.syncConfigSeed();
  }

  // Seed the configured role/emoji pairs on first run, and re-seed when the
  // config.json games list changes (runtime .games edits survive restarts and
  // config changes are the only thing that re-syncs the list). Legacy stores
  // seeded before the fingerprint was recorded are re-seeded once after a
  // pre-migration backup; a second run is a no-op with no extra backup.
  syncConfigSeed() {
    const store = this.app.store;
    const seed = configEntries(this.app);
    const seedKey = entryFingerprint(seed);
    const current = store.getPath('gamesPanel.entries');
    const recorded = store.getPath(FINGERPRINT_PATH);
    const result = { changed: false, backup: null };
    if (current == null) {
      store.setPath('gamesPanel.entries', seed);
      store.setPath(FINGERPRINT_PATH, seedKey);
      return result;
    }
    if (recorded === seedKey) return result;
    if (entryFingerprint(current) === seedKey) {
      store.setPath(FINGERPRINT_PATH, seedKey);
      return result;
    }
    try {
      result.backup = typeof store.backupNow === 'function' ? store.backupNow('pre-games-seed-sync') : null;
    } catch (err) {
      warn('games', 'pre-sync backup failed', err);
    }
    store.setPath('gamesPanel.entries', seed);
    store.setPath(FINGERPRINT_PATH, seedKey);
    result.changed = true;
    const backup = result.backup ? ` (backup: ${require('path').basename(result.backup)})` : '';
    console.log(`[games] panel entries synced from config (${(current || []).length} -> ${seed.length})${backup}`);
    return result;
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
