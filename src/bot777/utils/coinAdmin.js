function parseTargetAmount(message, args) {
  let target = message.mentions.users.first();
  let amountArg;
  if (target) {
    amountArg = args.find((a) => !a.includes(target.id) && !a.startsWith('<@'));
  } else {
    // maybe id then amount
    const id = args.find((a) => /^\d{15,20}$/.test(a));
    if (id) target = { id };
    amountArg = args.find((a) => a !== id && /^\d{1,14}$/.test(a));
  }
  // A 15-20 digit argument is a user ID, never an amount.
  if (!amountArg) amountArg = args.find((a) => /^\d{1,14}$/.test(a));
  const amount = Number(amountArg);
  return { target, amount };
}

async function resolveTarget(client, target) {
  if (!target) return null;
  if (target.username) return target;
  try {
    return await client.users.fetch(target.id);
  } catch {
    return target;
  }
}

module.exports = { parseTargetAmount, resolveTarget };
