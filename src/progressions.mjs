import { evaluate } from "./expressions.mjs";

import { activationList, declares, protocolsOf, resolveBindingRef } from "./protocols.mjs";

export const filterKeys = [
  "kind",
  "conformsTo",
  "where",
  "category",
  "within",
  "sourceRef",
  "activation",
  "in",
  "exclude",
  "tagsAll",
  "tagsAny",
  "tagsNone",
  "allOf",
  "anyOf",
  "not",
];

export function queryDependencies(filter, out = new Set()) {
  if (!filter || typeof filter !== "object") return out;
  if (filter.in) out.add(filter.in);
  if (filter.exclude) out.add(filter.exclude);
  for (const sub of filter.allOf ?? []) queryDependencies(sub, out);
  for (const sub of filter.anyOf ?? []) queryDependencies(sub, out);
  if (filter.not) queryDependencies(filter.not, out);
  return out;
}

export function excludeRefs(filter, out = new Set()) {
  if (!filter || typeof filter !== "object") return out;
  if (filter.exclude) out.add(filter.exclude);
  for (const sub of filter.allOf ?? []) excludeRefs(sub, out);
  for (const sub of filter.anyOf ?? []) excludeRefs(sub, out);
  if (filter.not) excludeRefs(filter.not, out);
  return out;
}

export function toposortQueries(defs) {
  const ids = Object.keys(defs).filter((id) => defs[id]?.kind === "query");
  const idSet = new Set(ids);
  const state = new Map(); // 1 = visiting, 2 = done
  const order = [];
  const cycles = [];
  function visit(id) {
    const s = state.get(id);
    if (s === 2) return;
    if (s === 1) {
      cycles.push(id);
      return;
    }
    state.set(id, 1);
    for (const dep of queryDependencies(defs[id].query)) {
      if (idSet.has(dep)) visit(dep);
    }
    state.set(id, 2);
    order.push(id);
  }
  for (const id of ids) visit(id);
  return { order, cycles };
}

export function matches(option, filter, defs = {}, ctx = {}) {
  if (!option || !filter) return false;
  if (filter.kind) {
    const kinds = Array.isArray(filter.kind) ? filter.kind : [filter.kind];
    if (!kinds.includes(option.kind)) return false;
  }
  if (filter.category && filter.category !== option.category) return false;
  if (filter.within && !Object.hasOwn(defs[filter.within]?.definitions ?? {}, option.id)) return false;
  if (filter.sourceRef) {
    const sources = Array.isArray(filter.sourceRef) ? filter.sourceRef : [filter.sourceRef];
    if (!sources.includes(option.sourceRef)) return false;
  }
  if (filter.activation) {
    const modes = Array.isArray(filter.activation) ? filter.activation : [filter.activation];
    const capActs = activationList(option.capability?.activation);
    if (!capActs.length) return false;
    const matched = capActs.some(
      (act) => modes.includes(act) || modes.some((m) => protocolsOf(defs[act], defs).has(m)),
    );
    if (!matched) return false;
  }
  if (filter.tagsAll && !filter.tagsAll.every((t) => option.tags?.includes(t))) return false;
  if (filter.tagsAny && !filter.tagsAny.some((t) => option.tags?.includes(t))) return false;
  if (filter.tagsNone && filter.tagsNone.some((t) => option.tags?.includes(t))) return false;
  if (filter.conformsTo) {
    const protos = Array.isArray(filter.conformsTo) ? filter.conformsTo : [filter.conformsTo];
    if (!protos.every((p) => declares(option, p, defs))) return false;
  }
  if (filter.where) {
    const protocolScope = typeof filter.conformsTo === "string" ? filter.conformsTo : undefined;
    for (const [key, ref] of Object.entries(filter.where)) {
      if (resolveBindingRef(option.propertyRefs, option, key, defs, protocolScope) !== ref) return false;
    }
  }
  if (!ctx.ignoreComposition) {
    const inQuery = (id) => {
      if (!ctx.queries || !Object.hasOwn(ctx.queries, id)) return false;
      const res = ctx.queries[id];
      return res instanceof Set ? res.has(option.id) : res.includes(option.id);
    };
    if (filter.in && !ctx.skipIn?.(filter.in) && !(ctx.inQuery ? ctx.inQuery(option, filter.in) : inQuery(filter.in)))
      return false;
    if (filter.exclude) {
      const excluded = ctx.isExcluded ? ctx.isExcluded(option, filter.exclude) : inQuery(filter.exclude);
      if (excluded) return false;
    }
  }
  if (filter.allOf && !filter.allOf.every((sub) => matches(option, sub, defs, ctx))) return false;
  if (filter.anyOf && !filter.anyOf.some((sub) => matches(option, sub, defs, ctx))) return false;
  if (filter.not && matches(option, filter.not, defs, ctx)) return false;
  return true;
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
