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
