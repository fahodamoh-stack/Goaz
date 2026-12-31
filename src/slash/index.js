'use strict';

const { ChannelType, EmbedBuilder, MessageFlags, PermissionFlagsBits, SlashCommandBuilder } = require('discord.js');
const {
  isAdmin,
  isOwner,
  isLevelManager,
  isRoleManager,
  isShopManager,
  isStaffManager,
  isProtectedOwnerId,
  isSuperuserOrOwner,
  canSelfAssignRole,
} = require('../utils/permissions');
const { parseEmojiInput, resolveEmoji, isRawId } = require('../utils/emoji');
const { claimBooster } = require('../systems/boost');
const { makeMath } = require('../systems/levelMath');
const roleImages = require('../systems/roleImages');
const { ensureLogChannels, LOG_CHANNELS, logRoomsGate, logRoomsRefusal } = require('../logs/logChannels');
const backup = require('../systems/backup');
const recoveryUi = require('../systems/recoveryUi');
const autoEmoji = require('../systems/autoEmoji');
const { requireFeature } = require('../licensing/gate');
const { handleLicenseCommand } = require('../licensing/commands');
const { handleBrandCommand } = require('../branding/commands');
const brandModules = require('../branding/modules');
const autoReply = require('../systems/autoresponder');
const {
  listBadWords,
  addBadWords,
  removeBadWords,
  parseWordList,
  listAllowed,
  changeAllowed,
} = require('../systems/badwords');
const { isIgnorableDiscordError, warn } = require('../utils/errors');
const protectionSettings = require('../systems/protectionSettings');
const { setAvatar, setUsername, setNickname } = require('../systems/botIdentity');
const { serPayload } = require('../systems/serverCard');
const { infoEmbed, successEmbed, errorEmbed, warningEmbed, cardEmbed } = require('../utils/embedStyle');
const securitySlash = require('./securitySlash');
const { levelCard } = require('../commands/levelCommands');
const {
  customizeDefinition,
  commandsDefinition,
  handleCustomize,
  handleCommands,
  autocomplete: customizeAutocomplete,
  resetAll: customizeResetAll,
} = require('./customize');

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

  // /autoresponder — the prefix command's add / delete / list, same cards.
  const autoresponder = new SlashCommandBuilder()
    .setName('autoresponder')
    .setDescription('Automatic replies')
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('Add a word and the reply the bot gives')
        .addStringOption((o) =>
          o.setName('trigger').setDescription('Word or phrase to watch for').setMaxLength(80).setRequired(true),
        )
        .addStringOption((o) =>
          o.setName('reply').setDescription('What the bot answers').setMaxLength(1500).setRequired(true),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('delete')
        .setDescription('Delete a word and its reply')
        .addStringOption((o) =>
          o.setName('trigger').setDescription('Word or phrase to delete').setMaxLength(80).setRequired(true),
        ),
    )
    .addSubcommand((s) => s.setName('list').setDescription('List every automatic reply'));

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
    )
    .addSubcommand((s) =>
      s
        .setName('refund')
        .setDescription('Take back a bought shop role and pay the member back')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('restore')
        .setDescription('Give a member back the shop roles they paid for and no longer wear')
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)),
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

  // /logs — set up the split log rooms inside the logs category. Server owner,
  // an Administrator, the log-manager role (1561045275643215992) or the bot
  // owner's account may run it; logRoomsGate explains a refusal check by check.
  const logs = new SlashCommandBuilder()
    .setName('logs')
    .setDescription('Create/refresh the split log rooms in the logs category')
    .addChannelOption((o) =>
      o
        .setName('category')
        .setDescription('Logs category (defaults to the configured one)')
        .setRequired(false)
        .addChannelTypes(ChannelType.GuildCategory),
    )
    .addBooleanOption((o) =>
      o
        .setName('cleanup')
        .setDescription('Also delete the old split log rooms this bot made in that category')
        .setRequired(false),
    );

  // /rec — the short legacy alias of /rc (same engine, latest good snapshot).
  const rec = new SlashCommandBuilder()
    .setName('rec')
    .setDescription('Save or restore the latest roles/channels snapshot (short form of /rc)')
    .addSubcommand((s) => s.setName('save').setDescription('Save a fresh roles + channels snapshot now'))
    .addSubcommand((s) =>
      s.setName('restore').setDescription('Restore roles (except admin roles) and channels from the latest snapshot'),
    );

  // /rc — the full recovery surface: rolling snapshot history, a preview of the
  // diff, and a selective restore (everything, roles, channels, members, or one
  // item). Same engine as /rec and `.rc`, one snapshot store.
  const snapshotOption = (o) =>
    o
      .setName('snapshot')
      .setDescription('Snapshot: number (1 = newest), 2h, 30m, "pre", or an id. Empty = last good')
      .setRequired(false);
  const scopeOption = (o) =>
    o
      .setName('scope')
      .setDescription('What to restore')
      .setRequired(false)
      .addChoices(
        { name: 'Everything', value: 'all' },
        { name: 'Roles only', value: 'roles' },
        { name: 'Channels only', value: 'channels' },
        { name: 'Members only', value: 'members' },
      );
  const itemOption = (o) =>
    o.setName('item').setDescription('Restore only one role, channel or member by ID').setRequired(false);

  const rc = new SlashCommandBuilder()
    .setName('rc')
    .setDescription('Recovery: snapshot history, preview and restore of roles, channels and members')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => s.setName('save').setDescription('Take a snapshot now'))
    .addSubcommand((s) => s.setName('list').setDescription('List the stored snapshots, newest first'))
    .addSubcommand((s) => s.setName('status').setDescription('Show the automatic snapshot status'))
    .addSubcommand((s) =>
      s
        .setName('preview')
        .setDescription('Preview what a restore would change (nothing is touched)')
        .addStringOption(snapshotOption)
        .addStringOption(scopeOption)
        .addStringOption(itemOption),
    )
    .addSubcommand((s) =>
      s
        .setName('restore')
        .setDescription('Restore from a snapshot (preview + confirmation first)')
        .addStringOption(snapshotOption)
        .addStringOption(scopeOption)
        .addStringOption(itemOption)
        .addBooleanOption((o) =>
          o
            .setName('exact')
            .setDescription('Also delete roles added after the snapshot (channels are never deleted)')
            .setRequired(false),
        ),
    );

  const rst = new SlashCommandBuilder().setName('rst').setDescription('Reset all coins and levels for every member');

  // /protection — status and switches for anti-nuke, anti-raid and anti-spam.
  // Owner only: these switches decide whether the bot fights back.
  const protection = new SlashCommandBuilder()
    .setName('protection')
    .setDescription('Protection status and switches (server owner only)')
    .setDefaultMemberPermissions(PermissionFlagsBits.Administrator)
    .addSubcommand((s) => s.setName('status').setDescription('Show what protection is on'))
    .addSubcommand((s) =>
      s
        .setName('set')
        .setDescription('Turn a protection on or off')
        .addStringOption((o) =>
          o
            .setName('feature')
            .setDescription('Feature')
            .setRequired(true)
            .addChoices(
              { name: 'Anti-nuke', value: 'antinuke' },
              { name: 'Anti-raid', value: 'antiraid' },
              { name: 'Anti-spam', value: 'antispam' },
              { name: 'Slash rate limit', value: 'slashratelimit' },
            ),
        )
        .addStringOption((o) =>
          o
            .setName('state')
            .setDescription('On or off')
            .setRequired(true)
            .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('whitelist')
        .setDescription('Exempt a member from every protection')
        .addStringOption((o) =>
          o
            .setName('action')
            .setDescription('Add or remove')
            .setRequired(true)
            .addChoices({ name: 'Add', value: 'add' }, { name: 'Remove', value: 'remove' }),
        )
        .addUserOption((o) => o.setName('user').setDescription('Member').setRequired(true)),
    );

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

  // /reactionroles — admin-built reaction-role panels: one message, one emoji
  // per role. Members react to take a role and un-react to drop it.
  const reactionRoles = new SlashCommandBuilder()
    .setName('reactionroles')
    .setDescription('Reaction-role panels: react to get a role, un-react to lose it')
    .addSubcommand((s) =>
      s
        .setName('create')
        .setDescription('Send a new empty reaction-role panel in a channel')
        .addChannelOption((o) =>
          o
            .setName('channel')
            .setDescription('Where to send the panel (default: here)')
            .setRequired(false)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement),
        )
        .addStringOption((o) => o.setName('title').setDescription('Panel title').setRequired(false))
        .addStringOption((o) =>
          o
            .setName('mode')
            .setDescription('How many roles a member may hold from this panel')
            .setRequired(false)
            .addChoices({ name: 'Many roles', value: 'multi' }, { name: 'One role at a time', value: 'single' }),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('add')
        .setDescription('Add an emoji -> role entry to a panel')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
        .addStringOption((o) => o.setName('emoji').setDescription('Emoji or emoji id').setRequired(true))
        .addStringOption((o) =>
          o.setName('message_id').setDescription('Panel message id (default: the newest panel)').setRequired(false),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('remove')
        .setDescription('Remove a role from a panel')
        .addRoleOption((o) => o.setName('role').setDescription('Role').setRequired(true))
        .addStringOption((o) =>
          o.setName('message_id').setDescription('Panel message id (default: the newest panel)').setRequired(false),
        ),
    )
    .addSubcommand((s) => s.setName('list').setDescription('List the reaction-role panels and their entries'))
    .addSubcommand((s) =>
      s
        .setName('delete')
        .setDescription('Delete a panel and its message')
        .addStringOption((o) =>
          o.setName('message_id').setDescription('Panel message id (default: the newest panel)').setRequired(false),
        ),
    )
    .addSubcommand((s) => s.setName('refresh').setDescription('Re-render every panel and drop deleted roles'));

  // /license - the plan this server is on, activating a key, and the owner's
  // key tools. Sold features are refused through licensing/gate.js, never by
  // checking a plan here.
  const license = new SlashCommandBuilder()
    .setName('license')
    .setDescription('Plan, licence key and paid features for this server')
    .addSubcommand((s) => s.setName('status').setDescription('Show this server plan, expiry and what is locked'))
    .addSubcommand((s) => s.setName('plans').setDescription('Show the plans and what each one includes'))
    .addSubcommand((s) =>
      s
        .setName('activate')
        .setDescription('Activate a licence key on this server')
        .addStringOption((o) => o.setName('key').setDescription('Licence key').setRequired(true)),
    )
    .addSubcommand((s) =>
      s.setName('deactivate').setDescription('Release this server key so it can be used on another server'),
    )
    .addSubcommand((s) =>
      s
        .setName('purchase')
        .setDescription('Buy the bot or a Pro plan: the owner gets your request')
        .addStringOption((o) =>
          o
            .setName('plan')
            .setDescription('What you want (or leave it out to see both)')
            .setRequired(false)
            .addChoices({ name: 'Pro - $5 / month', value: 'pro' }, { name: 'The whole bot - $45 once', value: 'bot' }),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('generate')
        .setDescription('Owner: create licence keys')
        .addStringOption((o) =>
          o.setName('plan').setDescription('Plan').setRequired(true).addChoices({ name: 'Pro', value: 'pro' }),
        )
        .addIntegerOption((o) =>
          o.setName('days').setDescription('Term in days (defaults to the plan term)').setMinValue(1).setMaxValue(3650),
        )
        .addIntegerOption((o) =>
          o.setName('count').setDescription('How many keys (default 1)').setMinValue(1).setMaxValue(25),
        )
        .addStringOption((o) => o.setName('note').setDescription('Note for yourself: customer, order number')),
    )
    .addSubcommand((s) =>
      s
        .setName('revoke')
        .setDescription('Owner: revoke a key and every server using it')
        .addStringOption((o) => o.setName('key').setDescription('Licence key').setRequired(true))
        .addStringOption((o) => o.setName('reason').setDescription('Why it is being revoked')),
    )
    .addSubcommand((s) => s.setName('list').setDescription('Owner: list licence keys'))
    .addSubcommand((s) => s.setName('servers').setDescription('Owner: list servers, their plan and expiry'))
    .addSubcommand((s) =>
      s
        .setName('extend')
        .setDescription('Owner: add days to a licence')
        // Required options come first: Discord rejects a payload that puts a
        // required option after an optional one (50035).
        .addIntegerOption((o) =>
          o.setName('days').setDescription('Days to add').setMinValue(1).setMaxValue(3650).setRequired(true),
        )
        .addStringOption((o) => o.setName('key').setDescription('Licence key'))
        .addStringOption((o) => o.setName('server').setDescription('Or a server id')),
    );

  // /brand - the customer's own customisation: name, colours, footer,
  // language, emoji, module switches, artwork, nickname pattern and presets.
  const brand = new SlashCommandBuilder()
    .setName('brand')
    .setDescription('Make the bot yours: name, colours, language, modules')
    .addSubcommand((s) => s.setName('show').setDescription('Show this server branding and which modules are on'))
    .addSubcommand((s) => s.setName('presets').setDescription('List the ready-made looks'))
    .addSubcommand((s) =>
      s
        .setName('preset')
        .setDescription('Apply a ready-made look')
        .addStringOption((o) => o.setName('name').setDescription('Preset name').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('name')
        .setDescription('Set the bot name shown in messages')
        .addStringOption((o) => o.setName('text').setDescription('New name').setRequired(true).setMaxLength(60)),
    )
    .addSubcommand((s) =>
      s
        .setName('colour')
        .setDescription('Set the embed colour')
        .addStringOption((o) => o.setName('hex').setDescription('Colour as #rrggbb').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('footer')
        .setDescription('Set the footer text ({brand} becomes the name)')
        .addStringOption((o) => o.setName('text').setDescription('Footer').setRequired(true).setMaxLength(120)),
    )
    .addSubcommand((s) =>
      s
        .setName('language')
        .setDescription('Set the language of the bot messages')
        .addStringOption((o) =>
          o
            .setName('language')
            .setDescription('Language')
            .setRequired(true)
            .addChoices({ name: 'English', value: 'en' }, { name: 'العربية', value: 'ar' }),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('module')
        .setDescription('Switch a system on or off')
        .addStringOption((o) =>
          o
            .setName('module')
            .setDescription('Module')
            .setRequired(true)
            .addChoices(...brandModules.moduleList().map((m) => ({ name: m.label, value: m.key }))),
        )
        .addStringOption((o) =>
          o
            .setName('state')
            .setDescription('On or off')
            .setRequired(true)
            .addChoices({ name: 'On', value: 'on' }, { name: 'Off', value: 'off' }),
        ),
    )
    .addSubcommand((s) =>
      s
        .setName('artwork')
        .setDescription('Upload the welcome or rules image')
        .addStringOption((o) =>
          o
            .setName('kind')
            .setDescription('Which card')
            .setRequired(true)
            .addChoices({ name: 'Welcome', value: 'welcome' }, { name: 'Rules', value: 'rules' }),
        )
        .addAttachmentOption((o) => o.setName('image').setDescription('The image').setRequired(true)),
    )
    .addSubcommand((s) =>
      s
        .setName('nickname')
        .setDescription("Set the bot's nickname here ({server} and {brand} work)")
        .addStringOption((o) => o.setName('pattern').setDescription('Pattern, empty to clear').setMaxLength(32)),
    )
    .addSubcommand((s) =>
      s
        .setName('reset')
        .setDescription('Reset a section to the defaults')
        .addStringOption((o) =>
          o
            .setName('section')
            .setDescription('Which section')
            .setRequired(true)
            .addChoices(
              { name: 'Everything', value: 'all' },
              { name: 'Theme', value: 'theme' },
              { name: 'Language', value: 'language' },
              { name: 'Modules', value: 'modules' },
              { name: 'Emoji', value: 'emoji' },
              { name: 'Artwork', value: 'artwork' },
              { name: 'Nickname', value: 'nickname' },
            ),
        ),
    );

  const avatar = new SlashCommandBuilder()
    .setName('avatar')
    .setDescription('Change the bot avatar (superusers only)')
    .addAttachmentOption((o) =>
      o.setName('image').setDescription('Image file (png, jpg, gif or webp)').setRequired(false),
    )
    .addStringOption((o) => o.setName('url').setDescription('Or an image link').setRequired(false));

  const username = new SlashCommandBuilder()
    .setName('username')
    .setDescription('Change the bot username (superusers only)')
    .addStringOption((o) =>
      o.setName('name').setDescription('New username').setRequired(true).setMinLength(2).setMaxLength(32),
    );

  const ser = new SlashCommandBuilder().setName('ser').setDescription('Show this server identity card');

  const nickname = new SlashCommandBuilder()
    .setName('nickname')
    .setDescription('Set the bot nickname in this server (superusers only)')
    .addStringOption((o) =>
      o.setName('name').setDescription('New nickname; leave it empty to clear').setRequired(false).setMaxLength(32),
    );

  return [
    vc,
    add,
    avatar,
    username,
    nickname,
    ser,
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
    rc,
    rst,
    protection,
    gif,
    pic,
    games,
    coins,
    staff,
    currencyMerge,
    // Security suite: /verify, /honeypot, /antiraid, /beast, /automod,
    // /antilink, /trust, /security. Same handlers as the dot commands.
    ...securitySlash.definitions(),
    license,
    brand,
    reactionRoles,
    customizeDefinition(),
    commandsDefinition(),
    autoresponder,
  ].map((b) => b.toJSON());
}

// Registered in the discovered guild only.
async function registerSlash(app, guild) {
  app.slashHandlers = handlers;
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
  // Never hand Discord a payload it will reject: a required option placed after
  // an optional one is a 50035 that leaves the whole registration dead. The
  // validator walks every command, subcommand and group before we send anything.
  const problems = validateCommandPayload(defs);
  if (problems.length) {
    for (const problem of problems) warn('slash', problem);
    throw new Error(`slash payload invalid: ${problems.length} problem(s)`);
  }
  await guild.commands.set(defs);
  console.log(`[slash] registered ${defs.length} commands in guild ${guild.id}`);
  return defs.length;
}

// Discord's ordering rule: within one options array, every required option must
// come before any optional one. Checks the whole tree and returns readable
// problems instead of letting the API reject the registration.
function validateCommandPayload(defs = []) {
  const problems = [];
  const walk = (options, path) => {
    let seenOptional = null;
    (options || []).forEach((option, index) => {
      if (!option.required) seenOptional = seenOptional || option.name;
      else if (seenOptional) {
        problems.push(`${path} option ${index} "${option.name}" is required but comes after optional "${seenOptional}"`);
      }
      if (Array.isArray(option.options)) walk(option.options, `${path}/${option.name}`);
    });
  };
  defs.forEach((def) => {
    if (Array.isArray(def.options)) walk(def.options, `/${def.name}`);
  });
  return problems;
}

const reply = (interaction, content) => interaction.reply({ content, flags: EPH, allowedMentions: { parse: [] } });

// Destructive admin actions (/rst, /rc restore, /rec restore) require an
// explicit button press from the same member. Custom id:
// confirm:<action>:<yes|no>:<requesterId>[:<token>] — the token carries the
// snapshot and options chosen in the preview.
const confirmRow = recoveryUi.confirmRow;

// Recovery is admin-only: the server owner, Administrator/ManageGuild, or the
// configured admin role. Restoring is a structural, hard-to-undo action.
function canRecover(member, app) {
  return isOwner(member, app) || isAdmin(member, app);
}

// One confirmation line for /rc save and /rec save.
function saveSnapshotReply(app, i) {
  const snap = backup.takeSnapshot(app, i.guild, { source: 'manual' });
  const entry = backup.listHistory(app, i.guild.id)[0];
  const members = Array.isArray(snap.members) ? snap.members.length : 0;
  return reply(
    i,
    `Snapshot saved: ${snap.roles.length} role(s), ${snap.channels.length} channel(s), ${members} member record(s)${entry ? ` · \`${entry.id}\`` : ''}.`,
  );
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
  // Security slash commands reuse the text command objects (one implementation).
  ...securitySlash.handlers(),
  // Bot identity: superusers only. Discord rate-limits these hard, so a
  // refusal is reported in plain words (see systems/botIdentity).
  async avatar(app, i) {
    if (!isSuperuserOrOwner(app, i.member)) return reply(i, DENIED);
    const attachment = typeof i.options.getAttachment === 'function' ? i.options.getAttachment('image') : null;
    const url = typeof i.options.getString === 'function' ? i.options.getString('url') : null;
    if (!attachment && !url) return reply(i, 'Attach an image or give an image link.');
    await i.deferReply({ flags: EPH });
    let buffer = null;
    if (attachment) buffer = await app.fetchBuffer(attachment.url).catch(() => null);
    const result = await setAvatar(app, buffer ? { buffer } : { url });
    if (!result.ok) return i.editReply({ content: result.reason, allowedMentions: { parse: [] } });
    return i.editReply({
      embeds: [
        successEmbed(
          `Avatar updated.
Before: ${result.before}
After: ${result.after}`,
          'Bot avatar',
        ),
      ],
      allowedMentions: { parse: [] },
    });
  },

  async username(app, i) {
    if (!isSuperuserOrOwner(app, i.member)) return reply(i, DENIED);
    const name = typeof i.options.getString === 'function' ? i.options.getString('name') : null;
    const result = await setUsername(app, name);
    if (!result.ok) return reply(i, result.reason);
    return reply(i, result.message);
  },

  // Server identity card (systems/serverCard.js).
  async ser(app, i) {
    if (!i.guild) return reply(i, 'This works inside a server only.');
    return i.reply(serPayload(app, i.guild, i.member));
  },

  async nickname(app, i) {
    if (!isSuperuserOrOwner(app, i.member)) return reply(i, DENIED);
    const name = typeof i.options.getString === 'function' ? i.options.getString('name') : '';
    const result = await setNickname(app, i.guild, name);
    if (!result.ok) return reply(i, result.reason);
    return reply(i, result.message);
  },

  async autoresponder(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub === 'list') {
      return i.reply({ embeds: [autoReply.listCard(app)], flags: EPH, allowedMentions: { parse: [] } });
    }
    const trigger = i.options.getString('trigger', true);
    if (sub === 'add') {
      const res = autoReply.add(app, { trigger, reply: i.options.getString('reply', true), by: i.user?.id });
      if (!res.ok) {
        return i.reply({
          embeds: [warningEmbed(res.reason, 'الردود التلقائية')],
          flags: EPH,
          allowedMentions: { parse: [] },
        });
      }
      return i.reply({ embeds: [autoReply.addedCard(app, res.entry)], flags: EPH, allowedMentions: { parse: [] } });
    }
    const res = autoReply.remove(app, trigger);
    if (!res.ok) {
      return i.reply({
        embeds: [warningEmbed(res.reason, 'الردود التلقائية')],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    }
    return i.reply({ embeds: [autoReply.removedCard(app, res.entry)], flags: EPH, allowedMentions: { parse: [] } });
  },

  async coins(app, i) {
    const guildId = i.guildId || i.guild?.id;
    if (!guildId) return i.reply({ embeds: [errorEmbed('This command can only be used in a server.')], flags: EPH });
    const sub = i.options.getSubcommand(true);

    if (sub === 'balance') {
      const target = i.options.getUser('user') || i.user;
      const profile = app.coins.profile(guildId, target.id);
      // Wallet in text: one fact per line, one number format, Arabic. A value
      // the profile does not hold reads as not set instead of a zero that
      // looks like real data.
      const n = (value) => (Number.isFinite(Number(value)) ? Number(value).toLocaleString('en-US') : 'مش متظبط');
      const embed = infoEmbed(`**${target.username}**`, 'المحفظة').addFields(
        { name: 'الرصيد', value: `${n(profile.balance)} كوين`, inline: false },
        { name: 'سلسلة الديلي', value: `${n(profile.dailyStreak)} يوم`, inline: true },
        { name: 'الشيفتات', value: n(profile.workCount), inline: true },
        { name: 'أصناف المتجر', value: n(profile.itemsCount), inline: true },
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
      const items = app.coins.inventory(guildId, target.id).filter((id) => i.guild.roles.cache.has(id));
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
    if (!(await requireFeature(app, i, 'games'))) return;
    return app.games.handleSlash(i);
  },
  async vc(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    if (!(await requireFeature(app, i, 'voice247'))) return;
    await i.deferReply({ flags: EPH });
    const ch = i.options.getChannel('channel', true);
    const ok = await app.voice.join(ch.id, { persist: true });
    return i.editReply({ content: ok ? `Joined <#${ch.id}>.` : 'I could not join that voice channel.' });
  },

  async license(app, i) {
    return handleLicenseCommand(app, i);
  },

  async brand(app, i) {
    return handleBrandCommand(app, i);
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
    if (!isOwner(i.member, app)) return reply(i, DENIED);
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
  // point every log route at its room. The gate is logRoomsGate: server owner,
  // Administrator, the log-manager role, or the bot owner's account.
  async logs(app, i) {
    const gate = logRoomsGate(i.member, app);
    if (!gate.ok) return reply(i, logRoomsRefusal(i.member, gate));
    await i.deferReply({ flags: EPH });
    const category = typeof i.options.getChannel === 'function' ? i.options.getChannel('category') : null;
    const cleanup = typeof i.options.getBoolean === 'function' ? i.options.getBoolean('cleanup') === true : false;
    let r;
    try {
      r = await ensureLogChannels(app, i.guild, { categoryId: category?.id || null, cleanup });
    } catch (err) {
      return i.editReply({ content: err.message || 'I could not set up the log rooms.' });
    }
    const line = (entry) => `${entry.key}: <#${entry.channel.id}>`;
    const text = [
      `Log rooms ready in <#${r.category.id}>:`,
      ...r.created.map((e) => `Created ${line(e)}`),
      ...r.existed.map((e) => `Already there ${line(e)}`),
      ...r.deleted.map((e) => `Removed old room ${e.name} (${e.id})`),
      `${LOG_CHANNELS.length} categories covered.`,
    ].join('\n');
    return i.editReply({ content: text.slice(0, 1900), allowedMentions: { parse: [] } });
  },

  // /rec save|restore — the short form of /rc. Same snapshot store and same
  // engine; restore targets the last good snapshot. Admin roles are excluded
  // from restore (never edited, recreated or deleted).
  async rec(app, i) {
    if (!canRecover(i.member, app)) return reply(i, DENIED);
    if (!(await requireFeature(app, i, 'backups'))) return;
    const sub = i.options.getSubcommand(true);
    if (sub === 'save') return saveSnapshotReply(app, i);
    const found = backup.latestTarget(app, i.guild.id);
    if (!found)
      return reply(
        i,
        'No snapshot yet — run `/rec save` first (snapshots also save automatically every 30 minutes and on role/channel changes).',
      );
    const plan = backup.previewPlan(app, i.guild, found.snap, { scope: 'all' });
    const token = backup.createPending({
      guildId: i.guild.id,
      entry: found.entry,
      scope: plan.scope,
      exact: false,
      targetId: null,
      actorId: i.user.id,
      via: 'slash /rec',
    });
    return i.reply({
      embeds: [recoveryUi.previewEmbed(plan, { title: 'Confirm Restore?' })],
      components: [recoveryUi.confirmRow('rec-restore', i.user.id, token)],
      flags: EPH,
      allowedMentions: { parse: [] },
    });
  },

  // /rc — snapshot history, preview and selective restore. Admin only.
  async rc(app, i) {
    if (!canRecover(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    if (sub === 'save') return saveSnapshotReply(app, i);
    if (sub === 'list')
      return i.reply({
        embeds: [recoveryUi.historyEmbed(app, i.guild.id)],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    if (sub === 'status')
      return i.reply({ embeds: [recoveryUi.statusEmbed(app, i.guild.id)], flags: EPH, allowedMentions: { parse: [] } });
    const ref = (i.options.getString('snapshot') || '').trim();
    const found = backup.resolveSnapshot(app, i.guild.id, ref);
    if (!found)
      return reply(
        i,
        ref
          ? `No snapshot matches "${ref}". Run \`/rc list\` to see the stored ones.`
          : 'No snapshot yet — run `/rc save` first.',
      );
    const scope = i.options.getString('scope') || 'all';
    const item = (i.options.getString('item') || '').trim();
    const exact = Boolean(i.options.getBoolean('exact'));
    const plan = backup.previewPlan(app, i.guild, found.snap, { scope, targetId: item, exact });
    if (item && !plan.targetFound) return reply(i, `\`${item}\` is not a role, channel or member in that snapshot.`);
    if (sub === 'preview')
      return i.reply({ embeds: [recoveryUi.previewEmbed(plan)], flags: EPH, allowedMentions: { parse: [] } });
    const token = backup.createPending({
      guildId: i.guild.id,
      entry: found.entry,
      scope: plan.scope,
      exact,
      targetId: item || null,
      actorId: i.user.id,
      via: 'slash /rc',
    });
    return i.reply({
      embeds: [recoveryUi.previewEmbed(plan, { title: 'Confirm restore' })],
      components: [recoveryUi.confirmRow('rc-restore', i.user.id, token)],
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

  // /protection — owner-only view and switches. The anti-nuke reversal and the
  // anti-raid kicks are automated, so the owner needs a way to see and stop
  // them without editing config.json and restarting.
  async protection(app, i) {
    if (!isOwner(i.member, app) && !isProtectedOwnerId(i.user?.id)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    const features = ['antinuke', 'antiraid', 'antispam', 'slashratelimit'];
    if (sub === 'set') {
      const feature = String(i.options.getString('feature', true) || '').toLowerCase();
      const on = i.options.getString('state', true) === 'on';
      if (!features.includes(feature)) return reply(i, 'Unknown feature.');
      protectionSettings.setEnabled(app, feature, on);
      if (feature === 'antiraid' && !on) app.antiRaid?.clear?.();
      return reply(i, `${feature} is now **${on ? 'on' : 'off'}**.`);
    }
    if (sub === 'whitelist') {
      const action = i.options.getString('action', true);
      const user = i.options.getUser('user', true);
      if (action === 'add') {
        protectionSettings.addToWhitelist(app, user.id);
        return reply(i, `<@${user.id}> is whitelisted: no protection applies to them.`);
      }
      protectionSettings.removeFromWhitelist(app, user.id);
      return reply(i, `<@${user.id}> is no longer whitelisted.`);
    }
    const lines = features.map((f) => `**${f}**: ${protectionSettings.isEnabled(app, f) ? 'on' : 'off'}`);
    const white = [...protectionSettings.whitelistIds(app)];
    const raid = app.antiRaid?.inRaid?.(i.guildId || i.guild?.id);
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle('Protection')
      .setDescription(
        [
          ...lines,
          '',
          `**Whitelisted**: ${white.length ? white.map((id) => `<@${id}>`).join(', ') : 'nobody'}`,
          `**Raid mode**: ${raid ? `on until <t:${Math.floor(raid.until / 1000)}:R>` : 'off'}`,
          '',
          'Anti-nuke needs the bot to hold **View Audit Log**.',
        ].join('\n'),
      )
      .setFooter({ text: 'Glory' });
    return i.reply({ embeds: [embed], flags: EPH, allowedMentions: { parse: [] } });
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
    // The room is configurable (settings -> config.json channels.gifRoom)
    // instead of a guild id baked into the command.
    const room = String(app.settings.channel('gifRoom') || '1583509729496404240');
    if (String(i.channelId) !== room) {
      return i.reply({ content: 'الأمر ده متاح في الروم المخصص له بس.', flags: MessageFlags.Ephemeral });
    }
    const url = i.options.getString('url', true);
    const embed = new EmbedBuilder().setColor(0x2b2d31).setImage(url).setTitle('GIF').setFooter({ text: 'Glory' });
    return i.reply({ embeds: [embed] });
  },

  async pic(app, i) {
    const room = String(app.settings.channel('pictureRoom') || '1583509751495532784');
    if (String(i.channelId) !== room) {
      return i.reply({ content: 'الأمر ده متاح في الروم المخصص له بس.', flags: MessageFlags.Ephemeral });
    }
    const url = i.options.getString('url', true);
    const embed = new EmbedBuilder().setColor(0x2b2d31).setImage(url).setTitle('Picture').setFooter({ text: 'Glory' });
    return i.reply({ embeds: [embed] });
  },

  async warn(app, i) {
    if (!isAdmin(i.member, app)) return reply(i, DENIED);
    const sub = i.options.getSubcommand(true);
    // Follows /customize language, so the reply matches the rest of the bot.
    const ar = app.customize.language(i.guildId || i.guild?.id) === 'ar';
    if (sub === 'on') {
      if (app.settings.warnsEnabled !== false)
        return reply(i, ar ? 'نظام التحذيرات شغال بالفعل.' : 'Warnings are already on.');
      app.store.setPath('settings.warnsEnabled', true);
      return reply(
        i,
        ar
          ? 'تم تشغيل نظام التحذيرات. التحذيرات الجديدة هتتسجل من دلوقتي.'
          : 'Warnings are on. New warnings are recorded from now on.',
      );
    }
    if (sub === 'off') {
      if (app.settings.warnsEnabled === false)
        return reply(i, ar ? 'نظام التحذيرات مقفول بالفعل.' : 'Warnings are already off.');
      app.store.setPath('settings.warnsEnabled', false);
      return reply(i, ar ? 'تم إيقاف نظام التحذيرات.' : 'Warnings are off.');
    }
    return reply(i, 'Use /warn on or /warn off.');
  },

  async reactionroles(app, i) {
    if (!isRoleManager(i.member, app)) return reply(i, DENIED);
    const panels = app.rolePanels;
    if (!panels) return reply(i, 'Reaction-role panels are not available.');
    const sub = i.options.getSubcommand(true);

    if (sub === 'create') {
      const channel = i.options.getChannel('channel') || i.channel;
      const res = await panels.create({
        channel,
        title: i.options.getString('title') || undefined,
        mode: i.options.getString('mode') || 'multi',
      });
      if (!res.ok) return reply(i, res.reason);
      return reply(
        i,
        `Panel sent in <#${channel.id}> (message \`${res.panel.messageId}\`). Add roles with /reactionroles add.`,
      );
    }

    if (sub === 'list') {
      const list = panels.panels();
      if (!list.length) return reply(i, 'No reaction-role panels yet. Create one with /reactionroles create.');
      const lines = list.map((p, n) => {
        const entries = p.entries.length
          ? p.entries.map((e) => `${e.emojiId} <@&${e.roleId}>`).join(', ')
          : 'no roles yet';
        const where = p.missing ? ' — message deleted' : '';
        return `**${n + 1}.** ${p.title} • <#${p.channelId}> • \`${p.messageId}\` • ${p.mode}${where}\n${entries}`;
      });
      return reply(i, lines.join('\n\n'));
    }

    if (sub === 'refresh') {
      const res = await panels.refreshAll();
      return reply(i, `Refreshed ${res.updated}/${res.total} reaction-role panel(s).`);
    }

    const messageId = i.options.getString('message_id') || undefined;

    if (sub === 'add') {
      const role = i.options.getRole('role', true);
      const emoji = i.options.getString('emoji', true);
      const res = await panels.addEntry(messageId, role.id, emoji);
      return reply(i, res.ok ? `Added ${emoji} → <@&${role.id}>.` : res.reason);
    }

    if (sub === 'remove') {
      const role = i.options.getRole('role', true);
      const res = await panels.removeEntry(messageId, role.id);
      return reply(i, res.ok ? `Removed <@&${role.id}> from the panel.` : res.reason);
    }

    if (sub === 'delete') {
      const res = await panels.removePanel(messageId);
      return reply(i, res.ok ? 'Panel deleted.' : res.reason);
    }
    return null;
  },

  async customize(app, i) {
    return handleCustomize(app, i);
  },

  async commands(app, i) {
    return handleCommands(app, i);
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
    if (sub === 'restore') {
      const user = i.options.getUser('user', true);
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      if (!member) return reply(i, 'Member not found.');
      const res = await shop.restoreOwned(member, i.guild);
      const parts = [];
      if (res.restored.length) parts.push(`restored ${res.restored.length} role(s)`);
      if (res.pruned.length) parts.push(`dropped ${res.pruned.length} role(s) that no longer exist`);
      return reply(
        i,
        parts.length ? `For <@${user.id}>: ${parts.join(', ')}.` : `Nothing to restore for <@${user.id}>.`,
      );
    }
    if (sub === 'refund') {
      const role = i.options.getRole('role', true);
      const user = i.options.getUser('user', true);
      const member = await i.guild.members.fetch(user.id).catch(() => null);
      if (!member) return reply(i, 'Member not found.');
      const res = await shop.refund(i.guild, member, role.id);
      if (!res.ok) return reply(i, res.reason);
      const note = res.roleGone ? ' The role itself no longer exists in the server.' : '';
      return reply(i, `Refunded **${res.refunded}** coins to <@${user.id}> and removed the role.${note}`);
    }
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
      if (!Number.isInteger(price) || price < 0) return reply(i, 'Price must be 0 or more coins.');
      return reply(
        i,
        shop.setPrice(role.id, price, role.name)
          ? `<@&${role.id}> now costs **${price}**.`
          : 'That role is not in the shop.',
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
  // A module the server switched off answers for itself, before anything runs.
  try {
    const guildId = interaction.guildId || (interaction.guild && interaction.guild.id) || null;
    if (app.branding && guildId) {
      const state = app.branding.commandState(guildId, interaction.commandName, { guild: interaction.guild });
      if (!state.enabled) {
        const label = state.module ? state.module.label : state.moduleKey;
        await interaction.reply({
          embeds: [
            warningEmbed(
              app.branding.t(guildId, 'module.offBody', { module: state.moduleKey }),
              app.branding.t(guildId, 'module.offTitle', { module: label }),
            ),
          ],
          flags: EPH,
          allowedMentions: { parse: [] },
        });
        return true;
      }
    }
  } catch (err) {
    // A broken module gate must not switch a paid module back on.
    warn('branding', 'the module gate failed - refusing the command', err);
    try {
      await interaction.reply({
        embeds: [warningEmbed('The module check failed, so this command is closed for now.', 'Not available')],
        flags: EPH,
        allowedMentions: { parse: [] },
      });
    } catch (_err) {
      // interaction expired
    }
    return true;
  }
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
    const r = await app.shop.buy(interaction.guild, member, interaction.values[0]);
    const text = r.ok
      ? app.customize.render(interaction.guild?.id, 'shop.bought', {
          role: `<@&${interaction.values[0]}>`,
          price: r.price,
          balance: r.balance,
          user: `<@${interaction.user.id}>`,
        })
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
  const [, action, decision, requesterId, token] = id.split(':');
  if (!['rst', 'rec-restore', 'rc-restore', 'currency-merge', 'customize-reset'].includes(action)) return false;
  if (interaction.user?.id !== requesterId) {
    await reply(interaction, 'Only the member who ran the command can confirm this.');
    return true;
  }
  if (decision === 'no') {
    if (token) backup.consumePending(token);
    await interaction.update({ content: 'Cancelled.', embeds: [], components: [] });
    return true;
  }
  if (decision !== 'yes') return false;

  if (action === 'customize-reset') {
    return customizeResetAll(app, interaction).then(() => true);
  }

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
    if (!isOwner(interaction.member, app)) {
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

  // rc-restore / rec-restore — same engine, the token carries what the preview
  // showed (snapshot, scope, item, exact). Without a token (a button from an
  // older message) it restores the last good snapshot in full.
  if (!canRecover(interaction.member, app)) {
    if (token) backup.consumePending(token);
    await interaction.update({ content: DENIED, embeds: [], components: [] });
    return true;
  }
  let planned = null;
  if (token) {
    planned = backup.consumePending(token);
    if (!planned) {
      await interaction.update({
        content: 'This restore expired. Run the command again to see a fresh preview.',
        embeds: [],
        components: [],
      });
      return true;
    }
    if (String(planned.guildId) !== String(interaction.guild.id)) {
      await interaction.update({ content: 'That restore belongs to another server.', embeds: [], components: [] });
      return true;
    }
  }
  const options = planned
    ? { scope: planned.scope, exact: Boolean(planned.exact), targetId: planned.targetId || null }
    : { scope: 'all', exact: false, targetId: null };
  const snap = planned?.entry
    ? backup.loadEntrySnapshot(app, interaction.guild.id, planned.entry)
    : backup.latestTarget(app, interaction.guild.id)?.snap || backup.getSnapshot(app, interaction.guild.id);
  if (!snap) {
    await interaction.update({
      content: 'That snapshot file is gone. Run `/rc list` to pick another one.',
      embeds: [],
      components: [],
    });
    return true;
  }
  await interaction.deferUpdate();
  const startedAt = Date.now();
  try {
    // Pre-action safety copies: the JSON database file plus the current
    // guild structure, before restore deletes/edits anything.
    const backupFile = app.store.backupNow ? app.store.backupNow('pre-rec') : null;
    backup.savePreRestore(app, interaction.guild);
    const r = await backup.restore(app, interaction.guild, snap, options);
    if (r?.error === 'not_in_snapshot') {
      await interaction.editReply({
        content: `\`${r.targetId}\` is not in that snapshot any more.`,
        components: [],
        embeds: [],
        allowedMentions: { parse: [] },
      });
      return true;
    }
    await recoveryUi.logRestore(app, interaction.guild, {
      actorId: interaction.user.id,
      actorTag: interaction.user.tag || interaction.user.username,
      result: r,
      via: planned?.via || (action === 'rc-restore' ? 'slash /rc' : 'slash /rec'),
      durationMs: Date.now() - startedAt,
      snapshot: snap,
    });
    const extra = backupFile ? `\nPre-restore backup saved: \`${require('path').basename(backupFile)}\`.` : '';
    await interaction.editReply({
      content: `${recoveryUi.summarizeRestore(r)}${extra}`,
      components: [],
      embeds: [],
      allowedMentions: { parse: [] },
    });
  } catch (err) {
    warn('slash', '/rc restore confirmation failed', err);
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

// Autocomplete for /customize (area and key suggestions).
async function handleAutocomplete(app, interaction) {
  if (interaction.commandName !== 'customize') return false;
  try {
    await customizeAutocomplete(app, interaction);
  } catch (err) {
    if (!isIgnorableDiscordError(err)) warn('slash', 'autocomplete failed', err);
  }
  return true;
}

module.exports = {
  validateCommandPayload,
  definitions,
  registerSlash,
  handleSlash,
  handleShopComponent,
  handleAdminConfirm,
  handleAutocomplete,
  handlers,
};
