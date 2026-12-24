import { evaluate } from "./expressions.mjs";

import { declares, resolveBindingRef } from "./protocols.mjs";

export function matches(option, filter, defs = {}) {
  return (
    !!option &&
    (!filter.kind || filter.kind === option.kind) &&
    (!filter.category || filter.category === option.category) &&
    (!filter.within || Object.hasOwn(defs[filter.within]?.definitions ?? {}, option.id)) &&
    (filter.tagsAll ?? []).every((t) => option.tags?.includes(t)) &&
    (!filter.conformsTo || declares(option, filter.conformsTo, defs)) &&
    Object.entries(filter.where ?? {}).every(
      ([key, ref]) => resolveBindingRef(option.propertyRefs, option, key, defs, filter.conformsTo) === ref,
    )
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
  const source = rankSources(d, defs)[0];
  const expression = source?.rank;
  if (!expression) return levels[d.progressionRef ?? d.id] ?? 0;
  const protocolScope = source.kind === "protocol" ? source.id : undefined;
  const rank = evaluate(expression, (ref) => {
    if (ref === "owner.level") return level;
    if (ref.endsWith(".rank") && !defs[ref])
      return levels[resolveBindingRef(d.propertyRefs, d, ref.slice(0, -5), defs, protocolScope)] ?? 0;
    return read(ref.replace(/^owner\./, ""));
  });
  if (!Number.isSafeInteger(rank) || rank < 0)
    throw new Error("Expected a non-negative integer rank for " + d.id);
  return rank;
}
