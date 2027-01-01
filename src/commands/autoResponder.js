'use strict';

const { quick, adminReply, success } = require('../utils/reply');
const autoReply = require('../systems/autoresponder');

const cat = 'Admin';

const ADD = new Set(['add', 'ضيف', 'اضف']);
const DEL = new Set(['del', 'delete', 'remove', 'امسح', 'شيل']);
const LIST = new Set(['list', 'عرض', 'كل']);

// ".autoresponder add WORD | REPLY" — the reply may itself contain "|", so only
// the first one splits.
function splitPair(body) {
  const index = body.indexOf('|');
  if (index < 0) return null;
  return { trigger: body.slice(0, index), reply: body.slice(index + 1) };
}

const autoresponder = {
  name: 'autoresponder',
  // "autoresbond" is kept because the owner typed it that way; it should work.
  aliases: ['autorespond', 'autoresbond', 'ردود'],
  category: cat,
  description: 'Automatic replies: add <word> | <reply>, del <word>, list.',
  usage: 'autoresponder add <word> | <reply>',
  access: 'admin',
  cooldown: 'setup',
  async run({ app, message, args, rest }) {
    const sub = String(args[0] || '').toLowerCase();
    const body = rest.slice(args[0] ? args[0].length : 0).trim();

    if (!sub || LIST.has(sub)) {
      await adminReply(message, { embeds: [autoReply.listCard(app)] });
      return success(app, message);
    }

    if (ADD.has(sub)) {
      const pair = splitPair(body);
      if (!pair) {
        await adminReply(message, { embeds: [autoReply.usageCard('The | separator between the word and the reply is missing.')] });
        return success(app, message);
      }
      const res = autoReply.add(app, { trigger: pair.trigger, reply: pair.reply, by: message.author.id });
      if (!res.ok) {
        await quick(message, res.reason);
        return undefined;
      }
      await adminReply(message, { embeds: [autoReply.addedCard(app, res.entry)] });
      return success(app, message);
    }

    if (DEL.has(sub)) {
      const res = autoReply.remove(app, body);
      if (!res.ok) {
        await quick(message, res.reason);
        return undefined;
      }
      await adminReply(message, { embeds: [autoReply.removedCard(app, res.entry)] });
      return success(app, message);
    }

    await adminReply(message, {
      embeds: [autoReply.usageCard('What I know: add, del and list.')],
    });
    return success(app, message);
  },
};

module.exports = [autoresponder];
