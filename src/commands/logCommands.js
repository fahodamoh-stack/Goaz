'use strict';

const { EmbedBuilder } = require('discord.js');
const { quick, adminReply, success } = require('../utils/reply');
const { LOG_KEYS } = require('../utils/settings');
const catalog = require('../logs/catalog');
const toggles = require('../logs/toggles');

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
      const embed = new EmbedBuilder().setColor(0x2b2d31).setTitle('فئات اللوجات').setDescription(categoryLines(app));
      return adminReply(message, { embeds: [embed] });
    }
    const category = catalog.category(key);
    if (!category) return quick(message, `فئة غير معروفة. المتاح: ${catalog.CATEGORIES.map((c) => c.key).join(', ')}`);
    const action = (args[1] || '').toLowerCase();

    if (!action) {
      const lines = catalog
        .eventsOf(key)
        .map((e) => `${toggles.eventEnabled(app, e.id) ? 'on ' : 'off'} · \`${e.id}\` · ${e.labelAr}`)
        .join('\n');
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle(`فئة ${category.labelAr}`)
        .setDescription(
          `${lines}\n\n**الروم** ${toggles.categoryChannel(app, key) ? `<#${toggles.categoryChannel(app, key)}>` : '—'}`,
        );
      return adminReply(message, { embeds: [embed] });
    }

    if (action === 'off' || action === 'on') {
      toggles.setCategoryEnabled(app, key, action === 'on');
      return success(app, message);
    }
    const channel = channelFromToken(message.guild, args[1]);
    if (!channel) return quick(message, 'منشن الروم أو اكتب on / off.');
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
      return quick(message, `اللوجات المتاحة: ${total}. اكتب .logcat لعرض الفئات.`);
    }
    const id = args[0];
    const ev = catalog.event(id);
    if (!ev) return quick(message, `حدث غير معروف: ${id}`);
    const action = (args[1] || '').toLowerCase();
    if (action === 'reset') {
      toggles.resetEvent(app, id);
      return success(app, message);
    }
    if (action !== 'on' && action !== 'off') return quick(message, 'اكتب on أو off أو reset.');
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
      .setTitle('حالة اللوجات')
      .setDescription(`**نشط** ${active}/${catalog.EVENT_IDS.length}\n\n${categoryLines(app)}\n\n${legacy}`);
    return adminReply(message, { embeds: [embed] });
  },
};

module.exports = [logcat, logevent, logstatus];
