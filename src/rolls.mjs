export function rollable(value, adjustment = 0) {
  const dice = [value].flat();
  return (
    Number.isSafeInteger(adjustment) &&
    dice.length > 0 &&
    dice.every(
      (d) =>
        d?.kind === "rolledDie" ||
        (d?.kind === "dice" &&
          Number.isSafeInteger(d.count) &&
          d.count >= 0 &&
          Number.isSafeInteger(d.faces) &&
          d.faces >= 2 &&
          d.faces <= 1000000 &&
          Number.isSafeInteger(d.modifier ?? 0) &&
          Math.abs(d.modifier ?? 0) <= 1000000000),
    ) &&
    dice.reduce((n, d) => n + (d.count ?? 0), Math.abs(adjustment)) <= 1000 &&
    dice.length <= 1000
  );
}

export function roll(value, random = Math.random, adjustment = 0) {
  if (!rollable(value, adjustment)) throw new Error("Unsupported roll");
  return [value].flat().map((die) => {
    if (die.kind === "rolledDie") return { held: true, total: die.result, label: "d" + die.faces };
    const { count, faces, modifier = 0, label } = die;
    const extra = count ? Math.abs(adjustment) : 0;
    const all = Array.from({ length: count + extra }, () => 1 + Math.floor(random() * faces));
    const drop = new Set(
      all
        .map((_, i) => i)
        .sort((a, b) => Math.sign(adjustment) * (all[a] - all[b]))
        .slice(0, extra),
    );
    const rolls = all.filter((_, i) => !drop.has(i));
    const discarded = all.filter((_, i) => drop.has(i));
    if (count) adjustment = 0;
    const total = rolls.reduce((n, d) => n + d, modifier);
    return { rolls, ...(extra && { discarded }), modifier, total, label };
  });
}
