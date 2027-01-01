'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  AutoModerationActionType,
  AutoModerationRuleEventType,
  AutoModerationRuleTriggerType,
  AutoModerationRuleKeywordPresetType,
} = require('discord.js');
const { securityCard, COLORS } = require('./cards');
const { securityEvent } = require('./log');
const trust = require('./trust');
const { isAdmin } = require('../utils/permissions');
const { warn } = require('../utils/errors');

// AutoMod page.
//
// One page of toggles that writes Discord's own AutoMod rules through the API,
// so the filtering happens on Discord's side before the bot ever sees the
// message. Four rules map onto the four native triggers:
//   keyword    -> Keyword (the bot's own bad-word list, reused)
//   mentions   -> MentionSpam
//   links      -> Keyword with regex patterns (Discord has no native link rule)
//   profanity  -> KeywordPreset (Discord's built-in profanity preset)
// Everything is previewable as a dry run before a single API call is made.
const CFG_KEY = 'security.automod.config';

const RULE_PREFIX = 'goaz';
const RULE_KEYS = Object.freeze(['keyword', 'mentions', 'links', 'profanity']);

const RULE_LABEL = Object.freeze({
  keyword: 'Banned words',
  mentions: 'Mention spam',
  links: 'Link spam',
  profanity: 'Profanity (preset)',
});

const DEFAULTS = Object.freeze({
  enabled: false,
  dryRun: true,
  action: 'block', // 'block' | 'timeout'
  timeoutSeconds: 600,
  alertChannelId: null,
  keyword: { enabled: true, extraWords: [], regexPatterns: [] },
  mentions: { enabled: true, limit: 5, raidProtection: true },
  links: { enabled: true, allowDomains: [] },
  profanity: { enabled: true },
});

function cfg(app) {
  const fromConfig = app.config?.security?.automod;
  const stored = app.store?.getPath?.(CFG_KEY, null);
  const merged = {
    ...DEFAULTS,
    ...(fromConfig && typeof fromConfig === 'object' ? fromConfig : {}),
    ...(stored && typeof stored === 'object' ? stored : {}),
  };
  for (const key of RULE_KEYS) {
    merged[key] = { ...DEFAULTS[key], ...((merged[key] && typeof merged[key] === 'object' && merged[key]) || {}) };
  }
  if (merged.action !== 'timeout') merged.action = 'block';
  merged.timeoutSeconds = Math.max(60, Number(merged.timeoutSeconds) || DEFAULTS.timeoutSeconds);
  merged.mentions.limit = Math.max(2, Number(merged.mentions.limit) || DEFAULTS.mentions.limit);
  return merged;
}

function setConfig(app, patch = {}) {
  const current = app.store?.getPath?.(CFG_KEY, null) || {};
  const next = { ...current, ...patch };
  for (const key of RULE_KEYS) {
    if (patch[key]) next[key] = { ...(current[key] || {}), ...patch[key] };
  }
  app.store.setPath(CFG_KEY, next);
  return cfg(app);
}

function toggle(app, key) {
  if (!RULE_KEYS.includes(key)) return cfg(app);
  const config = cfg(app);
  return setConfig(app, { [key]: { enabled: !config[key].enabled } });
}

function ruleName(key) {
  return `${RULE_PREFIX}: ${key}`;
}

// ----- the rules we want Discord to hold -----

function keywordWords(app, config) {
  const base = Array.isArray(app.config?.defaultBadwords) ? app.config.defaultBadwords : [];
  const extra = Array.isArray(config.keyword.extraWords) ? config.keyword.extraWords : [];
  return [...new Set([...base, ...extra].map((w) => String(w).trim()).filter(Boolean))].slice(0, 1000);
}

function actionsFor(config) {
  const actions = [{ type: AutoModerationActionType.BlockMessage }];
  if (config.action === 'timeout') {
    actions.push({ type: AutoModerationActionType.Timeout, durationSeconds: config.timeoutSeconds });
  }
  if (config.alertChannelId) {
    actions.push({
      type: AutoModerationActionType.SendAlertMessage,
      metadata: { channelId: String(config.alertChannelId) },
    });
  }
  return actions;
}

/**
 * The exact rule payloads we would send. Pure: no API calls.
 * @returns {Array<{key: string, name: string, payload: object}>}
 */
function plan(app) {
  const config = cfg(app);
  const exemptRoles = trust.roles(app);
  const exemptChannels = [];
  const specs = [];
  const base = {
    eventType: AutoModerationRuleEventType.MessageSend,
    actions: actionsFor(config),
    enabled: true,
    exemptRoles,
    exemptChannels,
  };

  if (config.keyword.enabled) {
    const words = keywordWords(app, config);
    const regex = (Array.isArray(config.keyword.regexPatterns) ? config.keyword.regexPatterns : []).slice(0, 6);
    if (words.length || regex.length) {
      specs.push({
        key: 'keyword',
        name: ruleName('keyword'),
        payload: {
          ...base,
          name: ruleName('keyword'),
          triggerType: AutoModerationRuleTriggerType.Keyword,
          triggerMetadata: { keywordFilter: words, regexPatterns: regex },
        },
      });
    }
  }

  if (config.mentions.enabled) {
    specs.push({
      key: 'mentions',
      name: ruleName('mentions'),
      payload: {
        ...base,
        name: ruleName('mentions'),
        triggerType: AutoModerationRuleTriggerType.MentionSpam,
        triggerMetadata: {
          mentionTotalLimit: config.mentions.limit,
          mentionRaidProtectionEnabled: config.mentions.raidProtection === true,
        },
      },
    });
  }

  if (config.links.enabled) {
    const allow = (Array.isArray(config.links.allowDomains) ? config.links.allowDomains : [])
      .map((d) => String(d).trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 100);
    specs.push({
      key: 'links',
      name: ruleName('links'),
      payload: {
        ...base,
        name: ruleName('links'),
        triggerType: AutoModerationRuleTriggerType.Keyword,
        triggerMetadata: {
          regexPatterns: ['https?:\\/\\/', 'discord\\.gg\\/', 'www\\.'],
          allowList: allow,
        },
      },
    });
  }

  if (config.profanity.enabled) {
    specs.push({
      key: 'profanity',
      name: ruleName('profanity'),
      payload: {
        ...base,
        name: ruleName('profanity'),
        triggerType: AutoModerationRuleTriggerType.KeywordPreset,
        triggerMetadata: {
          presets: [AutoModerationRuleKeywordPresetType.Profanity],
        },
      },
    });
  }

  return specs;
}

/** Human-readable plan, for the dry-run card. */
function previewLines(app) {
  const config = cfg(app);
  const specs = plan(app);
  const lines = [
    `State: ${config.enabled ? 'on' : 'off'} • ${config.dryRun ? 'preview only (dry run)' : 'live'}`,
    `Punishment: ${config.action === 'timeout' ? `block + ${config.timeoutSeconds}s timeout` : 'block the message'}`,
    `Exempt roles: ${trust.roles(app).length}`,
    '',
  ];
  for (const key of RULE_KEYS) {
    const spec = specs.find((s) => s.key === key);
    const on = config[key].enabled && Boolean(spec);
    const detail =
      key === 'keyword'
        ? `${keywordWords(app, config).length} words`
        : key === 'mentions'
          ? `more than ${config.mentions.limit} mentions`
          : key === 'links'
            ? 'link regex'
            : 'profanity preset';
    lines.push(`${on ? 'on' : 'off'} — ${RULE_LABEL[key]} (${detail})`);
  }
  return lines;
}

// ----- API -----

function manager(guild) {
  return guild?.autoModerationRules || null;
}

/**
 * Create or update our rules on the guild. Honours dryRun.
 * @returns {Promise<{dryRun: boolean, created: string[], updated: string[], skipped: string[], reason?: string}>}
 */
async function apply(app, guild) {
  const config = cfg(app);
  const specs = plan(app);
  if (config.dryRun) {
    return { dryRun: true, created: [], updated: [], skipped: specs.map((s) => s.name), reason: 'dry run' };
  }
  const rules = manager(guild);
  if (!rules || typeof rules.fetch !== 'function' || typeof rules.create !== 'function') {
    return {
      dryRun: false,
      created: [],
      updated: [],
      skipped: [],
      reason: 'The bot cannot reach AutoMod (needs Manage Server, or Discord refused)',
    };
  }
  const created = [];
  const updated = [];
  const skipped = [];
  let existing = new Map();
  try {
    const fetched = await rules.fetch();
    existing = new Map([...fetched.values()].map((r) => [r.name, r]));
  } catch (err) {
    warn('security', 'could not fetch existing AutoMod rules', err);
  }
  for (const spec of specs) {
    try {
      const found = existing.get(spec.name);
      if (found) {
        await rules.edit(found.id, spec.payload, `Security AutoMod: ${spec.key}`);
        updated.push(spec.name);
      } else {
        await rules.create(spec.payload, `Security AutoMod: ${spec.key}`);
        created.push(spec.name);
      }
    } catch (err) {
      warn('security', `could not apply the ${spec.key} AutoMod rule`, err);
      skipped.push(`${spec.name} (${err?.message || 'error'})`);
    }
  }
  await securityEvent(app, {
    title: 'automod applied',
    lines: [
      { name: 'Created', value: created.length ? created.join(' • ') : 'none' },
      { name: 'Updated', value: updated.length ? updated.join(' • ') : 'none' },
      { name: 'Failed', value: skipped.length ? skipped.join(' • ') : 'none' },
    ],
    color: skipped.length ? COLORS.warning : COLORS.success,
  });
  return { dryRun: false, created, updated, skipped };
}

async function clear(app, guild) {
  const rules = manager(guild);
  if (!rules || typeof rules.fetch !== 'function') return { removed: [], reason: 'no automod access' };
  const removed = [];
  try {
    const fetched = await rules.fetch();
    for (const rule of fetched.values()) {
      if (!String(rule.name || '').startsWith(`${RULE_PREFIX}:`)) continue;
      try {
        await rules.delete(rule.id, 'Security AutoMod: cleared');
        removed.push(rule.name);
      } catch (err) {
        warn('security', `could not delete AutoMod rule ${rule.name}`, err);
      }
    }
  } catch (err) {
    warn('security', 'could not list AutoMod rules', err);
  }
  return { removed };
}

async function status(app, guild) {
  const rules = manager(guild);
  const out = { available: Boolean(rules), rules: [] };
  if (!rules || typeof rules.fetch !== 'function') return out;
  try {
    const fetched = await rules.fetch();
    for (const rule of fetched.values()) {
      if (!String(rule.name || '').startsWith(`${RULE_PREFIX}:`)) continue;
      out.rules.push({ name: rule.name, enabled: rule.enabled !== false });
    }
  } catch (err) {
    warn('security', 'could not read AutoMod rules', err);
    out.available = false;
  }
  return out;
}

// ----- the toggle page -----

function panelPayload(app) {
  const config = cfg(app);
  const row = new ActionRowBuilder();
  for (const key of RULE_KEYS) {
    row.addComponents(
      new ButtonBuilder()
        .setCustomId(`secam:${key}`)
        .setLabel(`${RULE_LABEL[key]} ${config[key].enabled ? '✓' : '✗'}`)
        .setStyle(config[key].enabled ? ButtonStyle.Success : ButtonStyle.Secondary),
    );
  }
  const second = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('secam:preview').setLabel('Preview').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('secam:apply').setLabel('Apply').setStyle(ButtonStyle.Danger),
  );
  return {
    embeds: [securityCard({ title: 'automod', lines: previewLines(app), color: COLORS.neutral })],
    components: [row, second],
    allowedMentions: { parse: [] },
  };
}

/**
 * @returns {Promise<boolean>} true when handled
 */
async function handleInteraction(app, interaction) {
  const id = String(interaction.customId || '');
  if (!id.startsWith('secam:')) return false;
  const member = interaction.member;
  if (!member || !isAdmin(member, app)) {
    await interaction
      .reply({ content: 'This command is for admins only.', flags: 64, allowedMentions: { parse: [] } })
      .catch(() => {});
    return true;
  }
  const action = id.slice('secam:'.length);
  if (RULE_KEYS.includes(action)) {
    toggle(app, action);
    const payload = panelPayload(app);
    if (typeof interaction.update === 'function') await interaction.update(payload);
    else await interaction.reply(payload);
    return true;
  }
  if (action === 'preview') {
    await interaction.reply({
      embeds: [securityCard({ title: 'automod — preview', lines: previewLines(app) })],
      flags: 64,
      allowedMentions: { parse: [] },
    });
    return true;
  }
  if (action === 'apply') {
    const result = await apply(app, interaction.guild);
    const lines = [
      `Mode: ${result.dryRun ? 'preview only, nothing was sent' : 'live'}`,
      `Created: ${result.created.length ? result.created.join(' • ') : 'none'}`,
      `Updated: ${result.updated.length ? result.updated.join(' • ') : 'none'}`,
      `Failed: ${result.skipped.length ? result.skipped.join(' • ') : 'none'}`,
    ];
    if (result.reason) lines.push(result.reason);
    await interaction.reply({
      embeds: [
        securityCard({
          title: 'automod — apply',
          lines,
          color: result.skipped.length ? COLORS.warning : COLORS.success,
        }),
      ],
      flags: 64,
      allowedMentions: { parse: [] },
    });
    return true;
  }
  return false;
}

module.exports = {
  CFG_KEY,
  DEFAULTS,
  RULE_KEYS,
  RULE_LABEL,
  cfg,
  setConfig,
  toggle,
  plan,
  previewLines,
  apply,
  clear,
  status,
  panelPayload,
  handleInteraction,
  keywordWords,
};
