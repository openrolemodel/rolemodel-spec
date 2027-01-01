// Only the host supplies randomness and decisions. The resolver checks the answers.
export function changeDice(pool, current, delta, decide, owner) {
  const { ref, faces, minimum, maximum } = pool;
  const count = Math.abs(delta);
  if (
    !Number.isSafeInteger(count) ||
    count > 1000 ||
    faces < 2 ||
    faces > 1000000 ||
    minimum < 1 ||
    minimum > faces
  )
    throw new Error("Invalid dice request for " + ref);
  if (!delta) return current;
  if (!decide) throw new Error("Dice input required for " + ref);
  function choose(operation, dice, n) {
    if (n === 0) return [];
    const ids = decide({ ref, operation, dice: structuredClone(dice), count: n, ...(owner ? { owner } : {}) });
    if (!Array.isArray(ids) || ids.length !== n || new Set(ids).size !== n)
      throw new Error("Select " + n + " dice");
    const chosen = new Set(ids);
    const selected = dice.filter((d) => chosen.has(d.id));
    if (selected.length !== n) throw new Error("Unknown die");
    return selected;
  }
  if (delta < 0) {
    if (count > current.length) throw new Error("Insufficient dice");
    const spent = choose("spend", current, count);
    return current.filter((d) => !spent.includes(d));
  }
  const rolled = decide({ ref, operation: "roll", count, faces, minimum, ...(owner ? { owner } : {}) });
  if (!Array.isArray(rolled) || rolled.length !== count) throw new Error("Wrong number of dice");
  const ids = new Set(current.map((d) => d.id));
  const dice = [
    ...current,
    ...rolled.map(({ id, result }) => {
      if (
        typeof id !== "string" ||
        !/^[A-Za-z][A-Za-z0-9]*(?:[._-][A-Za-z0-9]+)+$/.test(id) ||
        ids.has(id) ||
        !Number.isSafeInteger(result) ||
        result < 1 ||
        result > faces
      )
        throw new Error("Invalid die");
      ids.add(id);
      return { kind: "rolledDie", id, faces, result: Math.max(minimum, result) };
    }),
  ];
  return dice.length > maximum ? choose("keep", dice, maximum) : dice;
}
