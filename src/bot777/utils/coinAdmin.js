'use strict';
const { e } = require('../../utils/emojis');
const { successEmbed, errorEmbed } = require('../../utils/embed');
const { isCoinAdmin } = require('../../utils/permissions');
const lang = require('../../utils/lang');
const db = require('../../database/db');

function parseTargetAmount(message, args) {
  let target = message.mentions.users.first();
  let amountArg = null;
  if (target) {
    amountArg = args.find((a) => !a.includes(target.id) && !a.startsWith('<@'));
  } else {
    // maybe id then amount
    const id = args.find((a) => /^\d{15,20}$/.test(a));
    if (id) target = { id };
    amountArg = args.find((a) => a !== id && /^\d+$/.test(a));
  }
  if (!amountArg) amountArg = args.find((a) => /^\d+$/.test(a));
  const amount = Number(amountArg);
  return { target, amount };
}

async function resolveTarget(client, target) {
  if (!target) return null;
  if (target.username) return target;
  try { return await client.users.fetch(target.id); } catch { return null; }
}

module.exports = { parseTargetAmount, resolveTarget };
