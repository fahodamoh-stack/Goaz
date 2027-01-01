'use strict';

module.exports = {
  // General
  cooldown: (s) => `⏳ Wait ${s} seconds before using another command.`,
  noPermission: '❌ You do not have permission to use this command.',
  ownerOnly: '❌ This command is for the owner only.',
  coinAdminOnly: '❌ This command is only for holders of the coin admin role.',
  invalidUser: '❌ Mention a valid member or give their ID.',
  invalidAmount: '❌ Give a whole number above 0.',
  notEnoughCoins: '❌ You do not have enough coins.',
  genericError: '❌ Something went wrong, try again.',
  // Economy
  balanceTitle: 'Your balance',
  balanceLine: (bal) => `You have **${bal.toLocaleString()}** coins`,
  gave: (from, to, amount) => `✅ <@${from}> sent **${amount.toLocaleString()}** coins to <@${to}>`,
  dailyClaimed: (amount, streak, total) =>
    `✅ You claimed **${amount.toLocaleString()}** coins!\nStreak: **${streak}** days\nBalance: **${total.toLocaleString()}**`,
  dailyAlready: (ts) => `⏳ You already claimed today's reward. Come back <t:${ts}:R>`,
  // Admin coins
  coinsAdded: (amount, user, total) =>
    `✅ Added **${amount.toLocaleString()}** coins to <@${user}>. New balance: **${total.toLocaleString()}**`,
  coinsRemoved: (amount, user, total) =>
    `✅ Removed **${amount.toLocaleString()}** coins from <@${user}>. New balance: **${total.toLocaleString()}**`,
  coinsSet: (amount, user) => `✅ Set <@${user}>'s balance to **${amount.toLocaleString()}** coins.`,
  // Animals
  huntTitle: 'Hunt',
  huntResult: (names) => `You found: ${names}`,
  huntEmpty: 'Nothing this time... try again!',
  zooTitle: 'Zoo',
  zooEmpty: 'You have no animals yet. Use `777hunt` to catch some!',
  sellOk: (name, count, price) => `✅ Sold ${count}x ${name} for **${price.toLocaleString()}** coins.`,
  sellNone: '❌ You do not have that animal.',
  // Luck
  luckTitle: 'Luck',
  luckLine: (luck) => `Your luck right now: **${luck}/100**`,
  prayOk: (gain, luck) => `🙏 You prayed and gained **+${gain}** luck! Your luck now: **${luck}/100**`,
  prayCooldown: (ts) => `⏳ You prayed recently. You can pray again <t:${ts}:R>`,
  curseOk: (target, loss, luck) => `😈 You cursed <@${target}> and cut their luck by **-${loss}**! Their luck now: **${luck}/100**`,
  curseSelf: '❌ You cannot curse yourself.',
  wheelTitle: 'Wheel of fortune',
  wheelSpin: (prize) => `🎡 The wheel stopped on: **${prize}**`,
  wheelCooldown: (ts) => `⏳ You spun the wheel today. Come back <t:${ts}:R> (or pay 1000 coins for an extra spin: \`777wheel spin\`)`,
  // Misc
  prefixMsg: 'My prefix is: `777`',
};
