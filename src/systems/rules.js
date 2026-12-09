'use strict';

const {
  ButtonBuilder,
  ButtonStyle,
  ContainerBuilder,
  MessageFlags,
  SectionBuilder,
  SeparatorBuilder,
  TextDisplayBuilder,
} = require('discord.js');

// Server rules content (owner-provided wording, kept verbatim EN + AR per rule).
// `penalty` is the pill shown on the right of each rule.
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
    enText: 'Follow staff instructions. Moderation team decisions must be respected. If you have an issue, contact the staff team.',
    arText: 'يجب احترام قرارات الإدارة والمشرفين، وفي حالة وجود مشكلة يمكنك التواصل مع فريق الإدارة.',
  },
];

// Alpha-style sections (Components V2): one bordered container per section with
// an "icon || title" header, a divider under it, numbered rules as Sections with
// the penalty as a link-button accessory on the right; the staff section is bullets.
const SECTIONS = [
  { icon: '🗣️', title: 'السلوك والاحترام', ruleIndexes: [0, 1] },
  { icon: '📢', title: 'الدردشة والنشر', ruleIndexes: [2, 3, 4] },
  { icon: '⚔️', title: 'التعامل مع الإدارة', bulletsFrom: 5 },
];

const textPart = (content) => new TextDisplayBuilder().setContent(content);
const separator = () => new SeparatorBuilder().setDivider(true).setSpacing(1);

function ruleSection(rule, n) {
  return new SectionBuilder()
    .addTextDisplayComponents(textPart(
      `${n}. **${rule.ar} — ${rule.en}**\n${rule.enText}\n«${rule.arText}»`,
    ))
    .setButtonAccessory(new ButtonBuilder()
      .setStyle(ButtonStyle.Link)
      .setLabel(rule.penalty)
      .setURL('https://discord.com'));
}

function sectionContainer(section) {
  const container = new ContainerBuilder().setAccentColor(0x2b2d31);
  container.addTextDisplayComponents(textPart(`## ${section.icon} || ${section.title}`));
  container.addSeparatorComponents(separator());

  if (section.bulletsFrom !== undefined) {
    const rule = RULES[section.bulletsFrom];
    const bullets = rule.enText.split('. ').map((s) => s.trim()).filter(Boolean)
      .map((s) => (s.endsWith('.') ? s : `${s}.`));
    bullets.push(rule.arText);
    container.addTextDisplayComponents(textPart(bullets.map((b) => `• ${b}`).join('\n')));
    return container;
  }

  section.ruleIndexes.forEach((ruleIndex, i) => {
    if (i > 0) container.addSeparatorComponents(separator());
    container.addSectionComponents(ruleSection(RULES[ruleIndex], i + 1));
  });
  return container;
}

function buildRulesPayload(app, guild) {
  const serverName = guild?.name || 'Glory';

  // Plain RULES header: no banner image, no emoji in the title.
  const header = new ContainerBuilder()
    .setAccentColor(0x2b2d31)
    .addTextDisplayComponents(textPart('@everyone'))
    .addTextDisplayComponents(textPart(`# RULES | قوانين سيرفر ${serverName}`));

  const notice = new ContainerBuilder()
    .setAccentColor(0x2b2d31)
    .addTextDisplayComponents(textPart([
      '⚠️ **ملاحظة هامة:** عدم قراءتك للقوانين لا يعفيك أبداً من المسؤولية أو العقوبة.',
      '⚠️ **Notice:** Failure to read these rules does not exempt you from disciplinary actions.',
    ].join('\n')));

  const containers = [header, ...SECTIONS.map(sectionContainer), notice];
  return {
    flags: MessageFlags.IsComponentsV2,
    // Containers go directly at the top level (they must NOT be wrapped in ActionRows).
    components: containers,
    allowedMentions: { parse: [], roles: [guild.id] },
  };
}

module.exports = { buildRulesPayload, RULES, SECTIONS };
