// Discovery runs before a choice is active, so only declared conformances count.
export function protocolsOf(definition, defs) {
  const refs = new Set(definition?.conformsTo);
  for (const id of refs) for (const parent of defs[id]?.conformsTo ?? []) refs.add(parent);
  return refs;
}

// Omission leaves the kind open. An empty intersection is an invalid contract.
export function allowedKinds(protocol, defs) {
  let allowed;
  const ancestors = protocolsOf(protocol, defs);
  if (protocol) ancestors.add(protocol.id);
  for (const id of ancestors) {
    const constraint = defs[id]?.appliesTo;
    if (!constraint) continue;
    const kinds = Array.isArray(constraint) ? constraint : [constraint];
    allowed = new Set(allowed ? kinds.filter((kind) => allowed.has(kind)) : kinds);
  }
  return allowed;
}

export function declares(d, protocolRef, defs) {
  // Protocols compose contracts and extensions contribute to their targets.
  return (
    d?.kind !== "protocol" &&
    d?.kind !== "extension" &&
    protocolsOf(d, defs).has(protocolRef) &&
    (allowedKinds(defs[protocolRef], defs)?.has(d.kind) ?? true)
  );
}

export function propertiesOf(d, defs, conflict) {
  const fields = new Map();
  const protocols = protocolsOf(d, defs);
  if (d?.kind === "protocol") protocols.add(d.id);
  for (const id of protocols) {
    for (const [key, spec] of Object.entries(defs[id]?.properties ?? {})) {
      const previous = fields.get(key);
      if (
        previous &&
        (previous.type !== spec.type ||
          previous.conformsTo !== spec.conformsTo ||
          previous.valueType !== spec.valueType)
      )
        conflict?.(key);
      fields.set(key, spec);
    }
  }
  return fields;
}

// Only bound values participate in calculations. Structural links are used for discovery and rank.
export function valueBindings(d, defs) {
  if (!d.propertyRefs || !d.conformsTo?.length) return d.propertyRefs;
  const fields = propertiesOf(d, defs);
  return Object.fromEntries(
    Object.entries(d.propertyRefs).filter(([key]) => fields.get(key)?.type !== "reference"),
  );
}

export function resolveRollConfig(local = {}, defs, protocolIds = [], conflict) {
  const seen = new Set();
  const protocols = [];
  for (const id of protocolIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const p = defs[id];
    if (p?.kind === "protocol" && p.roll) protocols.push(p);
  }
  const maximal = (list) =>
    list.filter((a) => !list.some((b) => b !== a && protocolsOf(b, defs).has(a.id)));
  const fail = (field, winners) => {
    const ids = winners.map((p) => p.id);
    if (conflict) conflict(field, ids);
    else throw new Error("Conflicting roll " + field + " from " + ids.join(", "));
  };
  const result = {};
  for (const field of ["property", "adjustmentProperty", "groups", "steps", "adjustmentInput", "outcomes"]) {
    if (local[field] !== undefined) {
      result[field] = local[field];
      continue;
    }
    const winners = maximal(protocols.filter((p) => p.roll[field] !== undefined));
    if (winners.length === 1) result[field] = winners[0].roll[field];
    else if (winners.length > 1) fail(field, winners);
  }
  const onOutcome = {};
  for (const src of [...protocols.map((p) => p.roll), local]) {
    for (const [outcomeId, hook] of Object.entries(src?.onOutcome ?? {})) {
      const target = (onOutcome[outcomeId] ??= { emits: [] });
      for (const event of hook.emits ?? []) {
        if (!target.emits.includes(event)) target.emits.push(event);
      }
    }
  }
  if (Object.keys(onOutcome).length) result.onOutcome = onOutcome;
  const bindingIds = new Set([
    ...protocols.flatMap((p) => (p.roll.bindings ?? []).map((b) => b.id)),
    ...(local.bindings ?? []).map((b) => b.id),
  ]);
  if (bindingIds.size) {
    const merged = [];
    for (const bid of bindingIds) {
      const own = local.bindings?.find((b) => b.id === bid);
      if (own) {
        merged.push(own);
        continue;
      }
      const winners = maximal(protocols.filter((p) => p.roll.bindings?.some((b) => b.id === bid)));
      if (winners.length === 1) merged.push(winners[0].roll.bindings.find((b) => b.id === bid));
      else if (winners.length > 1) fail("bindings." + bid, winners);
    }
    result.bindings = merged;
  }
  return result;
}
