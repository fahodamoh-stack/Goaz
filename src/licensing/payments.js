'use strict';

// Payment seam. Nothing here charges anybody: this file defines the shape a
// payment provider must implement and keeps the registry of providers the bot
// knows about. It is the only place a checkout is started, and the only place a
// provider's word is turned into a licence key.
//
// To start selling:
//   1. Write a provider object (see PROVIDER_INTERFACE).
//   2. Register it once at boot:
//        require('./src/licensing/payments').registerProvider(myProvider);
//      (or name it in config.json -> licensing.payments.provider and register it
//      from wherever that provider is configured).
//   3. Point the provider's webhook at a handler that calls
//        app.licensing.applyPurchase({ providerId, headers, rawBody, payload });
//      A key is created and activated only after verifyEvent() accepts the
//      event, so a provider can never hand out keys on its own.
//
// Nothing in the bot calls a provider unless one is registered: without one,
// /license purchase answers that no payment provider is connected yet.

const PROVIDER_INTERFACE = Object.freeze({
  id: 'short stable id, e.g. "stripe"',
  label: 'shown to the owner, e.g. "Stripe"',
  createCheckout: 'async ({ plan, planLabel, priceLabel, termDays, guildId, actorId }) => ({ url, reference })',
  verifyEvent: 'async ({ headers, rawBody, payload }) => ({ ok, event })',
});

// What verifyEvent() must resolve to for a paid order:
const EVENT_SHAPE = Object.freeze({
  type: 'purchase.completed',
  guildId: 'the server the customer bought the licence for',
  plan: 'plus or pro',
  termDays: 'optional; the plan term is used when it is missing',
  reference: 'the provider payment id, kept on the key as its note',
});

/** @type {Map<string, any>} */
const providers = new Map();

/**
 * @param {any} provider
 * @returns {any}
 */
function registerProvider(provider) {
  if (!provider || typeof provider !== 'object') throw new TypeError('payment provider must be an object');
  const id = String(provider.id || '')
    .trim()
    .toLowerCase();
  if (!id) throw new TypeError('payment provider needs an id');
  if (typeof provider.createCheckout !== 'function') {
    throw new TypeError(`payment provider "${id}" needs createCheckout()`);
  }
  if (typeof provider.verifyEvent !== 'function') {
    throw new TypeError(`payment provider "${id}" needs verifyEvent()`);
  }
  const registered = { label: id, ...provider, id };
  providers.set(id, registered);
  return registered;
}

/**
 * @param {unknown} id
 * @returns {boolean}
 */
function unregisterProvider(id) {
  return providers.delete(
    String(id || '')
      .trim()
      .toLowerCase(),
  );
}

/**
 * @param {unknown} id
 * @returns {any | null}
 */
function getProvider(id) {
  if (!id) return null;
  return providers.get(String(id).trim().toLowerCase()) || null;
}

/**
 * @returns {{ id: string, label: string }[]}
 */
function listProviders() {
  return [...providers.values()].map((p) => ({ id: p.id, label: p.label }));
}

/** @returns {boolean} */
function hasProviders() {
  return providers.size > 0;
}

module.exports = {
  PROVIDER_INTERFACE,
  EVENT_SHAPE,
  registerProvider,
  unregisterProvider,
  getProvider,
  listProviders,
  hasProviders,
};
