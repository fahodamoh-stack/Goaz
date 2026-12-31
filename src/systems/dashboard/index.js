'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelSelectMenuBuilder,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  RoleSelectMenuBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} = require('discord.js');
const { SECTIONS, buildEntries } = require('./spec');
const { Overrides } = require('./overrides');
const { isSuperuserOrOwner } = require('../../utils/permissions');
const { configureEmbedStyle } = require('../../utils/embedStyle');
const { warn } = require('../../utils/errors');

// One settings hub for the whole bot. The cards are generated from the entry
// list in spec.js, so a setting that exists in config.json (or in the database
// layer) shows up here without extra UI code. Every change is written straight
// away and applied to the live app.
const PAGE_SIZE = 18;
const SELECTABLE_CHANNELS = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
  ChannelType.GuildCategory,
  ChannelType.GuildForum,
];

const EPHEMERAL = MessageFlags.Ephemeral;

function clip(text, max = 100) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function sectionById(id) {
  return SECTIONS.find((s) => s.id === id) || SECTIONS[0];
}

/** Current value of one setting, rendered for a card. */
function formatValue(app, entry) {
  let value;
  try {
    value = entry.read(app);
  } catch (err) {
    warn('dashboard', `could not read ${entry.key}`, err);
    return '`unavailable`';
  }
  switch (entry.kind) {
    case 'channel':
      return value ? `<#${value}>` : '`not set`';
    case 'role':
      return value ? `<@&${value}>` : '`not set`';
    case 'bool':
      return value ? '`on`' : '`off`';
    case 'number':
      return Number.isFinite(Number(value)) ? `\`${value}\`` : '`not set`';
    case 'channelList': {
      const list = Array.isArray(value) ? value : [];
      return list.length ? list.map((id) => `<#${id}>`).join(' ') : '`empty`';
    }
    case 'userList': {
      const list = Array.isArray(value) ? value : [];
      return list.length ? list.map((id) => `<@${id}>`).join(' ') : '`empty`';
    }
    case 'textList': {
      const list = Array.isArray(value) ? value : [];
      return list.length ? list.map((item) => `\`${clip(item, 40)}\``).join(' ') : '`empty`';
    }
    case 'text':
      return value ? `\`${clip(value, 80)}\`` : '`not set`';
    default:
      return '`—`';
  }
}

class Dashboard {
  constructor(app) {
    this.app = app;
    this.entries = buildEntries(app);
    this.overrides = new Overrides(app, this.entries);
    this.overrides.applyStored();
    configureEmbedStyle(app.config);
  }

  entriesFor(sectionId) {
    return this.entries.filter((entry) => entry.section === sectionId);
  }

  entry(key) {
    return this.entries.find((entry) => entry.key === key) || null;
  }

  // ----- payloads -----

  homePayload(uid, notice = '') {
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Dashboard')
      .setDescription(
        [notice, 'Everything here saves the moment you change it. Only superusers can open this.']
          .filter(Boolean)
          .join('\n'),
      )
      .setFooter({ text: 'Glory' });
    SECTIONS.forEach((section, index) => {
      const count = this.entriesFor(section.id).length;
      embed.addFields({
        name: `${index + 1}. ${section.title}`,
        value: `${section.blurb}\n\`${count}\` setting${count === 1 ? '' : 's'}`,
        inline: false,
      });
    });
    const select = new StringSelectMenuBuilder()
      .setCustomId(`dash:sec:${uid}`)
      .setPlaceholder('Open a section')
      .addOptions(
        SECTIONS.map((section) => ({
          label: section.title,
          value: section.id,
          description: clip(section.blurb, 100),
        })),
      );
    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`dash:home:${uid}`).setLabel('Refresh').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`dash:close:${uid}`).setLabel('Close').setStyle(ButtonStyle.Danger),
    );
    return { embeds: [embed], components: [new ActionRowBuilder().addComponents(select), buttons] };
  }

  sectionPayload(uid, sectionId, { page = 0, focus = null, notice = '' } = {}) {
    const app = this.app;
    const section = sectionById(sectionId);
    const all = this.entriesFor(section.id);
    const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    const current = Math.min(Math.max(0, page), pages - 1);
    const visible = all.slice(current * PAGE_SIZE, current * PAGE_SIZE + PAGE_SIZE);
    const focused = focus ? this.entry(focus) : null;

    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle(section.title)
      .setDescription(
        [
          notice,
          section.blurb,
          pages > 1 ? `Page ${current + 1}/${pages} · ${all.length} settings` : `${all.length} settings`,
          'Changes save immediately.',
        ]
          .filter(Boolean)
          .join('\n'),
      )
      .setFooter({ text: 'Glory' });
    for (const entry of visible) {
      const custom = entry.locked ? ' · fixed' : this.overrides.has(entry.key) ? ' · custom' : '';
      embed.addFields({
        name: `${entry.label}${focused && focused.key === entry.key ? ' ◂' : ''}`,
        value: `${formatValue(app, entry)}${custom}`,
        inline: false,
      });
    }
    if (!visible.length) embed.addFields({ name: 'No settings', value: 'This section is empty.', inline: false });

    const rows = [
      new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(`dash:set:${uid}:${section.id}`)
          .setPlaceholder('Choose a setting to change')
          .addOptions(
            visible.map((entry) => ({
              label: clip(entry.label, 100),
              value: clip(entry.key, 100),
              description: clip(formatValue(app, entry).replace(/[`<>#@&]/g, ''), 100) || 'not set',
              default: Boolean(focused && focused.key === entry.key),
            })),
          ),
      ),
    ];

    const editor = focused ? this.editorRow(uid, focused) : null;
    if (editor) rows.push(editor);
    const remover = focused ? this.removerRow(uid, focused) : null;
    if (remover) rows.push(remover);

    const nav = new ActionRowBuilder();
    if (pages > 1) {
      nav.addComponents(
        new ButtonBuilder()
          .setCustomId(`dash:page:${uid}:${section.id}:${current - 1}`)
          .setLabel('Previous')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(current === 0),
        new ButtonBuilder()
          .setCustomId(`dash:page:${uid}:${section.id}:${current + 1}`)
          .setLabel('Next')
          .setStyle(ButtonStyle.Secondary)
          .setDisabled(current >= pages - 1),
      );
    }
    nav.addComponents(
      new ButtonBuilder().setCustomId(`dash:home:${uid}`).setLabel('Sections').setStyle(ButtonStyle.Secondary),
      new ButtonBuilder().setCustomId(`dash:close:${uid}`).setLabel('Close').setStyle(ButtonStyle.Danger),
    );
    rows.push(nav);

    return { embeds: [embed], components: rows };
  }

  editorRow(uid, entry) {
    if (entry.locked) return null;
    const customId = `dash:apply:${uid}:${entry.key}`;
    if (entry.kind === 'channel' || entry.kind === 'channelList') {
      return new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId(customId)
          .setPlaceholder(entry.kind === 'channel' ? 'Pick a room' : 'Add a room')
          .setChannelTypes(SELECTABLE_CHANNELS)
          .setMinValues(1)
          .setMaxValues(1),
      );
    }
    if (entry.kind === 'role') {
      return new ActionRowBuilder().addComponents(
        new RoleSelectMenuBuilder().setCustomId(customId).setPlaceholder('Pick a role').setMinValues(1).setMaxValues(1),
      );
    }
    if (entry.kind === 'userList') {
      return new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId(customId)
          .setPlaceholder('Add a member')
          .setMinValues(1)
          .setMaxValues(1),
      );
    }
    if (entry.kind === 'bool') {
      const on = Boolean(entry.read(this.app));
      return new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`dash:bool:${uid}:${entry.key}:1`)
          .setLabel('On')
          .setStyle(on ? ButtonStyle.Success : ButtonStyle.Secondary),
        new ButtonBuilder()
          .setCustomId(`dash:bool:${uid}:${entry.key}:0`)
          .setLabel('Off')
          .setStyle(on ? ButtonStyle.Secondary : ButtonStyle.Danger),
        new ButtonBuilder()
          .setCustomId(`dash:clear:${uid}:${entry.key}`)
          .setLabel('Reset')
          .setStyle(ButtonStyle.Secondary),
      );
    }
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`dash:modal:${uid}:${entry.key}`)
        .setLabel(entry.kind === 'textList' ? 'Edit list' : 'Set value')
        .setStyle(ButtonStyle.Primary),
    );
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`dash:clear:${uid}:${entry.key}`)
        .setLabel('Reset')
        .setStyle(ButtonStyle.Secondary),
    );
    return row;
  }

  removerRow(uid, entry) {
    const current = entry.read(this.app);
    const list = Array.isArray(current) ? current : [];
    if (!list.length) return null;
    const customId = `dash:rm:${uid}:${entry.key}`;
    if (entry.kind === 'channelList') {
      return new ActionRowBuilder().addComponents(
        new ChannelSelectMenuBuilder()
          .setCustomId(customId)
          .setPlaceholder('Remove a room')
          .setChannelTypes(SELECTABLE_CHANNELS)
          .setMinValues(1)
          .setMaxValues(1),
      );
    }
    if (entry.kind === 'userList') {
      return new ActionRowBuilder().addComponents(
        new UserSelectMenuBuilder()
          .setCustomId(customId)
          .setPlaceholder('Remove a member')
          .setMinValues(1)
          .setMaxValues(1),
      );
    }
    if (entry.kind === 'textList') {
      return new ActionRowBuilder().addComponents(
        new StringSelectMenuBuilder()
          .setCustomId(customId)
          .setPlaceholder('Remove an entry')
          .addOptions(
            list.slice(0, 25).map((item, index) => ({
              label: clip(item, 100),
              value: String(index),
            })),
          ),
      );
    }
    return null;
  }

  modalFor(uid, entry) {
    const current = entry.read(this.app);
    const value =
      entry.kind === 'textList'
        ? Array.isArray(current)
          ? current.join('\n')
          : ''
        : current === undefined || current === null
          ? ''
          : String(current);
    const long = entry.kind === 'textList' || (entry.maxLen || 0) > 60;
    const input = new TextInputBuilder()
      .setCustomId('value')
      .setLabel(clip(entry.label, 45))
      .setStyle(long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(false)
      .setValue(clip(value, 1000));
    if (entry.hint) input.setPlaceholder(clip(entry.hint, 100));
    return new ModalBuilder()
      .setCustomId(`dash:save:${uid}:${entry.key}`)
      .setTitle(clip(entry.label, 45))
      .addComponents(new ActionRowBuilder().addComponents(input));
  }

  // ----- interaction handling -----

  async handleInteraction(interaction) {
    const raw = String(interaction.customId || '');
    if (!raw.startsWith('dash:')) return false;
    const parts = raw.split(':');
    const action = parts[1];
    const owner = parts[2];
    const key = parts[3];
    const extra = parts[4];

    if (!interaction.user || String(interaction.user.id) !== String(owner)) {
      await this.deny(interaction, 'This dashboard belongs to someone else. Run `.dash` yourself.');
      return true;
    }
    const member =
      interaction.member || (await interaction.guild?.members?.fetch(interaction.user.id).catch(() => null)) || null;
    if (!isSuperuserOrOwner(this.app, member)) {
      await this.deny(interaction, "You don't have permission!");
      return true;
    }

    try {
      switch (action) {
        case 'home':
          await interaction.update(this.homePayload(owner));
          return true;
        case 'close': {
          if (typeof interaction.message?.delete === 'function') await interaction.message.delete().catch(() => {});
          else await interaction.update({ content: 'Dashboard closed.', embeds: [], components: [] });
          return true;
        }
        case 'sec':
          await interaction.update(this.sectionPayload(owner, interaction.values?.[0]));
          return true;
        case 'set':
          await interaction.update(this.sectionPayload(owner, key, { focus: interaction.values?.[0] || null }));
          return true;
        case 'page':
          await interaction.update(this.sectionPayload(owner, key, { page: Number(extra) || 0 }));
          return true;
        case 'apply':
        case 'rm': {
          const entry = this.entry(key);
          if (!entry) return this.expired(interaction);
          const value =
            action === 'rm'
              ? this.removeValue(entry, interaction.values?.[0])
              : this.coerce(entry, interaction.values?.[0], { append: true });
          const result = await this.save(entry, value);
          await interaction.update(
            this.sectionPayload(owner, entry.section, { focus: entry.key, notice: this.notice(entry, result) }),
          );
          return true;
        }
        case 'bool': {
          const entry = this.entry(key);
          if (!entry) return this.expired(interaction);
          const result = await this.save(entry, extra === '1');
          await interaction.update(
            this.sectionPayload(owner, entry.section, { focus: entry.key, notice: this.notice(entry, result) }),
          );
          return true;
        }
        case 'modal': {
          const entry = this.entry(key);
          if (!entry) return this.expired(interaction);
          await interaction.showModal(this.modalFor(owner, entry));
          return true;
        }
        case 'save': {
          const entry = this.entry(key);
          if (!entry) return this.expired(interaction);
          const text = interaction.fields?.getTextInputValue?.('value');
          const result = await this.save(entry, this.coerce(entry, text));
          await interaction.update(
            this.sectionPayload(owner, entry.section, { focus: entry.key, notice: this.notice(entry, result) }),
          );
          return true;
        }
        case 'clear': {
          const entry = this.entry(key);
          if (!entry) return this.expired(interaction);
          const result = this.overrides.clear(entry.key);
          if (result.ok) configureEmbedStyle(this.app.config);
          const notice = result.ok ? `Reset **${entry.label}** to its default.` : result.reason;
          await interaction.update(this.sectionPayload(owner, entry.section, { focus: entry.key, notice }));
          return true;
        }
        default:
          return false;
      }
    } catch (err) {
      warn('dashboard', `interaction ${raw} failed`, err);
      return true;
    }
  }

  removeValue(entry, raw) {
    const current = entry.read(this.app);
    const list = Array.isArray(current) ? [...current] : [];
    if (entry.kind === 'textList') {
      const index = Number(raw);
      if (Number.isInteger(index) && index >= 0 && index < list.length) list.splice(index, 1);
      return list;
    }
    const value = String(raw ?? '');
    return list.filter((item) => String(item) !== value);
  }

  coerce(entry, raw, { append = false } = {}) {
    if (entry.kind === 'number') return Number(String(raw ?? '').trim());
    if (entry.kind === 'bool') return raw === true || raw === 'true';
    if (entry.kind === 'textList') {
      return String(raw ?? '')
        .split(/[\n,]+/)
        .map((item) => item.trim())
        .filter(Boolean);
    }
    if (entry.kind === 'channelList' || entry.kind === 'userList') {
      const current = entry.read(this.app);
      const list = Array.isArray(current) ? [...current] : [];
      const value = String(raw ?? '').trim();
      if (!value) return list;
      if (append) {
        if (!list.includes(value) && list.length < (entry.maxItems || 50)) list.push(value);
        return list;
      }
      return [value];
    }
    return String(raw ?? '').trim();
  }

  async save(entry, value) {
    const result = await this.overrides.set(entry.key, value);
    if (result.ok && entry.key.startsWith('embedStyle')) configureEmbedStyle(this.app.config);
    return result;
  }

  notice(entry, result) {
    if (!result.ok) return result.reason || 'That value is not allowed.';
    return result.message || `Saved **${entry.label}**.`;
  }

  async expired(interaction) {
    await this.deny(interaction, 'That setting no longer exists. Run `.dash` again.');
    return true;
  }

  async deny(interaction, text) {
    const payload = { content: text, flags: EPHEMERAL, allowedMentions: { parse: [] } };
    try {
      if (interaction.replied || interaction.deferred) await interaction.followUp(payload);
      else await interaction.reply(payload);
    } catch (_) {
      /* interaction expired */
    }
  }

  async open(message) {
    return message.channel.send(this.homePayload(message.author.id)).catch((err) => {
      warn('dashboard', 'could not send the dashboard', err);
      return null;
    });
  }
}

module.exports = { Dashboard, formatValue, PAGE_SIZE };
