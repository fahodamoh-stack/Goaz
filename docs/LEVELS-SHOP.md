# Levels and shop

Two surfaces, one store each. Both render the house card: a lowercase bold title,
one quoted body, no footer (`cardEmbed()` in `src/utils/embedStyle.js`).

## Levels

**One curve** (`src/systems/xpCurve.js`):

    xp for level L = round(scale × L × (L + 1) / speed)

`scale` is `levelSystem.curve.scale` (25), `speed` is `levelSystem.xpSpeed` (1).
Level 1 costs 50 XP, level 10 costs 2,750, level 50 costs 63,750, level 100 costs
252,500 and the top of the ladder (101) costs 257,550. The inverse is
`floor((sqrt(1 + 4·xp·speed/scale) − 1) / 2)`.

Messages and voice only add XP; the level is always derived from XP.

- **Text XP**: `textXpPerMessage` (3) per counted message, one per
  `textCooldownSeconds` (2s), spam filtered by `xpRules` (min chars, no
  emoji/link/mention-only messages, daily cap).
- **Voice XP**: `voiceXpPerMinute` (1) per whole credited minute. Time is only
  credited while at least one other human shares the room, a session shorter
  than `voiceMinSessionSeconds` (60s) pays nothing, and awards are at least
  `voiceXpCooldownSeconds` (60s) apart.
- **Records** (`levels.<guild>.<user>`): `xp`, `level`, `messages` (legacy
  counter), `voiceMs`, `voiceCreditedMs`, `rewardsGiven`, `levelRoleIds`,
  `curve`. A v1 record is migrated on read: its stored level is grandfathered by
  moving the XP baseline up to that level's requirement, so nobody loses a level.
- **Ladder** (`levelSystem.levelRoles`): the member holds the highest role at or
  below their level and every other ladder role is removed. A role missing from
  the guild is skipped (never demotes), a failed grant keeps the lower roles, and
  a config edit still takes the old role back (`levelRoleIds` on the record).
  Roles are re-applied on startup (`reconcileGuild`), on rejoin
  (`reconcileMember`) and by `.xp sync` / `/level sync`.
- **Level-up card**: one card per event even when several levels are crossed in
  one award; every crossed level pays its coin reward once.
- **Commands**: `.level [member]`, `.top` (rank room), `/level me|top`,
  `.xp add|take|set|reset|sync` and `/level grant|add|adjust|reset|sync`
  (level managers only: admin, or `permissions.coinsManagerRole`).

## Shop

**One catalogue** in `shopItems`, normalised by `src/systems/shopCatalog.js`.
Legacy `{ roleId, price }` rows are migrated in place (`meta.shopSchema = 2`).

    { id, kind: 'role'|'consumable', roleId, name, category, price,
      stock (null = unlimited), limit (null = unlimited), description,
      emoji, effect: { type: 'coins', amount }, media }

- **Sections**: `category` groups items; `config.shop.categories` names them.
  Each section renders its own card with prices, stock and limits.
- **Buying** (`shop.buy`) is serialised per member and rolled back as a whole:
  stock is reserved, the wallet is charged, then the grant runs; a failure
  refunds the coins, restores the stock and takes back a role it had added. A
  second click while a purchase is in flight is refused instead of charged.
  The wallet can never go negative, and a short balance gets a message naming
  the missing amount, the price and the balance.
- **Inventory**: `shopInv.<guild>.<user>` (`{ [itemId]: { qty, firstAt, lastAt } }`),
  mirrored to the legacy `inventories.<guild>.<user>` role list. Consumables are
  opened from the inventory card (`.shop use <item>` or the inventory menu).
- **Admin path**: `.shop add|edit|restock|remove|list` and
  `/shop add|edit|restock|remove|list` (shop manager or Administrator), all
  stored in the database, no code edit.

## Tests

`node tests/levels-shop.js` covers the curve, migration, text and voice XP,
the ladder edge cases, the card shape, both command paths and the purchase
guarantees.
