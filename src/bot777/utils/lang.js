'use strict';

module.exports = {
  // General
  cooldown: (s) => `⏳ استنى ${s} ثانية قبل ما تستخدم أمر تاني`,
  noPermission: '❌ ما عندكش صلاحية تستخدم الأمر ده.',
  ownerOnly: '❌ الأمر ده للمالك بس.',
  coinAdminOnly: '❌ الأمر ده بس للي معاهم رول إدارة الكوينز.',
  invalidUser: '❌ منشن شخص صح أو حط الـ ID.',
  invalidAmount: '❌ حط رقم صحيح أكبر من 0.',
  notEnoughCoins: '❌ رصيدك مش كفاية.',
  genericError: '❌ حصل خطأ، جرّب تاني.',
  // Economy
  balanceTitle: 'رصيدك',
  balanceLine: (bal) => `معاك **${bal.toLocaleString()}** كوين`,
  gave: (from, to, amount) => `✅ <@${from}> حوّل **${amount.toLocaleString()}** كوين لـ <@${to}>`,
  dailyClaimed: (amount, streak, total) =>
    `✅ استلمت **${amount.toLocaleString()}** كوين!\nستريك: **${streak}** يوم\nرصيدك: **${total.toLocaleString()}**`,
  dailyAlready: (ts) => `⏳ استلمت المكافأة اليومية بالفعل. ارجع <t:${ts}:R>`,
  // Admin coins
  coinsAdded: (amount, user, total) =>
    `✅ تمت إضافة **${amount.toLocaleString()}** كوين لـ <@${user}>. الرصيد الجديد: **${total.toLocaleString()}**`,
  coinsRemoved: (amount, user, total) =>
    `✅ تم خصم **${amount.toLocaleString()}** كوين من <@${user}>. الرصيد الجديد: **${total.toLocaleString()}**`,
  coinsSet: (amount, user) => `✅ تم تعيين رصيد <@${user}> إلى **${amount.toLocaleString()}** كوين.`,
  // Animals
  huntTitle: 'الصيد',
  huntResult: (names) => `لقيت: ${names}`,
  huntEmpty: 'ما لقيتش حاجة المرة دي... جرّب تاني!',
  zooTitle: 'حديقة الحيوانات',
  zooEmpty: 'معندكش حيوانات لسه. استخدم `777hunt` عشان تصيد!',
  sellOk: (name, count, price) => `✅ بعت ${count}x ${name} بـ **${price.toLocaleString()}** كوين.`,
  sellNone: '❌ معندكش الحيوان ده.',
  // Luck
  luckTitle: 'الحظ',
  luckLine: (luck) => `حظك الحالي: **${luck}/100**`,
  prayOk: (gain, luck) => `🙏 صليت وكسبت **+${gain}** حظ! حظك دلوقتي: **${luck}/100**`,
  prayCooldown: (ts) => `⏳ صليت قريب. تقدر تصلي تاني <t:${ts}:R>`,
  curseOk: (target, loss, luck) => `😈 لعنت <@${target}> وقللت حظه **-${loss}**! حظه دلوقتي: **${luck}/100**`,
  curseSelf: '❌ متقدرش تلعن نفسك.',
  wheelTitle: 'عجلة الحظ',
  wheelSpin: (prize) => `🎡 العجلة وقفت على: **${prize}**`,
  wheelCooldown: (ts) => `⏳ لفّيت العجلة النهاردة. ارجع <t:${ts}:R> (أو ادفع 1000 كوين للفة زيادة: \`777wheel spin\`)`,
  // Misc
  prefixMsg: 'البريفكس بتاعي هو: `777`',
};
