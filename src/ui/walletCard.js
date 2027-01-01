'use strict';

// The wallet surface, kept as its own module because the command layer and the
// tests ask for it by name. The card itself is built in economyCards, where
// every economy and shop card shares one shape.
const { walletCard } = require('./economyCards');

module.exports = { walletCard };
