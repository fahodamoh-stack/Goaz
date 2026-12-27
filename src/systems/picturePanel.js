'use strict';

const { buildPanelPayload, handleToggle, sweepDuplicatePanels } = require('../reactionRoles/panelView');
const { warn } = require('../utils/errors');

const TITLE = 'Picture';
const DEFAULT_ROLE_ID = '1563058044856696932';
const DEFAULT_EMOJI_ID = '1579914660453552238';

// The Picture panel (.p): one stacked row exactly like the color panel —
// the panel emoji, a mention of the picture role, and a count pill button
// showing how many members currently wear the role. Pressing the pill
// toggles the role (take it if you don't have it, remove it if you do).
class PicturePanel {
  constructor(app) {
    this.app = app;
  }

  get roleId() {
    return String(this.app.config.pictureRoleId || DEFAULT_ROLE_ID);
  }

  get emojiId() {
    return String(this.app.config.emojis?.picturePill || DEFAULT_EMOJI_ID);
  }

  entries() {
    return [{ roleId: this.roleId, emojiId: this.emojiId }];
  }

  savedLocation() {
    return {
      messageId: this.app.store.getPath('picturePanel.messageId'),
      channelId: this.app.store.getPath('picturePanel.channelId'),
    };
  }

  async panelPayload(guild) {
    return buildPanelPayload(this.app, guild, { entries: this.entries(), prefix: 'picture', title: TITLE });
  }

  // Button presses toggle the picture role on the clicker.
  handleToggle(interaction) {
    return handleToggle(this.app, interaction, {
      entries: this.entries(),
      prefix: 'picture',
      title: TITLE,
      exclusive: false,
      inline: false,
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
      } catch (_) {
        /* old panel already gone */
      }
    }
    const swept = await sweepDuplicatePanels(this.app, channel, sent.id, 'picture');
    if (swept) console.log(`[picture] swept ${swept} duplicate picture panel(s) out of the channel`);
    store.setPath('picturePanel.messageId', sent.id);
    store.setPath('picturePanel.channelId', channel.id);
    return sent;
  }

  // Repost the saved panel: delete old message, send a fresh one, save new IDs.
  async repostPanel() {
    const { client, store } = this.app;
    const old = this.savedLocation();
    if (!old.messageId || !old.channelId) {
      console.log('[picture] no saved picture panel; not sending a new one (use .p)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(old.channelId) || (await client.channels.fetch(old.channelId));
      const sent = await channel.send(await this.panelPayload(channel.guild));
      if (old.messageId && old.messageId !== sent.id) {
        try {
          const oldMsg = await channel.messages.fetch(old.messageId).catch(() => null);
          if (oldMsg) await oldMsg.delete();
        } catch (_) {
          /* old panel already gone */
        }
      }
      const swept = await sweepDuplicatePanels(this.app, channel, sent.id, 'picture');
      if (swept) console.log(`[picture] swept ${swept} duplicate picture panel(s) out of the channel`);
      store.setPath('picturePanel.messageId', sent.id);
      store.setPath('picturePanel.channelId', channel.id);
      return 'reposted';
    } catch (err) {
      warn('picture', `saved picture panel ${old.messageId} could not be reposted`, err);
      return 'missing';
    }
  }

  // Startup / hourly: update an existing panel only (one edit call, never a
  // delete + re-send). Never creates one.
  async refreshPanel() {
    const { client } = this.app;
    const { messageId, channelId } = this.savedLocation();
    if (!messageId) {
      console.log('[picture] no saved picture panel; not sending a new one (use .p)');
      return 'none';
    }
    try {
      const channel = client.channels.cache.get(channelId) || (await client.channels.fetch(channelId));
      const message = await channel.messages.fetch(messageId);
      await message.edit(await this.panelPayload(channel.guild));
      return 'updated';
    } catch (err) {
      warn('picture', `saved picture panel ${messageId} could not be refreshed (it is not re-sent)`, err);
      return 'missing';
    }
  }
}

module.exports = { PicturePanel, TITLE, DEFAULT_ROLE_ID, DEFAULT_EMOJI_ID };
