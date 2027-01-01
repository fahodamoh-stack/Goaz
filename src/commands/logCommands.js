'use strict';

const { EmbedBuilder } = require('discord.js');
const { quick, adminReply, success } = require('../utils/reply');
const { isAdmin } = require('../utils/permissions');
const { LOG_KEYS } = require('../utils/settings');
const catalog = require('../logs/catalog');
const toggles = require('../logs/toggles');
const { clampDays } = require('../logs/stats');
const { buildStatsCard, parseStatsId, filterFor } = require('../logs/statsView');
const { writeCsvExport, parseDate } = require('../logs/export');

// Logging switches: one room per category, one key per event.
//   .logcat                     -> every category, its room and its state
//   .logcat members             -> the events of one category with their state
//   .logcat members #logs       -> route a category to a room
//   .logcat members off|on      -> switch a whole category off/on
//   .logevent <event> on|off    -> one event
//   .logevent <event> reset     -> back to the catalog default
const cat = 'Admin';

const channelFromToken = (guild, token) => {
  const m = token && (token.match(/^<#(\d+)>$/) || token.match(/^(\d{15,20})$/));
  return m ? guild.channels.cache.get(m[1]) || null : null;
};

function categoryLines(app) {
  return toggles
    .summary(app)
    .map((c) => {
      const room = c.channel ? `<#${c.channel}>` : '—';
      const state = c.enabled ? 'on' : 'off';
      const on = c.events.filter((e) => e.enabled).length;
      return `**${c.labelAr}** (${c.key}) · ${room} · ${state} · ${on}/${c.events.length}`;
    })
    .join('\n');
}

const logcat = {
  name: 'logcat',
  category: cat,
  description: 'Logging categories: room, on/off, and the events inside each one.',
  usage: 'logcat [category] [#channel|on|off]',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const key = (args[0] || '').toLowerCase();
    if (!key) {
      const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle('Log categories').setDescription(categoryLines(app));
      return adminReply(message, { embeds: [embed] });
    }
    const category = catalog.category(key);
    if (!category) return quick(message, `Unknown category. Available: ${catalog.CATEGORIES.map((c) => c.key).join(', ')}`);
    const action = (args[1] || '').toLowerCase();

    if (!action) {
      const lines = catalog
        .eventsOf(key)
        .map((e) => `${toggles.eventEnabled(app, e.id) ? 'on ' : 'off'} · \`${e.id}\` · ${e.labelAr}`)
        .join('\n');
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle(`Category ${category.labelAr}`)
        .setDescription(
          `${lines}\n\n**Room** ${toggles.categoryChannel(app, key) ? `<#${toggles.categoryChannel(app, key)}>` : '—'}`,
        );
      return adminReply(message, { embeds: [embed] });
    }

    if (action === 'off' || action === 'on') {
      toggles.setCategoryEnabled(app, key, action === 'on');
      return success(app, message);
    }
    const channel = channelFromToken(message.guild, args[1]);
    if (!channel) return quick(message, 'Mention the room or write on / off.');
    toggles.setCategoryChannel(app, key, channel.id);
    return success(app, message);
  },
};

const logevent = {
  name: 'logevent',
  category: cat,
  description: 'Switch one logging event on or off.',
  usage: 'logevent <event> <on|off|reset>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    if (!args.length) {
      const total = catalog.EVENT_IDS.length;
      return quick(message, `Events available: ${total}. Write .logcat to see the categories.`);
    }
    const id = args[0];
    const ev = catalog.event(id);
    if (!ev) return quick(message, `Unknown event: ${id}`);
    const action = (args[1] || '').toLowerCase();
    if (action === 'reset') {
      toggles.resetEvent(app, id);
      return success(app, message);
    }
    if (action !== 'on' && action !== 'off') return quick(message, 'Write on, off or reset.');
    toggles.setEventEnabled(app, id, action === 'on');
    return success(app, message);
  },
};

const logstatus = {
  name: 'logstatus',
  category: cat,
  description: 'How many log events are live right now, and the legacy rooms.',
  usage: 'logstatus',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message }) {
    const active = toggles.activeCount(app);
    const legacy = LOG_KEYS.filter((k) => app.settings.logChannel(k))
      .map((k) => `**${k}** <#${app.settings.logChannel(k)}>`)
      .join('\n');
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Log status')
      .setDescription(`**Active** ${active}/${catalog.EVENT_IDS.length}\n\n${categoryLines(app)}\n\n${legacy}`);
    return adminReply(message, { embeds: [embed] });
  },
};

// .modstats [days] [filter] — the filter card: who acted, how much, and who
// acted without a reason. The buttons re-render the same card in place.
const modstats = {
  name: 'modstats',
  category: cat,
  description: 'Moderation stats per moderator over a 7-365 day window, with the no-reason share.',
  usage: 'modstats [days] [all|warns|bans|kicks|timeouts|unbans|timeouts-removed|warns-removed|needs-a-reason]',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const days = clampDays(args[0] || 30);
    const filter = filterFor(String(args[1] || 'all').toLowerCase()).key;
    const card = buildStatsCard(app, { days, filter });
    return adminReply(message, { embeds: card.embeds, components: card.components });
  },
};

// A filter press: same card, same window, the pressed action type.
async function handleStatsComponent(app, interaction) {
  const parsed = parseStatsId(interaction.customId);
  if (!parsed) return false;
  const member = interaction.member;
  const allowed = member && (isAdmin(member, app) || member.id === interaction.guild?.ownerId);
  if (!allowed) {
    await interaction.reply({ content: "You don't have permission!", ephemeral: true });
    return true;
  }
  const card = buildStatsCard(app, { days: parsed.days, filter: parsed.filter });
  const payload = { embeds: card.embeds, components: card.components };
  if (typeof interaction.update === 'function') await interaction.update(payload);
  else await interaction.editReply(payload);
  return true;
}

// .logexport <category> <from> <to> — CSV of one category over a date range.
const logexport = {
  name: 'logexport',
  category: cat,
  description: 'Export one logging category over a date range as a CSV file.',
  usage: 'logexport <category> <from YYYY-MM-DD> <to YYYY-MM-DD>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args }) {
    const key = (args[0] || '').toLowerCase();
    const category = catalog.category(key);
    if (!category) {
      return quick(message, `Unknown category. Available: ${catalog.CATEGORIES.map((c) => c.key).join(', ')}`);
    }
    const from = parseDate(args[1]);
    const to = parseDate(args[2], true);
    if ((args[1] && from == null) || (args[2] && to == null)) {
      return quick(message, 'The date goes as YYYY-MM-DD.');
    }
    if (from != null && to != null && from > to) return quick(message, 'The start date is after the end date.');
    let result;
    try {
      result = writeCsvExport(app, { category: key, from, to });
    } catch (err) {
      return quick(message, `Could not create the file: ${err.message}`);
    }
    const range = from == null && to == null ? 'everything logged' : `${args[1] || 'start'} → ${args[2] || 'now'}`;
    return adminReply(message, {
      content: `**${category.labelAr}** · ${range} · ${result.count} rows
\`${result.filename}\``,
      files: [{ attachment: result.path, name: result.filename }],
    });
  },
};

module.exports = [logcat, logevent, logstatus, modstats, logexport];
module.exports.handleStatsComponent = handleStatsComponent;
