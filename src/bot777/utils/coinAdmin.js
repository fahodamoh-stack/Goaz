function parseTargetAmount(message, args) {
  let target = message.mentions.users.first();
  let amountArg = null;
  if (target) {
    amountArg = args.find((a) => !a.includes(target.id) && !a.startsWith('<@') && /^-?\d+$/.test(a));
  } else {
    const id = args.find((a) => /^\d{15,20}$/.test(a));
    if (id) target = { id };
    amountArg = args.find((a) => a !== id && /^-?\d+$/.test(a));
  }
  if (!amountArg) amountArg = args.find((a) => /^-?\d+$/.test(a) && (!target || a !== target.id));
  const amount = Number(amountArg);
  return { target, amount, amountArg };
}

async function resolveTarget(client, target) {
  if (!target) return null;
  if (target.username) return target;
  try { return await client.users.fetch(target.id); } catch { return target; }
}

module.exports = { parseTargetAmount, resolveTarget };
