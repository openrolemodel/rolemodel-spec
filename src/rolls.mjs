import { selectItems } from "./selections.mjs";
import { boolean, evaluate, typed } from "./expressions.mjs";

const itemPrefix = "rolemodel.context.item.";
const dieFields = new Set(["id", "position", "group", "faces", "naturalResult", "result", "kept"]);
function stepReader(adjustment, read) {
  return (key, binding) => {
    if (key === "rolemodel.context.roll.adjustment") return adjustment;
    if (read) return read(key, binding);
    throw new Error("Unknown roll plan input " + key);
  };
}
// A host may supply a batch of physical results or a random source.
export function requestDice(provider, faces, count = 1, purpose = "roll", label, adjustment = 0) {
  if (
    !Number.isSafeInteger(faces) ||
    faces < 2 ||
    faces > 1000000 ||
    !Number.isSafeInteger(count) ||
    count < 0 ||
    count > 1000
  )
    throw new Error("Invalid dice request");
  if (!count) return [];
  const values =
    typeof provider === "function"
      ? Array.from({ length: count }, () => 1 + Math.floor(provider() * faces))
      : provider.request({ faces, count, purpose, label, adjustment });
  if (
    !Array.isArray(values) ||
    values.length !== count ||
    Array.from(values).some((n) => !Number.isSafeInteger(n) || n < 1 || n > faces)
  )
    throw new Error("Expected " + count + " results between 1 and " + faces);
  return values;
}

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
    dice.reduce((n, d) => n + (d.count ?? 0), 0) <= 1000 &&
    dice.length <= 1000
  );
}

export function planDice(value, adjustment = 0, config = {}) {
  if (!rollable(value, adjustment)) throw new Error("Unsupported roll");
  const { groups = [], steps = [], read } = config;
  if (adjustment && !steps.length) throw new Error("Missing roll plan for adjustment");
  const readStep = stepReader(adjustment, read);
  const number = (expr) => typed("integer", evaluate(expr, readStep));
  const active = (step) => !step.condition || boolean(evaluate(step.condition, readStep));
  let budget = 1000;
  return [value].flat().map((die, i) => {
    if (die.kind === "rolledDie") return { held: true, total: die.result, label: "d" + die.faces };
    const { count, faces, modifier = 0, label } = die;
    const group = groups[i];
    const local = steps.filter((step) => step.group === group && active(step));
    const pending = local.map((s) => ({ ...s, n: number(s.count) }));
    if (pending.some((s) => s.n < 0)) throw new Error("Negative roll count");
    const size = pending.reduce((n, s) => (s.operation === "addDice" ? n + s.n : n), count);
    if ((budget -= size) < 0) throw new Error("Roll limit exceeded");
    return {
      size,
      group,
      faces,
      modifier,
      label,
      filters: pending.filter((s) => s.operation === "drop" || s.operation === "keep"),
    };
  });
}
export function roll(value, random = Math.random, adjustment = 0, config = {}) {
  let position = config.offset ?? 0;
  const parts = planDice(value, adjustment, config).map((part) => {
    if (part.held) return part;
    const { faces, size, group, label } = part;
    // Draw directly into physical slots. Independent uniform draws already
    // have random order, whereas supplied faces retain their table order.
    const dice = requestDice(random, faces, size, "roll", label, adjustment).map((result) => ({
      id: "die." + position,
      position: position++,
      group,
      faces,
      naturalResult: result,
      result,
      kept: true,
      selections: [],
    }));
    return { ...part, dice };
  });
  filterAndBind(parts, config.bindings ?? [], stepReader(adjustment, config.read));
  return parts;
}

export function updatePart(part) {
  part.rolls = part.dice.filter((d) => d.kept).map((d) => d.result);
  const discarded = part.dice.filter((d) => !d.kept).map((d) => d.result);
  if (discarded.length) part.discarded = discarded;
  else delete part.discarded;
  part.total = part.rolls.reduce((n, x) => n + x, part.modifier);
}

export function filterAndBind(parts, bindings = [], read) {
  for (const part of parts) {
    if (!part.dice) continue;
    for (const d of part.dice) d.kept = true;
    for (const s of part.filters ?? []) {
      if (s.operation === "keep") {
        const kept = new Set(
          selectItems(part.dice, {
            where: { kept: true },
            orderBy: s.orderBy,
            descending: s.descending,
            count: s.n,
          }),
        );
        for (const d of part.dice) if (d.kept && !kept.has(d)) d.kept = false;
      } else {
        const dropped = selectItems(part.dice, {
          where: { kept: true },
          orderBy: s.orderBy,
          descending: s.descending,
          count: s.n,
        });
        if (dropped.length !== s.n) throw new Error("Insufficient dice to drop");
        for (const d of dropped) d.kept = false;
      }
    }
    updatePart(part);
  }

  const dice = parts.flatMap((p) => p.dice ?? []);
  for (const d of dice) d.selections = [];
  for (const binding of bindings) {
    const label = binding.name ?? binding.id;
    const predicate = binding.when
      ? (die) =>
          boolean(
            evaluate(binding.when, (key) => {
              if (key.startsWith(itemPrefix)) {
                const field = key.slice(itemPrefix.length);
                if (dieFields.has(field) && Object.hasOwn(die, field)) return die[field];
                throw new Error("Unknown die field " + field);
              }
              if (read) return read(key, binding);
              throw new Error("Unknown binding input " + key);
            }),
          )
      : undefined;
    const selected = selectItems(dice, { ...binding, predicate });
    if (binding.count !== undefined && selected.length !== binding.count)
      throw new Error("Missing dice for " + label);
    for (const d of selected) d.selections.push({ id: binding.id, name: label });
  }
}
export function selectedDice(parts, id) {
  return parts.flatMap((p) => p.dice ?? []).filter((d) => d.selections.some((s) => s.id === id));
}
