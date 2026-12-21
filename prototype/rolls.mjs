// A die id is local to its pool. The projection preserves the die object when
// a modifier appends it to a roll, even across an attachment.
export function diceNames(defs, ...actors) {
  const names = new Map();
  for (const actor of actors)
    for (const pool of Object.values(actor.resources))
      for (const die of pool.dice ?? []) names.set(die, defs[pool.ref].name);
  return names;
}

export function show(value, names) {
  if (Array.isArray(value)) return value.map((part) => show(part, names)).join(" + ");
  if (value?.kind === "rolledDie")
    return [value.result + " (d" + value.faces + ")", names?.get(value)].filter(Boolean).join(" ");
  if (value?.kind === "dice") {
    const { count, faces, modifier, label } = value;
    const suffix = modifier ? (modifier < 0 ? " − " : " + ") + Math.abs(modifier) : "";
    return count + "d" + faces + suffix + (label ? " " + label : "");
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export { roll, rollable } from "../src/rolls.mjs";
