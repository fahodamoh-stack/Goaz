'use strict';

// Every user-facing string the branding, module and licence surfaces send.
// One file per language, same keys: adding a language is one file plus one line
// in src/i18n/index.js. Systems that still hold their own English text can be
// moved here a message at a time without changing their code.

module.exports = {
  'common.noPermission': "You don't have permission!",
  'common.serverOnly': 'This command only works inside a server.',

  'gate.lockedTitle': '{feature} is locked',
  'gate.freePlan': 'This server is on the Free plan.',
  'gate.expired': 'The {plan} licence for this server ended on {date}.',
  'gate.revoked': 'The licence for this server was revoked.',
  'gate.orphaned': 'The licence key saved for this server no longer exists.',
  'gate.partOf': '{feature} is part of {plan}.',
  'gate.nothingChanged':
    'Nothing was changed: the free plan keeps working as it is, and nothing on this server is lost.',
  'gate.howToUnlock': 'To unlock it: `/license activate key:<your key>`',
  'gate.seePlans': 'See the plans: `/license plans`',

  'module.offTitle': '{module} is turned off',
  'module.offBody': 'An admin can turn it back on with `/brand module {module} on`.',

  'brand.title': 'Branding for this server',
  'brand.showName': 'Name',
  'brand.showFooter': 'Footer',
  'brand.showColour': 'Info colour',
  'brand.showLanguage': 'Language',
  'brand.showPreset': 'Preset',
  'brand.showModules': 'Modules',
  'brand.showLocked': 'Locked by your plan',
  'brand.showNothingLocked': 'nothing',
  'brand.saved': 'Saved. It applies to the next message, with no restart.',
  'brand.reset': 'Reset {section} to the defaults.',
  'brand.resetAll': 'Everything is back to the defaults.',
  'brand.presetApplied': 'Preset **{preset}** applied. Change anything you like from here.',
  'brand.languageSet': 'Language set to **{language}**.',
  'brand.moduleOn': '**{module}** is on.',
  'brand.moduleOff': '**{module}** is off. Its commands now answer that it is turned off.',
  'brand.artworkSaved': 'Saved your {kind} image. It is used from the next {kind} card.',
  'brand.nicknameSet': 'My nickname in this server is now **{nickname}**.',
  'brand.nicknameCleared': 'Nickname cleared.',
  'brand.unknownPreset': 'Unknown preset. Try one of: {list}.',
  'brand.unknownModule': 'Unknown module. Try one of: {list}.',
  'brand.unknownSection': 'Unknown section. Try one of: {list}.',
  'brand.badColour': 'Give a colour as `#rrggbb`.',
  'brand.planLocked': '**{module}** needs the {plan} plan. Your server is on {current}.',
  'brand.presetsTitle': 'Ready-made looks',
  'brand.presetsBody': 'Pick one with `/brand preset <name>`, then adjust name, colours, footer, language and modules.',
};
