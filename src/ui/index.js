'use strict';

// Public surface of the Goaz design system. Import from here:
//   const ui = require('../ui');
//   ui.card.info({ title: 'Queue', qualifier: '3 tracks', body: '...' })
//   ui.feedback.interactionError(interaction, 'That channel is gone.')
//
// Modules:
//   tokens     colours, limits, copy, title/body normalisation
//   card       the one embed builder (neutral surface, one title/footer policy)
//   components buttons, select menus, pagination, confirm, expired handling
//   feedback   error / success / warning presentation for messages and interactions

const tokens = require('./tokens');
const card = require('./card');
const components = require('./components');
const feedback = require('./feedback');

module.exports = { tokens, card, components, feedback };
