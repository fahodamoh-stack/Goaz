'use strict';

const {
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
} = require('discord.js');

// Server rules content (owner-provided wording, kept verbatim EN + AR per rule).
// `penalty` is the pill shown under each rule.
const RULES = [
  {
    en: 'Respect & Conduct',
    ar: 'الاحترام المتبادل',
    penalty: 'تحذير',
    enText: 'Be respectful to everyone. Bullying, harassment, and hate speech will not be tolerated.',
    arText: 'يمنع منعاً باتاً التنمر أو التحرش أو خطاب الكراهية ضد أي عضو.',
  },
  {
    en: 'Family-Friendly Content',
    ar: 'المحتوى اللائق',
    penalty: 'بان',
    enText: 'No NSFW content. Keep all text, images, and profile features family-friendly.',
    arText: 'يمنع نشر أي محتوى غير لائق (NSFW)، ويجب أن تكون جميع النصوص والصور مناسبة للجميع.',
  },
  {
    en: 'Anti-Spam',
    ar: 'منع المسبام',
    penalty: 'تحذير + مسح الرسالة',
    enText: 'No spamming or flooding. Do not spam text, emojis, capital letters, or mass mentions.',
    arText: 'يمنع تكرار الرسائل أو الإيموجي أو الأحرف الكبيرة أو الإشارات العشوائية.',
  },
  {
    en: 'No Advertising',
    ar: 'منع الإعلانات',
    penalty: 'بان',
    enText: 'No self-promotion or DM advertising. Do not share links to other servers or products without permission.',
    arText: 'يمنع الترويج الشخصي أو إرسال الإعلانات في الخاص أو نشر روابط سيرفرات أخرى دون إذن.',
  },
  {
    en: 'Channel Topics',
    ar: 'الالتزام بمواضيع القنوات',
    penalty: 'تحذير',
    enText: 'Use channels appropriately. Keep discussions relevant to the channel topic.',
    arText: 'يجب الالتزام بموضوع كل قناة وعدم الخروج عن سياقها.',
  },
  {
    en: 'Staff Authority',
    ar: 'احترام الإدارة',
    penalty: 'تحذير',
    enText:
      'Follow staff instructions. Moderation team decisions must be respected. If you have an issue, contact the staff team.',
    arText: 'يجب احترام قرارات الإدارة والمشرفين، وفي حالة وجود مشكلة يمكنك التواصل مع فريق الإدارة.',
  },
];

// Our own layout (not copied): every section is its own coloured container with
// a custom-emoji header, rules as plain text blocks with an inline-code penalty
// pill under each, and the staff rules as bullets.
const SECTIONS = [
  { emoji: 'userGroup', fallback: '🗣️', color: 0xe8637b, title: 'السلوك والاحترام', ruleIndexes: [0, 1] },
  { emoji: 'comment', fallback: '💬', color: 0x4f8ef7, title: 'الدردشة والنشر', ruleIndexes: [2, 3, 4] },
  { emoji: 'marker', fallback: '✍️', color: 0x9b6dff, title: 'التعامل مع الإدارة', bulletsFrom: 5 },
];

const textPart = (content) => new TextDisplayBuilder().setContent(content);
const separator = () => new SeparatorBuilder().setDivider(true).setSpacing(1);

// Custom emoji from the bot's Application Emojis, with a unicode fallback.
function emo(app, key, fallback) {
  const id = app?.config?.emojis?.[key];
  return id ? `<:${key}:${id}>` : fallback;
}

function ruleBlock(rule, n) {
  return [
    `**${n}. ${rule.ar}** ‑ \`${rule.en}\``,
    rule.arText,
    `> ${rule.enText}`,
    `العقوبة: \`${rule.penalty}\``,
  ].join('\n');
}

function sectionContainer(app, section) {
  const container = new ContainerBuilder().setAccentColor(section.color);
  container.addTextDisplayComponents(textPart(`## ${emo(app, section.emoji, section.fallback)} ${section.title}`));
  container.addSeparatorComponents(separator());

  if (section.bulletsFrom !== undefined) {
    const rule = RULES[section.bulletsFrom];
    const bullets = rule.enText
      .split('. ')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.endsWith('.') ? s : `${s}.`));
    bullets.push(rule.arText);
    container.addTextDisplayComponents(textPart(bullets.map((b) => `• ${b}`).join('\n')));
    container.addTextDisplayComponents(textPart(`العقوبة: \`${rule.penalty}\``));
    return container;
  }

  section.ruleIndexes.forEach((ruleIndex, i) => {
    if (i > 0) container.addSeparatorComponents(separator());
    container.addTextDisplayComponents(textPart(ruleBlock(RULES[ruleIndex], i + 1)));
  });
  return container;
}

function buildRulesPayload(app, guild) {
  const serverName = guild?.name || 'Glory';

  // Header container: server icon as the thumbnail on the right, title + intro on the left.
  const header = new ContainerBuilder().setAccentColor(0xf0b232);
  const headerText = textPart(
    [
      '@everyone',
      `# ${emo(app, 'check', '✅')} قوانين سيرفر ${serverName}`,
      'اقرأ القوانين كاملةً قبل البدء في الدردشة، فمخالفتها تعرضك للعقوبة المذكورة أمام كل قانون.',
      '*Read every rule before you chat — the penalty is listed under each one.*',
    ].join('\n'),
  );
  const iconUrl = typeof guild?.iconURL === 'function' ? guild.iconURL({ size: 256 }) : null;
  if (iconUrl) {
    // A Section needs an accessory, so the thumbnail layout only applies with an icon.
    const headerSection = new SectionBuilder()
      .addTextDisplayComponents(headerText)
      .setThumbnailAccessory(new ThumbnailBuilder().setURL(iconUrl).setSpoiler(false));
    header.addSectionComponents(headerSection);
  } else {
    header.addTextDisplayComponents(headerText);
  }
  header.addSeparatorComponents(separator());
  header.addTextDisplayComponents(textPart(`*آخر تحديث: <t:${Math.floor(Date.now() / 1000)}:D>*`));

  const notice = new ContainerBuilder().setAccentColor(0xd4534a);
  notice.addTextDisplayComponents(
    textPart(
      [
        `${emo(app, 'caution', '⚠️')} **ملاحظة هامة:** عدم قراءتك للقوانين لا يعفيك أبداً من المسؤولية أو العقوبة.`,
        `${emo(app, 'caution', '⚠️')} **Notice:** Failure to read these rules does not exempt you from disciplinary actions.`,
        `${emo(app, 'marker', '✍️')} **الإدارة تملك حق تعديل القوانين في أي وقت، ويسود الجديد على الأقدم.**`,
      ].join('\n'),
    ),
  );

  const containers = [header, ...SECTIONS.map((s) => sectionContainer(app, s)), notice];
  return {
    flags: MessageFlags.IsComponentsV2,
    // Containers go directly at the top level (they must NOT be wrapped in ActionRows).
    components: containers,
    // No pings at all: the "@everyone" line is decorative text, and reposting
    // the rules must never ping the whole server.
    allowedMentions: { parse: [] },
  };
}

module.exports = { buildRulesPayload, RULES, SECTIONS };
