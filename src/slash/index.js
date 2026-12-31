'use strict';

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  PermissionFlagsBits,
  SlashCommandBuilder,
} = require('discord.js');
const {
  hasRole,
  isAdmin,
  isOwner,
  isLevelManager,
  isShopManager,
  isStaffManager,
  canSelfAssignRole,
} = require('../utils/permissions');
const { parseEmojiInput, resolveEmoji, isRawId } = require('../utils/emoji');
const { claimBooster } = require('../systems/boost');
const { makeMath } = require('../systems/levelMath');
const roleImages = require('../systems/roleImages');
const { ensureLogChannels, LOG_CHANNELS, staffRoleId } = require('../logs/logChannels');
const backup = require('../systems/backup');
const autoEmoji = require('../systems/autoEmoji');
const {
  listBadWords,
  addBadWords,
  removeBadWords,
  parseWordList,
  listAllowed,
  changeAllowed,
} = require('../systems/badwords');
const { isIgnorableDiscordError, warn } = require('../utils/errors');
const { infoEmbed, successEmbed, errorEmbed, warningEmbed, cardEmbed } = require('../utils/embedStyle');
const { levelCard } = require('../commands/levelCommands');

const EPH = MessageFlags.Ephemeral;
const DENIED = "You don't have permission!";

function definitions() {
  const vc = new SlashCommandBuilder()
    .setName('vc')
    .setDescription('Make the bot join a voice channel and stay')
    .addChannelOption((o) =>
      o
        .setName('channel')
        .setDescription('Voice channel')
        .setRequired(true)
        .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice),
    );

  const add = new SlashCommandBuilder()
    .setName('add')
    .setDescription('Manage coins and staff roles')
    .addSubcommand((s) =>
      s
        .setName('coins')
        .setDescription('Add or remove coins')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('Amount').setMinValue(1).setRequired(true))
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Add or Remove')
            .setRequired(true)
            .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('staff')
        .setDescription('Allow a role to manage roles with the role commands')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)),
    );

  const staff = new SlashCommandBuilder()
    .setName('staff')
    .setDescription('Open or close staff applications (ticket panel)')
    .addSubcommand((s) => s.setName('on').setDescription('Open staff applications'))
    .addSubcommand((s) => s.setName('off').setDescription('Close staff applications'));

  // Owner-only path for the one-time 777 wallet merge. The environment
  // variable GLORY_APPLY_CURRENCY_MERGE_V2=1 stays as a fallback for hosts
  // where nobody can run the command.
  const currencyMerge = new SlashCommandBuilder()
    .setName('currency-merge')
    .setDescription('Apply the one-time 777 wallet merge into the coins wallet (server owner only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

  const level = new SlashCommandBuilder()
    .setName('level')
    .setDescription('Levels: your card, the leaderboard, and the admin path')
    .addSubcommand((s) =>
      s
        .setName('me')
        .setDescription('Your level and progress')
        .addUserOption((o) => o.setName('user').setDescription('Another member').setRequired(false)),
    )
    .addSubcommand((s) => s.setName('top').setDescription('The XP leaderboard'))
    .addSubcommand((s) =>
      s
        .setName('grant')
        .setDescription('Grant XP to a member')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('XP to grant').setMinValue(1).setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('Raise a member by levels')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addIntegerOption((o) =>
          o.setName('amount').setDescription('Levels to add').setMinValue(1).setMaxValue(100).setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('adjust')
        .setDescription('Put a member exactly on a level')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true))
        .addIntegerOption((o) =>
          o.setName('level').setDescription('Target level').setMinValue(0).setMaxValue(1000).setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('reset')
        .setDescription('Reset one member: XP, level and level roles')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)),
    )
    .addSubcommand((s) => s.setName('sync').setDescription('Re-apply the level roles for everyone'));

  const emoji = new SlashCommandBuilder()
    .setName('emoji')
    .setDescription('Manage auto emoji reactions')
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('React with an emoji/sticker when a word is used')
        .addStringOption((o) => o.setName('word').setDescription('Word').setRequired(true))
        .addStringOption((o) => o.setName('emoji').setDescription('Emoji, emoji ID or sticker ID').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('remove')
        .setDescription('Remove a word (optionally only one emoji)')
        .addStringOption((o) => o.setName('word').setDescription('Word').setRequired(true))
        .addStringOption((o) => o.setName('emoji').setDescription('Emoji').setRequired(false)),
    )
    .addSubcommand((s) => s.setName('reset').setDescription('Remove all auto emoji'))
    .addSubcommand((s) => s.setName('list').setDescription('List auto emoji'));

  const shop = new SlashCommandBuilder()
    .setName('shop')
    .setDescription('The shop: browse, buy, your inventory, and the admin path')
    .addSubcommand((s) => s.setName('browse').setDescription('Browse the shop by section'))
    .addSubcommand((s) => s.setName('inventory').setDescription('Everything you own'))
    .addSubcommand((s) => s.setName('open').setDescription('Send the shop panel here'))
    .addSubcommand((s) => s.setName('list').setDescription('List every shop item'))
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('Add an item')
        .addStringOption((o) => o.setName('name').setDescription('Item name').setRequired(true))
        .addIntegerOption((o) => o.setName('price').setDescription('Price in coins').setMinValue(0).setRequired(true))
        .addRoleOption((o) => o.setName('role').setDescription('Role to grant (omit for a consumable)'))
        .addStringOption((o) => o.setName('category').setDescription('Section key, e.g. roles or extras'))
        .addIntegerOption((o) => o.setName('stock').setDescription('Stock (omit for unlimited)').setMinValue(0))
        .addIntegerOption((o) => o.setName('limit').setDescription('Per-member purchase limit').setMinValue(1))
        .addStringOption((o) => o.setName('description').setDescription('One short line about the item'))
        .addAttachmentOption((o) =>
          o.setName('image').setDescription('Item image (saved to assets) or gif (link only)').setRequired(false),
        )
        .addStringOption((o) => o.setName('image_url').setDescription('Or an image/gif URL').setRequired(false)),
    )
    .addSubcommand((s) =>
      s
        .setName('edit')
        .setDescription('Change an item')
        .addStringOption((o) => o.setName('item').setDescription('Item id or name').setRequired(true))
        .addIntegerOption((o) => o.setName('price').setDescription('New price').setMinValue(0))
        .addIntegerOption((o) => o.setName('stock').setDescription('New stock (0 = sold out)').setMinValue(0))
        .addIntegerOption((o) => o.setName('limit').setDescription('New per-member limit').setMinValue(1))
        .addStringOption((o) => o.setName('category').setDescription('New section key'))
        .addStringOption((o) => o.setName('name').setDescription('New display name')),
    )
    .addSubcommand((s) =>
      s
        .setName('restock')
        .setDescription('Add stock to an item')
        .addStringOption((o) => o.setName('item').setDescription('Item id or name').setRequired(true))
        .addIntegerOption((o) =>
          o.setName('amount').setDescription('How many to add').setMinValue(1).setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('remove')
        .setDescription('Remove an item')
        .addStringOption((o) => o.setName('item').setDescription('Item id or name').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('price')
        .setDescription('Change a role item price')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
        .addIntegerOption((o) => o.setName('price').setDescription('New price').setMinValue(0).setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('change')
        .setDescription('Change an item price and/or image/gif')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
        .addIntegerOption((o) =>
          o.setName('price').setDescription('New price (optional)').setMinValue(0).setRequired(false),
        )
        .addAttachmentOption((o) =>
          o.setName('image').setDescription('New image (saved to assets) or gif (link only)').setRequired(false),
        )
        .addStringOption((o) => o.setName('image_url').setDescription('Or a new image/gif URL').setRequired(false)),
    );

  const badwords = new SlashCommandBuilder()
    .setName('badwords')
    .setDescription('Manage filtered bad words (messages containing them are deleted)')
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('Add a bad word or phrase')
        .addStringOption((o) =>
          o.setName('word').setDescription('Word/phrase, or many separated by commas or dots').setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('remove')
        .setDescription('Stop filtering a word')
        .addStringOption((o) =>
          o.setName('word').setDescription('Word/phrase, or many separated by commas or dots').setRequired(true),
        ),
    )
    .addSubcommand((s) => s.setName('list').setDescription('List the filtered bad words'))
    .addSubcommand((s) =>
      s
        .setName('allow')
        .setDescription('Never filter this exact word or phrase')
        .addStringOption((o) => o.setName('word').setDescription('Word or phrase').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('unallow')
        .setDescription('Remove a word or phrase from the allow list')
        .addStringOption((o) => o.setName('word').setDescription('Word or phrase').setRequired(true)),
    );

  const warnToggle = new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Turn the warn system on/off')
    .addSubcommand((s) => s.setName('on').setDescription('Enable the warn system (bad words will also give warns)'))
    .addSubcommand((s) => s.setName('off').setDescription('Disable the warn system'));

  const bost = new SlashCommandBuilder().setName('bost').setDescription('Get the booster role and double XP');

  const all = new SlashCommandBuilder()
    .setName('all')
    .setDescription('Give a role to every member (bots get the bot role instead)')
    .addRoleOption((o) =>
      o.setName('role').setDescription('Role to give (defaults to the configured one)').setRequired(false),
    );

  const off = new SlashCommandBuilder()
    .setName('off')
    .setDescription('Turn a bot system off')
    .addSubcommand((s) => s.setName('badwords').setDescription('Stop deleting messages that contain bad words'));

  const on = new SlashCommandBuilder()
    .setName('on')
    .setDescription('Turn a bot system back on')
    .addSubcommand((s) => s.setName('badwords').setDescription('Start deleting messages that contain bad words again'));

  // /xp — one number (or a few) controls XP speed and level speed. No options
  // just shows the current values. Level Managers only (the role
  // 1561045275643215992 in config is the level-manager role).
  const xp = new SlashCommandBuilder()
    .setName('xp')
    .setDescription('Show or change XP speed settings')
    .addNumberOption((o) =>
      o
        .setName('speed')
        .setDescription('Level speed multiplier (1 = normal, 2 = twice as fast)')
        .setMinValue(0.1)
        .setMaxValue(10)
        .setRequired(false),
    )
    .addIntegerOption((o) =>
      o.setName('text_xp').setDescription('XP per text message').setMinValue(0).setMaxValue(100).setRequired(false),
    )
    .addIntegerOption((o) =>
      o.setName('voice_xp').setDescription('XP per voice minute').setMinValue(0).setMaxValue(100).setRequired(false),
    )
    .addIntegerOption((o) =>
      o
        .setName('cooldown')
        .setDescription('Text XP cooldown in seconds')
        .setMinValue(0)
        .setMaxValue(300)
        .setRequired(false),
    );

  // /lvl — role images shown on the level card. Add/edit/remove need the
  // level-manager role (1561045275643215992) or Administrator.
  const lvl = new SlashCommandBuilder()
    .setName('lvl')
    .setDescription('Manage the role images shown on level cards')
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('Add a role image (default fahd.png when no image is given)')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
        .addAttachmentOption((o) =>
          o.setName('image').setDescription('Image for the role (saved to assets)').setRequired(false),
        )
        .addStringOption((o) => o.setName('image_url').setDescription('Or an image URL').setRequired(false)),
    )
    .addSubcommand((s) =>
      s
        .setName('edit')
        .setDescription('Change an existing role image')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
        .addAttachmentOption((o) => o.setName('image').setDescription('New image for the role').setRequired(false))
        .addStringOption((o) => o.setName('image_url').setDescription('Or an image URL').setRequired(false)),
    )
    .addSubcommand((s) =>
      s
        .setName('remove')
        .setDescription('Remove a role image')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true)),
    )
    .addSubcommand((s) => s.setName('list').setDescription('List the role images'));

  // /logs — set up the split log rooms inside the logs category. Only the
  // log-manager role (1561045275643215992) or the server owner may run it.
  const logs = new SlashCommandBuilder()
    .setName('logs')
    .setDescription('Create/refresh the split log rooms in the logs category')
    .addChannelOption((o) =>
      o
        .setName('category')
        .setDescription('Logs category (defaults to the configured one)')
        .setRequired(false)
        .addChannelTypes(ChannelType.GuildCategory),
    );

  // /rec — roles & channels backup recovery. Admin roles are never touched.
  const rec = new SlashCommandBuilder()
    .setName('rec')
    .setDescription('Save or restore the roles/channels backup')
    .addSubcommand((s) => s.setName('save').setDescription('Save a fresh roles + channels snapshot now'))
    .addSubcommand((s) =>
      s.setName('restore').setDescription('Restore roles (except admin roles) and channels from the latest snapshot'),
    );

  const rst = new SlashCommandBuilder().setName('rst').setDescription('Reset all coins and levels for every member');

  const gif = new SlashCommandBuilder()
    .setName('gif')
    .setDescription('Send a GIF in a big embed')
    .addStringOption((o) => o.setName('url').setDescription('GIF URL').setRequired(true));

  const pic = new SlashCommandBuilder()
    .setName('pic')
    .setDescription('Send a picture in a big embed')
    .addStringOption((o) => o.setName('url').setDescription('Image URL').setRequired(true));

  const games = new SlashCommandBuilder()
    .setName('games')
    .setDescription('Play mini games')
    .addSubcommand((s) => s.setName('menu').setDescription('Open games menu'))
    .addSubcommand((s) =>
      s
        .setName('play')
        .setDescription('Start a game')
        .addStringOption((o) =>
          o
            .setName('game')
            .setDescription('Game')
            .setRequired(true)
            .addChoices(
              { name: 'Tic Tac Toe (2 players)', value: 'ttt' },
              { name: 'Rock Paper Scissors (2 players)', value: 'rps' },
              { name: 'Math Challenge (solo)', value: 'math' },
              { name: 'Word Scramble (solo)', value: 'scramble' },
              { name: 'Reverse Word (solo)', value: 'reverse' },
              { name: 'True or False (solo)', value: 'tf' },
              { name: 'Capital Quiz (solo)', value: 'capital' },
              { name: 'Emoji Quiz (solo)', value: 'emoji' },
              { name: 'Missing Word (solo)', value: 'missing' },
              { name: 'Number Sequence (solo)', value: 'sequence' },
              { name: 'Trivia (solo)', value: 'trivia' },
              { name: 'Guess the Number (solo)', value: 'guess' },
            ),
        )
        .addStringOption((o) =>
          o
            .setName('difficulty')
            .setDescription('Difficulty')
            .addChoices(
              { name: 'Easy', value: 'easy' },
              { name: 'Medium', value: 'medium' },
              { name: 'Hard', value: 'hard' },
            ),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('profile')
        .setDescription('Show your game stats')
        .addUserOption((o) => o.setName('user').setDescription('User')),
    )
    .addSubcommand((s) => s.setName('leaderboard').setDescription('Show top game winners'));

  const coins = new SlashCommandBuilder()
    .setName('coins')
    .setDescription('Economy: balance, daily, work, transfer, shop, inventory, rewards and leaderboard')
    .addSubcommand((s) =>
      s
        .setName('balance')
        .setDescription('Check your coin balance or another member balance')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(false)),
    )
    .addSubcommand((s) => s.setName('daily').setDescription('Claim your daily coin reward'))
    .addSubcommand((s) => s.setName('work').setDescription('Complete a shift to earn coins'))
    .addSubcommand((s) =>
      s
        .setName('transfer')
        .setDescription('Transfer coins to another member')
        .addUserOption((o) => o.setName('user').setDescription('Recipient').setRequired(true))
        .addIntegerOption((o) => o.setName('amount').setDescription('Amount to send').setMinValue(1).setRequired(true)),
    )
    .addSubcommand((s) => s.setName('shop').setDescription('Open the role shop'))
    .addSubcommand((s) =>
      s
        .setName('inventory')
        .setDescription('View purchased shop roles')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(false)),
    )
    .addSubcommand((s) => s.setName('rewards').setDescription('View your daily, work, and XP reward status'))
    .addSubcommand((s) => s.setName('leaderboard').setDescription('Show top coin holders in this server'));

  return [
    vc,
    add,
    level,
    emoji,
    shop,
    badwords,
    warnToggle,
    bost,
    off,
    on,
    all,
    xp,
    lvl,
    logs,
    rec,
    rst,
    gif,
    pic,
    games,
    coins,
    staff,
    currencyMerge,
  ].map((b) => b.toJSON());
}

// Registered in the discovered guild only.
async function registerSlash(app, guild) {
  const defs = definitions();
  // Merge music bot slash commands (play/queue/pause/...) into the same guild.
  try {
    if (app.music && app.music.registry && typeof app.music.registry.toJSON === 'function') {
      const musicDefs = app.music.registry.toJSON();
      const names = new Set(defs.map((d) => d.name));
      let added = 0;
      for (const d of musicDefs) {
        if (!names.has(d.name)) {
          defs.push(d);
          names.add(d.name);
          added += 1;
        }
      }
      console.log(`[slash] merged ${added}/${musicDefs.length} music commands`);
    }
  } catch (err) {
    console.warn(`[slash] could not merge music commands: ${err && err.message ? err.message : err}`);
  }
  await guild.commands.set(defs);
  console.log(`[slash] registered ${defs.length} commands in guild ${guild.id}`);
  return defs.length;
}

const reply = (interaction, content) => interaction.reply({ content, flags: EPH, allowedMentions: { parse: [] } });

// Destructive admin actions (/rst, /rec restore) require an explicit button
// press from the same member. Custom id: confirm:<action>:<yes|no>:<requesterId>.
function confirmRow(action, userId) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`confirm:${action}:yes:${userId}`).setLabel('Confirm').setStyle(ButtonStyle.Danger),
    new ButtonBuilder()
      .setCustomId(`confirm:${action}:no:${userId}`)
      .setLabel('Cancel')
      .setStyle(ButtonStyle.Secondary),
  );
}

function restoreSummary(r) {
  return [
    'Snapshot restored:',
    `Roles: recreated ${r.roles.recreated}, updated ${r.roles.updated}, deleted ${r.roles.deleted}, admin roles skipped ${r.roles.skippedAdmin}${r.roles.failed ? `, failed ${r.roles.failed}` : ''}.`,
    `Channels: recreated ${r.channels.recreated}, updated ${r.channels.updated}${r.channels.overwrites ? `, permissions synced ${r.channels.overwrites}` : ''}${r.channels.failed ? `, failed ${r.channels.failed}` : ''}.`,
  ].join('\n');
}

const formatWait = (ms) => {
  const totalSec = Math.max(1, Math.ceil((Number(ms) || 0) / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
};

const handlers = {
  async coins(app, i) {
    const guildId = i.guildId || i.guild?.id;
    if (!guildId) return i.reply({ embeds: [errorEmbed('This command can only be used in a server.')], flags: EPH });
    const sub = i.options.getSubcommand(true);

    if (sub === 'balance') {
      const target = i.options.getUser('user') || i.user;
      const profile = app.coins.profile(guildId, target.id);
      const embed = infoEmbed(
        `**${target.username}** has **${profile.balance.toLocaleString()}** coins.`,
        'Balance',
      ).addFields(
        { name: 'Daily Streak', value: `${profile.dailyStreak} day(s)`, inline: true },
        { name: 'Shifts Completed', value: String(profile.workCount), inline: true },
        { name: 'Shop Items', value: String(profile.itemsCount), inline: true },
      );
      return i.reply({ embeds: [embed], flags: EPH, allowedMentions: { parse: [] } });
    }

    if (sub === 'daily') {
      const res = app.coins.claimDaily(guildId, i.user.id);
      if (!res.ok) {
        return i.reply({
          embeds: [
            warningEmbed(
              `Daily reward already claimed. Try again in **${formatWait(res.retryAfterMs)}**.`,
              'Daily Cooldown',
            ),
          ],
          flags: EPH,
          allowedMentions: { parse: [] },
        });
      }
      const bonusNote = res.bonus > 0 ? ` (includes +${res.bonus} streak bonus)` : '';
      return i.reply({
        embeds: [
          successEmbed(
            `Claimed **${res.amount.toLocaleString()}** coins${bonusNote}.\nStreak: **${res.streak}** day(s) • Balance: **${res.balance.toLocaleString()}**`,
            'Daily Reward',
          ),
        ],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'work') {
      const res = app.coins.work(guildId, i.user.id);
      if (!res.ok) {
        return i.reply({
          embeds: [warningEmbed(`You can work again in **${formatWait(res.retryAfterMs)}**.`, 'Work Cooldown')],
          flags: EPH,
          allowedMentions: { parse: [] },
        });
      }
      return i.reply({
        embeds: [
          successEmbed(
            `Completed **${res.job}** and earned **${res.amount.toLocaleString()}** coins.\nTotal shifts: **${res.workCount}** • Balance: **${res.balance.toLocaleString()}**`,
            'Work Completed',
          ),
        ],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'transfer') {
      const target = i.options.getUser('user', true);
      const amount = i.options.getInteger('amount', true);
      if (target.bot) {
        return i.reply({ embeds: [errorEmbed('You cannot transfer coins to a bot.')], flags: EPH });
      }
      if (target.id === i.user.id) {
        return i.reply({ embeds: [errorEmbed('You cannot transfer coins to yourself.')], flags: EPH });
      }
      const res = app.coins.transfer(guildId, i.user.id, target.id, amount);
      if (!res.ok) {
        return i.reply({ embeds: [errorEmbed(res.reason)], flags: EPH, allowedMentions: { parse: [] } });
      }
      return i.reply({
        embeds: [
          successEmbed(
            `Sent **${res.amount.toLocaleString()}** coins to <@${target.id}>.\nYour new balance: **${res.fromBalance.toLocaleString()}**`,
            'Transfer Completed',
          ),
        ],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'shop') {
      const member = i.member || (await i.guild.members.fetch(i.user.id).catch(() => null));
      return i.reply({
        ...(await app.shop.pagePayload(i.guild, member, app.shop.featuredIndex(i.guild))),
        flags: EPH,
      });
    }

    if (sub === 'inventory') {
      const target = i.options.getUser('user') || i.user;
      const items = app.coins.inventory(guildId, target.id);
      const description = items.length
        ? items.map((roleId, idx) => `**${idx + 1}.** <@&${roleId}>`).join('\n')
        : 'No shop roles purchased yet.';
      return i.reply({
        embeds: [infoEmbed(description, `Inventory — ${target.username}`)],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    }

    if (sub === 'rewards') {
      const eco = app.coins.profile(guildId, i.user.id);
      const xpInfo = app.levels?.rewardsSummary ? app.levels.rewardsSummary(guildId, i.user.id) : null;
      const embed = infoEmbed('Your current economy and activity rewards.', 'Rewards').addFields(
        {
          name: 'Daily',
          value:
            eco.dailyReadyInMs > 0
              ? `Next in ${formatWait(eco.dailyReadyInMs)} • Streak: ${eco.dailyStreak}`
              : `Ready • Streak: ${eco.dailyStreak}`,
          inline: true,
        },
        {
          name: 'Work',
          value:
            eco.workReadyInMs > 0
              ? `Next in ${formatWait(eco.workReadyInMs)} • Shifts: ${eco.workCount}`
              : `Ready • Shifts: ${eco.workCount}`,
          inline: true,
        },
      );
      if (xpInfo) {
        embed.addFields(
          {
            name: 'XP Progress',
            value: xpInfo.isMax
              ? `Level **${xpInfo.level}** (MAX) • ${xpInfo.xp.toLocaleString()} XP • ${xpInfo.multiplier}x boost`
              : `Level **${xpInfo.level}** (${xpInfo.pct}%) • ${xpInfo.xp.toLocaleString()} XP • ${xpInfo.multiplier}x boost`,
            inline: false,
          },
          {
            name: 'Activity',
            value: `${xpInfo.messages.toLocaleString()} messages • ${xpInfo.voiceMinutes.toLocaleString()} voice min • ${xpInfo.rewardsClaimed} milestone(s) claimed`,
            inline: false,
          },
        );
        if (!xpInfo.isMax && xpInfo.nextRewardCoins > 0) {
          embed.addFields({
            name: 'Next Level Reward',
            value: `Level **${xpInfo.nextLevel}** grants **${xpInfo.nextRewardCoins.toLocaleString()}** coins`,
            inline: false,
          });
        }
      }
      return i.reply({ embeds: [embed], flags: EPH, allowedMentions: { parse: [] } });
    }

    if (sub === 'leaderboard') {
      const top = app.coins.leaderboard(guildId, 10);
      const description = top.length
        ? top
            .map((entry, idx) => `**${idx + 1}.** <@${entry.userId}> — **${entry.balance.toLocaleString()}** coins`)
            .join('\n')
        : 'No coin balances recorded yet.';
      return i.reply({
        embeds: [infoEmbed(description, 'Coins Leaderboard')],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    }

    return i.reply({ embeds: [errorEmbed('Unknown coins subcommand.')], flags: EPH });
  },
  async games(app, i) {
    if (!app.games) return reply(i, 'Games are not available.');
    return app.games.handleSlash(i);
  },
  async vc(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    await i.deferReply({ flags: EPH });
    const ch = i.options.getChannel('channel', true);
    const ok = await app.voice.join(ch.id, { persist: true });
    return i.editReply({ content: ok ? `Joined <#${ch.id}>.` : 'I could not join that voice channel.' });
  },

  async add(app, i) {
    const sub = i.options.getSubcommand(false);
    if (sub === 'staff') {
      if (!isStaffManager(i.member, app)) return reply(i, DENIED);
      const role = i.options.getRole('role', true);
      const list = [...app.settings.roleManagers];
      if (!list.includes(role.id)) list.push(role.id);
      app.store.setPath('settings.roleManagers', list);
      return reply(i, `<@&${role.id}> can now use the role commands.`);
    }
    // 'coins' (a no-subcommand form cannot be registered next to subcommands; it is accepted here if it ever arrives)
    if (!isLevelManager(i.member, app)) return reply(i, DENIED);
    const user = i.options.getUser('user', true);
    const amount = i.options.getInteger('amount', true);
    const action = String(i.options.getString('action', true)).toLowerCase();
    if (amount < 1) return reply(i, 'The amount must be at least 1.');
    if (action === 'remove') {
      const r = app.coins.remove(i.guild.id, user.id, amount);
      return reply(i, `Removed ${r.removed} coins from <@${user.id}>. Balance: ${r.balance}`);
    }
    const balance = app.coins.add(i.guild.id, user.id, amount);
    return reply(i, `Added ${amount} coins to <@${user.id}>. Balance: ${balance}`);
  },

  async staff(app, i) {
    if (!isStaffManager(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    const open = sub === 'on';
    app.store.setPath('settings.staffApplicationsOpen', open);
    // Refresh the saved panel immediately so the Staff option appears/disappears
    // without waiting for the hourly refresh.
    if (app.tickets && typeof app.tickets.refreshPanel === 'function') {
      try {
        await app.tickets.refreshPanel();
      } catch (err) {
        console.warn(`[slash] staff panel refresh failed: ${err && err.message ? err.message : err}`);
      }
    }
    return reply(i, open ? 'Staff applications are now OPEN.' : 'Staff applications are now CLOSED.');
  },

  // /currency-merge — the in-Discord path to apply the wallet merge. Owner
  // only, and it asks for a button press before touching a single balance.
  async 'currency-merge'(app, i) {
    if (!isOwner(i.member)) return reply(i, DENIED);
    const bot777 = require('../bot777');
    const status = bot777.currencyMergeStatus(app);
    if (!status.ok) {
      return reply(i, `The currency merge is not available right now (${status.reason || 'unknown reason'}).`);
    }
    if (status.applied) {
      const when = Number(status.marker?.at) ? `<t:${Math.floor(Number(status.marker.at) / 1000)}:F>` : 'earlier';
      return reply(
        i,
        `The wallet merge is already applied (${when}). Nothing to do — 777 balances read the coins wallet.`,
      );
    }
    const lines = [
      `${status.total} member(s) still hold a balance in the old 777 database.`,
      `${status.conflicts} of them would go up under the merge rule (max of the two stores, never a sum).`,
      'No balance goes down and nothing is summed.',
    ];
    if (status.raises.length) {
      lines.push('', 'Highest differences:');
      for (const row of status.raises.slice(0, 5)) {
        lines.push(`• <@${row.userId}> ${row.json} → ${row.sqlite}`);
      }
    }
    lines.push('', 'Apply it now? A backup of both stores is taken first.');
    return i.reply({
      embeds: [warningEmbed(lines.join('\n'), 'Apply the wallet merge?')],
      components: [confirmRow('currency-merge', i.user.id)],
      flags: EPH,
      allowedMentions: { parse: [] },
    });
  },

  async level(app, i) {
    const sub = i.options.getSubcommand(true);
    const nf = (n) => Number(n || 0).toLocaleString('en-US');
    if (sub === 'me') {
      const picked = (typeof i.options.getUser === 'function' && i.options.getUser('user')) || i.user;
      const member = await i.guild.members.fetch(picked.id).catch(() => null);
      if (!member) return reply(i, 'Member not found.');
      return i.reply({ embeds: [levelCard(app, i.guild, member)], flags: EPH, allowedMentions: { parse: [] } });
    }
    if (sub === 'top') {
      const list = app.levels.leaderboard(i.guild.id, 10);
      const lines = list.length
        ? list.map((e, idx) => `**#${idx + 1}** <@${e.userId}> · level **${e.level}** · ${nf(e.xp)} xp`)
        : ['nobody has earned xp yet.'];
      return i.reply({
        embeds: [cardEmbed({ title: 'leaderboard', body: lines.join('\n') })],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    }
    if (!isLevelManager(i.member, app)) return reply(i, DENIED);
    if (sub === 'sync') {
      const r = await app.levels.reconcileGuild(i.guild);
      return reply(
        i,
        `checked **${r.checked}** member(s): granted **${r.granted}**, removed **${r.removed}** stale role(s), skipped **${r.skipped}** offline.`,
      );
    }
    const user = i.options.getUser('user', true);
    const member = await i.guild.members.fetch(user.id).catch(() => null);
    if (!member) return reply(i, 'Member not found.');
    if (sub === 'reset') {
      const r = await app.levels.resetMember(i.guild, member);
      return reply(i, `reset <@${member.id}> (was level **${r.level}**) and took back ${r.removed.length} role(s).`);
    }
    if (sub === 'add') {
      const amount = i.options.getInteger('amount', true);
      if (amount < 1 || amount > 100) return reply(i, 'The amount must be between 1 and 100.');
      const r = await app.levels.addLevels(i.guild, member, amount);
      return reply(i, `<@${member.id}> is now level **${r.level}**.`);
    }
    if (sub === 'grant') {
      const amount = i.options.getInteger('amount', true);
      if (amount < 1) return reply(i, 'The amount must be at least 1.');
      const r = await app.levels.adjustXp(i.guild, member, amount);
      return reply(i, `<@${member.id}> is now level **${r.level}** with **${nf(r.xp)}** xp.`);
    }
    if (sub === 'adjust') {
      const target = i.options.getInteger('level', true);
      const r = await app.levels.setLevel(i.guild, member, target);
      return reply(i, `<@${member.id}> is now level **${r.level}**.`);
    }
    return reply(i, 'Unknown level action.');
  },

  // /xp [speed] [text_xp] [voice_xp] [cooldown] — show current values, or
  // change any of them. `speed` is one plain number scaling the whole level
  // curve (2 = half the messages needed, 0.5 = double).
  async xp(app, i) {
    if (!isLevelManager(i.member, app)) return reply(i, DENIED);
    const numOpt = (name) => {
      if (typeof i.options.getNumber === 'function') {
        const v = i.options.getNumber(name);
        if (v !== null && v !== undefined) return v;
      }
      const v = typeof i.options.getInteger === 'function' ? i.options.getInteger(name) : null;
      return v === undefined ? null : v;
    };
    const intOpt = (name) => {
      const v = numOpt(name);
      return v === null ? null : Math.floor(v);
    };
    const speed = numOpt('speed');
    const textXp = intOpt('text_xp');
    const voiceXp = intOpt('voice_xp');
    const cooldown = intOpt('cooldown');

    const show = () => {
      // Read fresh values every time so the update reply reflects the write below.
      const current = app.settings.levelSystem;
      return [
        `XP speed: **${Number(current.xpSpeed) || 1}x** (level curve multiplier)`,
        `Text XP per message: **${current.textXpPerMessage}** · cooldown **${current.textCooldownSeconds}s**`,
        `Voice XP per minute: **${current.voiceXpPerMinute}**`,
        'Change with `/xp speed:2 text_xp:5 voice_xp:1 cooldown:2`.',
      ].join('\n');
    };

    if (speed === null && textXp === null && voiceXp === null && cooldown === null) return reply(i, show());
    if (speed !== null && (!Number.isFinite(speed) || speed <= 0)) return reply(i, 'Speed must be a number above 0.');

    const stored = { ...(app.store.getPath('settings.levelSystem') || {}) };
    const changes = [];
    if (speed !== null) {
      stored.xpSpeed = speed;
      changes.push(`speed **${speed}x**`);
    }
    if (textXp !== null) {
      stored.textXpPerMessage = textXp;
      changes.push(`text XP **${textXp}**`);
    }
    if (voiceXp !== null) {
      stored.voiceXpPerMinute = voiceXp;
      changes.push(`voice XP **${voiceXp}**`);
    }
    if (cooldown !== null) {
      stored.textCooldownSeconds = cooldown;
      changes.push(`cooldown **${cooldown}s**`);
    }
    app.store.setPath('settings.levelSystem', stored);
    // Rebuild the curve immediately so the new speed applies to everyone now.
    if (app.levels) app.levels.math = makeMath(app.settings.levelSystem);
    return reply(i, `Updated ${changes.join(' · ')}.\n${show()}`);
  },

  // /lvl add|edit|remove|list — role images for the level card. Level
  // Managers only (config.permissions.coinsManagerRole = 1561045275643215992)
  // or Administrators; everybody else is denied. Spec section 5: edit is
  // further restricted to that manager role ITSELF — editing any other
  // role's image via /lvl edit is blocked (add still works for new roles).
  async lvl(app, i) {
    if (!isLevelManager(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub === 'list') {
      const map = roleImages.roleImageMap(app);
      const lines = Object.entries(map).map(([roleId, file]) => `<@&${roleId}> — \`${file}\``);
      const special = Object.entries(roleImages.specialUsers(app)).map(
        ([userId, file]) => `<@${userId}> — \`${file}\``,
      );
      const embed = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('Role images — صور الرتب')
        .setDescription([...lines, ...special].join('\n').slice(0, 4000) || 'Nothing configured.')
        .setFooter({ text: 'Glory' });
      return i.reply({ embeds: [embed], flags: EPH, allowedMentions: { parse: [] } });
    }
    const role = i.options.getRole('role', true);
    if (sub === 'remove') {
      roleImages.removeRoleImage(app, role.id);
      return reply(i, `Removed the image of <@&${role.id}>.`);
    }
    if (sub === 'edit') {
      const editableRoleId = app.config.permissions?.coinsManagerRole || '1561045275643215992';
      if (role.id !== editableRoleId) {
        return reply(
          i,
          `Only the <@&${editableRoleId}> role image can be edited. Use /lvl add to assign images to other roles.`,
        );
      }
    }
    const attachment = typeof i.options.getAttachment === 'function' ? i.options.getAttachment('image') : null;
    const imageUrl = typeof i.options.getString === 'function' ? i.options.getString('image_url') : null;
    if (!attachment && !imageUrl) {
      if (sub === 'edit') return reply(i, 'Give a new image (attachment or image_url) to change.');
      const file = roleImages.defaultImage(app);
      roleImages.setRoleImage(app, role.id, file);
      return reply(i, `Added <@&${role.id}> with the default image \`${file}\`.`);
    }
    await i.deferReply({ flags: EPH });
    const existed = Boolean(roleImages.imageForRole(app, role.id));
    let file;
    try {
      const source = attachment || { url: imageUrl, name: String(imageUrl).split('/').pop() || '', contentType: '' };
      file = await roleImages.saveUploadedImage(app, source, role.id);
    } catch (err) {
      return i.editReply({ content: err.message || 'I could not save that image.' });
    }
    roleImages.setRoleImage(app, role.id, file);
    return i.editReply({
      content: `${existed ? 'Updated' : 'Added'} <@&${role.id}> image: \`${file}\`.`,
      allowedMentions: { parse: [] },
    });
  },

  // /logs — create (or reuse) the split log rooms in the logs category and
  // point every log route at its room. Only the log-manager role
  // (1561045275643215992) or the server owner.
  async logs(app, i) {
    const allowed = i.member?.id === i.guild.ownerId || hasRole(i.member, staffRoleId(app));
    if (!allowed) return reply(i, DENIED);
    await i.deferReply({ flags: EPH });
    const category = typeof i.options.getChannel === 'function' ? i.options.getChannel('category') : null;
    let r;
    try {
      r = await ensureLogChannels(app, i.guild, { categoryId: category?.id || null });
    } catch (err) {
      return i.editReply({ content: err.message || 'I could not set up the log rooms.' });
    }
    const line = (entry) => `${entry.key}: <#${entry.channel.id}>`;
    const text = [
      `Log rooms ready in <#${r.category.id}>:`,
      ...r.created.map((e) => `Created ${line(e)}`),
      ...r.existed.map((e) => `Already there ${line(e)}`),
      `${LOG_CHANNELS.length} log types covered.`,
    ].join('\n');
    return i.editReply({ content: text.slice(0, 1900), allowedMentions: { parse: [] } });
  },

  // /rec save|restore — roles & channels recovery. Log-manager role
  // (1561045275643215992) or the server owner only; admin roles are excluded
  // from restore (never edited, recreated or deleted).
  async rec(app, i) {
    const allowed = i.member?.id === i.guild.ownerId || hasRole(i.member, staffRoleId(app));
    if (!allowed) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub === 'save') {
      const snap = backup.takeSnapshot(app, i.guild);
      return reply(i, `Snapshot saved: ${snap.roles.length} role(s), ${snap.channels.length} channel(s).`);
    }
    const snap = backup.getSnapshot(app, i.guild.id);
    if (!snap)
      return reply(
        i,
        'No snapshot yet — run `/rec save` first (snapshots also save automatically on startup and on role/channel changes).',
      );
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Confirm Restore?')
      .setDescription(
        [
          'Restore roles and channels from the latest snapshot?',
          '',
          'Roles that exist now but are not in the snapshot will be deleted (admin and managed roles are never touched).',
          'Channels are recreated or edited; extra channels are kept.',
          'A pre-restore backup is saved before anything changes.',
        ].join('\n'),
      )
      .setFooter({ text: 'Glory' });
    return i.reply({
      embeds: [embed],
      components: [confirmRow('rec-restore', i.user.id)],
      flags: EPH,
      allowedMentions: { parse: [] },
    });
  },

  // /rst - reset every member's coins and levels (admins only). Shows a
  // confirmation button first; the actual reset runs in handleAdminConfirm.
  async rst(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Confirm Reset?')
      .setDescription(
        [
          'Reset coins and levels for every member?',
          '',
          "This wipes every member's coins and level progress and removes level roles.",
          'A data backup is saved before the reset. This cannot be undone from Discord.',
        ].join('\n'),
      )
      .setFooter({ text: 'Glory' });
    return i.reply({
      embeds: [embed],
      components: [confirmRow('rst', i.user.id)],
      flags: EPH,
      allowedMentions: { parse: [] },
    });
  },

  async emoji(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub === 'list') {
      const entries = autoEmoji.list(app);
      const e = new EmbedBuilder()
        .setColor(0x2b2d31)
        .setTitle('Auto emoji')
        .setDescription(
          entries.length
            ? entries
                .map((x) => `**${x.word}** → ${x.type === 'sticker' ? `sticker ${x.value}` : x.value}`)
                .join('\n')
                .slice(0, 4000)
            : 'Nothing configured.',
        );
      return i.reply({ embeds: [e], flags: EPH });
    }
    if (sub === 'reset') return reply(i, `Removed ${autoEmoji.reset(app)} entries.`);
    const word = i.options.getString('word', true);
    const input = i.options.getString('emoji', false);
    if (sub === 'remove') {
      let value = null;
      if (input) {
        const parsed = parseEmojiInput(input);
        value = parsed
          ? parsed.type === 'id'
            ? await resolveEmoji(app.client, parsed.id, i.guild)
            : parsed.value
          : null;
      }
      const n = autoEmoji.remove(app, word, value);
      return reply(i, n ? `Removed ${n} entr${n === 1 ? 'y' : 'ies'} for "${word}".` : 'Nothing matched.');
    }
    const parsed = parseEmojiInput(input);
    if (!parsed) return reply(i, 'That is not a valid emoji or ID.');
    if (parsed.type === 'id') {
      const resolved = await resolveEmoji(app.client, parsed.id, i.guild);
      if (!isRawId(resolved)) {
        const r = autoEmoji.add(app, word, 'emoji', resolved);
        return reply(i, r.added ? `Added ${resolved} for "${word}".` : 'Already exists.');
      }
      const sticker = await i.guild.stickers.fetch(parsed.id).catch(() => null);
      if (!sticker) return reply(i, 'No emoji or sticker with that ID was found.');
      const r = autoEmoji.add(app, word, 'sticker', sticker.id);
      return reply(i, r.added ? `Added sticker **${sticker.name}** for "${word}".` : 'Already exists.');
    }
    const r = autoEmoji.add(app, word, 'emoji', parsed.value);
    return reply(i, r.added ? `Added ${parsed.value} for "${word}".` : 'Already exists.');
  },

  async bost(app, i) {
    const claimed = await claimBooster(app, i.guild, i.member);
    if (!claimed.ok) return reply(i, claimed.reason);
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Booster')
      .setDescription(
        [
          claimed.already ? `انت معاك رول البوستر أصلاً <@&${claimed.roleId}>` : `اتفضل <@&${claimed.roleId}>`,
          'بقيت تلفل أسرع! الـ XP بتاعك بقى ×2',
        ].join('\n'),
      )
      .setFooter({ text: 'Glory' });
    return i.reply({ embeds: [embed], flags: EPH, allowedMentions: { parse: [] } });
  },

  // /all — hand the role to every human member; bots receive the bot role
  // (config.botAutoroleId) instead, which is also their autorole on join.
  async all(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const picked = i.options.getRole('role') || null;
    const roleId = picked?.id || app.config.allRoleId;
    if (!roleId) return reply(i, 'No role is configured for /all.');
    const roleCheck = canSelfAssignRole(app, i.guild, i.guild?.roles?.cache?.get(String(roleId)));
    if (!roleCheck.ok) return reply(i, roleCheck.reason);
    const botRoleConfigured = app.config.botAutoroleId || null;
    const botRoleId =
      botRoleConfigured && canSelfAssignRole(app, i.guild, i.guild?.roles?.cache?.get(String(botRoleConfigured))).ok
        ? botRoleConfigured
        : null;
    await i.deferReply({ flags: EPH });
    try {
      await i.guild.members.fetch(); // populate the full roster; a partial cache still works
    } catch (_) {
      /* cache is good enough */
    }
    const members = [...i.guild.members.cache.values()];
    let humans = 0;
    let bots = 0;
    let failed = 0;
    for (const m of members) {
      if (m.user?.bot) {
        if (!botRoleId || m.roles.cache.has(botRoleId)) continue;
        try {
          await m.roles.add(botRoleId, '/all bot role');
          bots += 1;
        } catch (_) {
          failed += 1;
        }
        continue;
      }
      if (m.roles.cache.has(roleId)) continue;
      try {
        await m.roles.add(roleId, '/all');
        humans += 1;
      } catch (_) {
        failed += 1;
      }
    }
    const botPart = botRoleId ? `, ${bots} bot(s) got <@&${botRoleId}>` : '';
    const failPart = failed ? `, ${failed} failed (hierarchy/permissions)` : '';
    return i.editReply({
      content: `Done: ${humans} member(s) got <@&${roleId}>${botPart}${failPart}.`,
      allowedMentions: { parse: [] },
    });
  },

  async badwords(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub === 'list') {
      const words = listBadWords(app);
      const allowed = listAllowed(app);
      const extra = allowed.length ? `\nAllowed: ${allowed.join(', ')}` : '';
      return reply(i, `${words.length ? words.join(', ') : 'No bad words set.'}${extra}`.slice(0, 1900));
    }
    const word = i.options.getString('word', true);
    const words = parseWordList(word);
    if (!words.length) return reply(i, 'Give me at least one word.');
    if (sub === 'allow' || sub === 'unallow') {
      const changed = changeAllowed(app, words, sub === 'allow');
      if (!changed.length) return reply(i, 'Nothing changed.');
      return reply(i, `${sub === 'allow' ? 'Allowed' : 'No longer allowed'}: ${changed.join(', ')}`.slice(0, 1900));
    }
    if (sub === 'add') {
      const r = addBadWords(app, words);
      if (r.failed) return reply(i, 'Could not save badwords file. Nothing changed.');
      if (!r.added.length) return reply(i, 'Those words are already filtered.');
      const dup = r.duplicates.length ? ` · Already filtered: ${r.duplicates.join(', ')}` : '';
      return reply(i, `Added ${r.added.length} word(s): ${r.added.join(', ')}${dup}`.slice(0, 1900));
    }
    if (sub === 'remove') {
      const removed = removeBadWords(app, words);
      return reply(i, removed ? `Removed ${removed} word(s).` : 'None of those words are in the list.');
    }
    return null;
  },

  // /off badwords — pauses the filter entirely (the stored words are kept).
  async off(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub !== 'badwords') return reply(i, 'Unknown system.');
    if (app.settings.badwordsEnabled === false) return reply(i, 'فلتر الباد وورد مطفى أصلاً.');
    app.store.setPath('settings.badwordsEnabled', false);
    return reply(i, 'تم إيقاف فلتر الباد وورد — الرسايل مش هتتمسح تاني لحد ما ترجع تشغّله بـ `/on badwords`.');
  },

  // /on badwords — puts the filter back on.
  async on(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub !== 'badwords') return reply(i, 'Unknown system.');
    if (app.settings.badwordsEnabled !== false) return reply(i, 'فلتر الباد وورد شغّال أصلاً.');
    app.store.setPath('settings.badwordsEnabled', true);
    const count = listBadWords(app).length;
    return reply(i, `تم تشغيل فلتر الباد وورد تاني — ${count} كلمة مفعّلة.`);
  },

  // /warn on|off ? enable/disable warn system (and badword auto-warns).
  async gif(app, i) {
    if (String(i.channelId) !== '1583509729496404240') {
      return i.reply({ content: 'الأمر ده متاح في الروم المخصص له بس.', flags: MessageFlags.Ephemeral });
    }
    const url = i.options.getString('url', true);
    const embed = new EmbedBuilder().setColor(0x2b2d31).setImage(url).setTitle('GIF').setFooter({ text: 'Glory' });
    return i.reply({ embeds: [embed] });
  },

  async pic(app, i) {
    if (String(i.channelId) !== '1583509751495532784') {
      return i.reply({ content: 'الأمر ده متاح في الروم المخصص له بس.', flags: MessageFlags.Ephemeral });
    }
    const url = i.options.getString('url', true);
    const embed = new EmbedBuilder().setColor(0x2b2d31).setImage(url).setTitle('Picture').setFooter({ text: 'Glory' });
    return i.reply({ embeds: [embed] });
  },

  async warn(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub === 'on') {
      if (app.settings.warnsEnabled !== false) return reply(i, 'نظام التحذيرات شغال بالفعل.');
      app.store.setPath('settings.warnsEnabled', true);
      return reply(i, 'تم تشغيل نظام التحذيرات. التحذيرات الجديدة هتتسجل من دلوقتي.');
    }
    if (sub === 'off') {
      if (app.settings.warnsEnabled === false) return reply(i, 'نظام التحذيرات مقفول بالفعل.');
      app.store.setPath('settings.warnsEnabled', false);
      return reply(i, 'تم إيقاف نظام التحذيرات.');
    }
    return reply(i, 'Use /warn on or /warn off.');
  },

  async shop(app, i) {
    const sub = i.options.getSubcommand(true);
    const shop = app.shop;
    const member = i.member || (await i.guild.members.fetch(i.user.id).catch(() => null));
    if (!member) return reply(i, 'Member not found.');

    if (sub === 'browse') {
      return i.reply({ ...shop.categoryPayload(i.guild, member, shop.featuredCategory()), flags: EPH });
    }
    if (sub === 'inventory') {
      return i.reply({ ...shop.inventoryPayload(i.guild, member), flags: EPH });
    }
    if (sub === 'list') {
      const items = shop.items();
      return reply(
        i,
        items.length
          ? items
              .map(
                (it, n) =>
                  `${n + 1}. **${shop.nameOf(it, i.guild)}** — **${it.price}** · ${shop.availabilityLine(it)} · \`${it.id}\``,
              )
              .join('\n')
          : 'The shop is empty.',
      );
    }
    if (!isShopManager(i.member, app)) return reply(i, DENIED);

    if (sub === 'open') {
      const sent = await i.channel.send(await shop.panelPayload(i.guild));
      app.store.setPath('messages.shopPanel', sent.id);
      app.store.setPath('messages.shopPanelChannel', i.channel.id);
      return reply(i, 'Shop panel sent.');
    }

    // The item can be named (id or name) or picked as a role (older callers).
    const itemArg = () => {
      const named = typeof i.options.getString === 'function' ? i.options.getString('item') : null;
      if (named) return shop.resolve(named);
      const picked = typeof i.options.getRole === 'function' ? i.options.getRole('role') : null;
      return picked ? shop.find(picked.id) : null;
    };

    const readImage = async (target) => {
      const attachment = typeof i.options.getAttachment === 'function' ? i.options.getAttachment('image') : null;
      const imageUrl = typeof i.options.getString === 'function' ? i.options.getString('image_url') : null;
      if (attachment) return shop.saveItemMedia(attachment, target);
      if (imageUrl) return shop.mediaFromUrl(imageUrl, target);
      return null;
    };

    if (sub === 'add') {
      const role = typeof i.options.getRole === 'function' ? i.options.getRole('role') : null;
      const price = i.options.getInteger('price', true);
      let media;
      try {
        media = await readImage(role?.id || shop.slugify(i.options.getString('name', true)));
      } catch (err) {
        warn('shop', 'could not save item image', err);
        return reply(i, 'I could not save that image; the item was not added.');
      }
      if (role) {
        const roleCheck = canSelfAssignRole(app, i.guild, role);
        if (!roleCheck.ok) return reply(i, roleCheck.reason);
      }
      const result = shop.addItem({
        name: i.options.getString('name', true),
        kind: role ? 'role' : 'consumable',
        roleId: role?.id || null,
        price,
        category: i.options.getString('category') || null,
        stock: i.options.getInteger('stock'),
        limit: i.options.getInteger('limit'),
        description: i.options.getString('description') || null,
        media,
      });
      if (!result.ok) return reply(i, result.reason);
      return reply(
        i,
        `Added **${shop.nameOf(result.item, i.guild)}** for **${result.item.price}** in \`${result.item.category}\`.`,
      );
    }

    if (sub === 'edit') {
      const item = itemArg();
      if (!item) return reply(i, 'Item not found.');
      const changes = {};
      const price = i.options.getInteger('price');
      const stock = i.options.getInteger('stock');
      const limit = i.options.getInteger('limit');
      const category = i.options.getString('category');
      const name = i.options.getString('name');
      if (price !== null && price !== undefined) changes.price = price;
      if (stock !== null && stock !== undefined) changes.stock = stock;
      if (limit !== null && limit !== undefined) changes.limit = limit;
      if (category) changes.category = category;
      if (name) changes.name = name;
      if (!Object.keys(changes).length) return reply(i, 'Give at least one field to change.');
      const updated = shop.updateItem(item.id, changes);
      if (!updated) return reply(i, 'Could not update that item.');
      return reply(i, `Updated **${shop.nameOf(updated, i.guild)}** · ${shop.availabilityLine(updated)}.`);
    }

    if (sub === 'restock') {
      const item = itemArg();
      if (!item) return reply(i, 'Item not found.');
      const updated = shop.restock(item.id, i.options.getInteger('amount', true));
      if (!updated) return reply(i, 'Could not restock that item.');
      return reply(i, `**${shop.nameOf(updated, i.guild)}** now has ${updated.stock} in stock.`);
    }

    if (sub === 'remove') {
      const item = itemArg();
      if (!item) return reply(i, 'Item not found.');
      return reply(i, shop.removeItem(item.id) ? `Removed **${shop.nameOf(item, i.guild)}**.` : 'Item not found.');
    }

    const role = i.options.getRole('role', true);
    if (sub === 'price') {
      const price = i.options.getInteger('price', true);
      return reply(
        i,
        shop.setPrice(role.id, price) ? `<@&${role.id}> now costs **${price}**.` : 'That role is not in the shop.',
      );
    }
    if (sub === 'change') {
      const price = i.options.getInteger('price');
      let media;
      try {
        media = await readImage(role.id);
      } catch (err) {
        warn('shop', `could not save item image for ${role.id}`, err);
        return reply(i, 'I could not save that image; nothing was changed.');
      }
      if ((price === null || price === undefined) && !media) {
        return reply(i, 'Give a new price, an image, or an image URL to change.');
      }
      const changes = {};
      if (price !== null && price !== undefined) changes.price = price;
      if (media) changes.media = media;
      const updated = shop.updateItem(role.id, changes);
      if (!updated) return reply(i, 'That role is not in the shop.');
      const done = [];
      if (changes.price !== undefined) done.push(`price **${changes.price}**`);
      if (media) done.push(media.kind === 'url' ? 'gif link' : 'image');
      return reply(i, `Updated <@&${role.id}>: ${done.join(' + ')}.`);
    }
    return reply(i, `Unknown shop action: ${sub}.`);
  },
};

async function handleSlash(app, interaction) {
  const handler = handlers[interaction.commandName];
  if (!handler) return false;
  try {
    await handler(app, interaction);
  } catch (err) {
    if (!isIgnorableDiscordError(err)) warn('slash', `/${interaction.commandName} failed`, err);
    try {
      const body = { content: 'Something went wrong.', flags: EPH };
      if (interaction.deferred || interaction.replied) await interaction.followUp(body);
      else await interaction.reply(body);
    } catch (_) {
      /* interaction expired */
    }
  }
  return true;
}

// Shop buttons (component interactions): paged buy browser + legacy select kept for old panels.
async function handleShopComponent(app, interaction) {
  const shop = app.shop;
  const memberOf = async () =>
    interaction.member || (await interaction.guild.members.fetch(interaction.user.id).catch(() => null));
  const id = interaction.customId || '';

  // Panel button: open the browse card.
  if (interaction.isButton?.() && id === 'shop:open') {
    const member = await memberOf();
    await interaction.reply({
      ...shop.categoryPayload(interaction.guild, member, shop.featuredCategory()),
      flags: 64,
    });
    return true;
  }

  // Inventory button: everything the member owns.
  if (interaction.isButton?.() && id === 'shop:inv') {
    const member = await memberOf();
    await interaction.reply({ ...shop.inventoryPayload(interaction.guild, member), flags: 64 });
    return true;
  }

  // Section picker.
  if (interaction.isStringSelectMenu?.() && id === 'shop:cat') {
    const member = await memberOf();
    await interaction.update(shop.categoryPayload(interaction.guild, member, interaction.values[0]));
    return true;
  }

  // Item picker: show the item's card with the buy button.
  if (interaction.isStringSelectMenu?.() && id === 'shop:pick') {
    const member = await memberOf();
    await interaction.update(shop.itemPayload(interaction.guild, member, interaction.values[0]));
    return true;
  }

  // Back to the item's section.
  if (interaction.isButton?.() && id.startsWith('shop:back:')) {
    const member = await memberOf();
    const section = id.slice('shop:back:'.length);
    await interaction.update(shop.categoryPayload(interaction.guild, member, section));
    return true;
  }

  // Buy.
  if (interaction.isButton?.() && id.startsWith('shop:buy:')) {
    const itemId = id.slice('shop:buy:'.length);
    const member = await memberOf();
    const r = member ? await shop.buy(interaction.guild, member, itemId) : { ok: false, reason: 'Member not found.' };
    if (!r.ok) {
      await interaction.update({
        embeds: [cardEmbed({ title: 'shop', body: r.reason })],
        allowedMentions: { parse: [] },
      });
      return true;
    }
    const name = shop.nameOf(r.item, interaction.guild);
    const line =
      r.kind === 'role'
        ? `you now hold <@&${r.item.roleId}>.`
        : `it is in your inventory (${r.qty}). open it from the Inventory button.`;
    await interaction.update({
      embeds: [
        cardEmbed({
          title: 'purchased',
          body: [
            `**${name}** for ${Number(r.price).toLocaleString('en-US')} coins`,
            line,
            `**wallet** · ${Number(r.balance).toLocaleString('en-US')} coins`,
          ].join('\n'),
        }),
      ],
      allowedMentions: { parse: [] },
    });
    return true;
  }

  // Open a consumable from the inventory.
  if (interaction.isStringSelectMenu?.() && id === 'shop:use') {
    const member = await memberOf();
    const result = member
      ? await shop.useItem(interaction.guild, member, interaction.values[0])
      : { ok: false, reason: 'Member not found.' };
    const body = result.ok
      ? result.kind === 'role'
        ? `you hold <@&${result.item.roleId}> again.`
        : `you opened **${shop.nameOf(result.item, interaction.guild)}**${
            result.coins ? ` and got **${Number(result.coins).toLocaleString('en-US')}** coins` : ''
          }. ${result.qty} left.`
      : result.reason;
    await interaction.update({
      embeds: [cardEmbed({ title: 'inventory', body })],
      allowedMentions: { parse: [] },
    });
    return true;
  }

  // Legacy: page browsing and the old buy-by-select menu.
  if (interaction.isButton?.() && id.startsWith('shop:page:')) {
    const [, , dir, pageText] = id.split(':');
    const page = Number(pageText) || 0;
    const total = Math.max(1, shop.categories().length);
    const next = dir === 'prev' ? (page - 1 + total) % total : (page + 1) % total;
    const member = await memberOf();
    await interaction.update(await shop.pagePayload(interaction.guild, member, next));
    return true;
  }
  if (interaction.isStringSelectMenu?.() && id === 'shop:select') {
    const member = await memberOf();
    if (!member) {
      await interaction.update({ content: 'Member not found.', components: [], allowedMentions: { parse: [] } });
      return true;
    }
    const r = await shop.buy(interaction.guild, member, interaction.values[0]);
    const text = r.ok
      ? `Purchased **${shop.nameOf(r.item, interaction.guild)}** for **${r.price}**. Balance: ${r.balance}`
      : r.reason;
    await interaction.update({ content: text, components: [], allowedMentions: { parse: [] } });
    return true;
  }
  return false;
}

// Confirmation buttons for destructive admin actions (/rst, /rec restore).
async function handleAdminConfirm(app, interaction) {
  const id = interaction.customId || '';
  if (!id.startsWith('confirm:')) return false;
  const [, action, decision, requesterId] = id.split(':');
  if (!['rst', 'rec-restore', 'currency-merge'].includes(action)) return false;
  if (interaction.user?.id !== requesterId) {
    await reply(interaction, 'Only the member who ran the command can confirm this.');
    return true;
  }
  if (decision === 'no') {
    await interaction.update({ content: 'Cancelled.', embeds: [], components: [] });
    return true;
  }
  if (decision !== 'yes') return false;

  if (action === 'rst') {
    if (!isAdmin(interaction.member, app)) {
      await interaction.update({ content: DENIED, embeds: [], components: [] });
      return true;
    }
    await interaction.deferUpdate();
    try {
      const r = await app.levels.resetGuild(interaction.guild);
      const extra = r.backup ? `\nPre-reset backup saved: \`${r.backup}\`.` : '';
      await interaction.editReply({
        content: `Reset coins and levels for **${r.users}** member(s); removed **${r.rolesRemoved}** level role(s).${extra}`,
        components: [],
        embeds: [],
        allowedMentions: { parse: [] },
      });
    } catch (err) {
      warn('slash', '/rst confirmation failed', err);
      await interaction
        .editReply({
          content: 'Reset failed. Check the logs.',
          components: [],
          embeds: [],
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
    }
    return true;
  }

  if (action === 'currency-merge') {
    if (!isOwner(interaction.member)) {
      await interaction.update({ content: DENIED, embeds: [], components: [] });
      return true;
    }
    await interaction.deferUpdate();
    const bot777 = require('../bot777');
    const res = bot777.applyCurrencyMerge(app);
    const applied = Boolean(res && res.ok && res.migration && (res.migration.applied || res.migration.skipped));
    if (!applied) {
      const why = (res && (res.reason || res.migration?.reason || res.error)) || 'unknown error';
      await interaction
        .editReply({
          content: `The wallet merge did not apply (${why}). No balance was changed.`,
          components: [],
          embeds: [],
          allowedMentions: { parse: [] },
        })
        .catch(() => {});
      return true;
    }
    const marker = res.migration.summary || {};
    const changed = Array.isArray(res.migration.changedUsers) ? res.migration.changedUsers : [];
    const head =
      res.migration.skipped === 'already_applied'
        ? 'The wallet merge was already applied; nothing changed.'
        : `Wallet merge applied: **${changed.length}** balance(s) raised out of **${Number(marker.totalSqliteUsers) || 0}** member(s) with an old 777 balance.`;
    const lines = [head];
    if (changed.length) {
      lines.push('', 'Raised:');
      for (const row of changed.slice(0, 10)) lines.push(`• <@${row.userId}> ${row.from} → ${row.to}`);
      if (changed.length > 10) lines.push(`• …and ${changed.length - 10} more`);
    }
    if (marker.backups?.json || marker.backups?.sqlite) {
      lines.push(
        '',
        `Backups: ${[marker.backups.json, marker.backups.sqlite]
          .filter(Boolean)
          .map((f) => `\`${require('path').basename(f)}\``)
          .join(', ')}`,
      );
    }
    lines.push('', '777 balances now read the coins wallet.');
    await interaction
      .editReply({ content: lines.join('\n'), components: [], embeds: [], allowedMentions: { parse: [] } })
      .catch(() => {});
    return true;
  }

  // rec-restore
  const allowed = interaction.member?.id === interaction.guild.ownerId || hasRole(interaction.member, staffRoleId(app));
  if (!allowed) {
    await interaction.update({ content: DENIED, embeds: [], components: [] });
    return true;
  }
  const snap = backup.getSnapshot(app, interaction.guild.id);
  if (!snap) {
    await interaction.update({ content: 'No snapshot yet - run `/rec save` first.', embeds: [], components: [] });
    return true;
  }
  await interaction.deferUpdate();
  try {
    // Pre-action safety copies: the JSON database file plus the current
    // guild structure, before restore deletes/edits anything.
    const backupFile = app.store.backupNow ? app.store.backupNow('pre-rec') : null;
    backup.savePreRestore(app, interaction.guild);
    const r = await backup.restore(app, interaction.guild, snap);
    const extra = backupFile ? `\nPre-restore backup saved: \`${require('path').basename(backupFile)}\`.` : '';
    await interaction.editReply({
      content: `${restoreSummary(r)}${extra}`,
      components: [],
      embeds: [],
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    warn('slash', '/rec restore confirmation failed', err);
    await interaction
      .editReply({
        content: 'Restore failed. Check the logs.',
        components: [],
        embeds: [],
        allowedMentions: { parse: [] },
      })
      .catch(() => {});
  }
  return true;
}

module.exports = { definitions, registerSlash, handleSlash, handleShopComponent, handleAdminConfirm, handlers };
