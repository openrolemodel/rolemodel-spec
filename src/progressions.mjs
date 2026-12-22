import { evaluate } from "./expressions.mjs";

import { declares } from "./protocols.mjs";

export function matches(option, filter, defs = {}) {
  return (
    !!option &&
    (!filter.kind || filter.kind === option.kind) &&
    (!filter.category || filter.category === option.category) &&
    (filter.tagsAll ?? []).every((t) => option.tags?.includes(t)) &&
    (!filter.conformsTo || declares(option, filter.conformsTo, defs)) &&
    Object.entries(filter.where ?? {}).every(([key, ref]) => option.propertyRefs?.[key] === ref)
  );
}

export function rankSources(d, defs) {
  if (d.rank) return [d];
  if (!d.conformsTo?.length) return [];
  const sources = new Set();
  const pending = new Set(d.conformsTo);
  for (const id of pending) {
    const protocol = defs[id];
    if (protocol?.rank) sources.add(protocol);
    else for (const parent of protocol?.conformsTo ?? []) pending.add(parent);
  }
  return [...sources];
}

export function rankOf(d, defs, levels, level, read) {
  const expression = rankSources(d, defs)[0]?.rank;
  if (!expression) return levels[d.progressionRef ?? d.id] ?? 0;
  const rank = evaluate(expression, (ref) => {
    if (ref === "owner.level") return level;
    if (ref.endsWith(".rank") && !defs[ref]) return levels[d.propertyRefs[ref.slice(0, -5)]] ?? 0;
    return read(ref.replace(/^owner\./, ""));
  });
  if (!Number.isSafeInteger(rank) || rank < 0)
    throw new Error("Expected a non-negative integer rank for " + d.id);
  return rank;
}
