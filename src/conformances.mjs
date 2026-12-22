import { allowedKinds, protocolsOf, propertiesOf, valueBindings } from "./protocols.mjs";

// One table per subject. Entries are keyed by the definition being extended,
// so a protocol on one capability never makes its peers match a selector.
export function resolveConformances({ defs, active, previous, sources, requests, eligible, read, issue }) {
  const conformances = {},
    properties = {},
    providers = new Set();
  const ids = [...active].sort();
  const matches = (id, protocol) => !protocol || !!previous[id]?.[protocol];
  const candidates = new Map();
  for (const id of ids) {
    const d = defs[id];
    if (d.kind === "protocol") continue;
    const target = d.extendsRef ?? id;
    if (!active.has(target)) continue;
    for (const protocolRef of d.conformsTo ?? [])
      add(target, {
        protocolRef,
        owner: id,
        propertyRefs: d.extendsRef ? valueBindings(d, defs) : undefined,
      });
  }
  for (const row of requests) {
    if (row.sourceProtocolRef && !sources.some((id) => matches(id, row.sourceProtocolRef))) continue;
    for (const id of row.targetRef ? [row.targetRef] : ids) {
      if (!active.has(id) || (row.targetKind && defs[id].kind !== row.targetKind)) continue;
      if (matches(id, row.matchProtocolRef)) add(id, row);
    }
  }
  function add(id, row) {
    if (!candidates.has(id)) candidates.set(id, []);
    candidates.get(id).push(row);
  }
  for (const [id, rows] of candidates) {
    const base = valueBindings(defs[id], defs) ?? {};
    const declared = propertiesOf(defs[id], defs);
    const bindings = new Map();
    const valid = [];
    for (const row of rows) {
      const protocol = defs[row.protocolRef];
      const allowed = allowedKinds(protocol, defs);
      if (allowed && !allowed.has(defs[id].kind)) {
        issue(
          "conformance.kind",
          id,
          row.owner + " cannot confer " + row.protocolRef + " on " + defs[id].kind + " " + id,
        );
        continue;
      }
      const protocols = protocolsOf(protocol, defs);
      protocols.add(row.protocolRef);
      const fields = propertiesOf(protocol, defs);
      // A runtime grant cannot retroactively change discovery or supply static rank bindings.
      if (
        ([...protocols].some((p) => defs[p].rank) ||
          [...fields.values()].some((spec) => spec.type === "reference")) &&
        !protocolsOf(defs[id], defs).has(row.protocolRef)
      ) {
        issue("conformance.static", id, row.protocolRef + " requires a declaration on " + id);
        continue;
      }
      if (![...protocols].every(eligible)) continue;
      const missing = [];
      const invalid = [];
      for (const key of Object.keys(row.propertyRefs ?? {})) {
        if (declared.get(key)?.type === "reference") invalid.push(key + " is a fixed reference");
      }
      for (const [key, spec] of fields) {
        if (spec.type !== "value") continue;
        const ref = row.propertyRefs?.[key] ?? base[key];
        if (!ref) missing.push(key);
        else if (defs[ref]?.valueType !== spec.valueType) invalid.push(key + " requires " + spec.valueType);
      }
      if (invalid.length) {
        issue("conformance.type", id, row.owner + ": " + invalid.join(", "));
        continue;
      }
      if (missing.length) {
        issue(
          "conformance.missing",
          id,
          row.owner + " must supply " + missing.join(", ") + " for " + row.protocolRef,
        );
        continue;
      }
      // A newly supplied binding must be usable before it can enable defaults.
      try {
        for (const ref of Object.values(row.propertyRefs ?? {})) read(ref);
      } catch (error) {
        issue("conformance.unresolved", id, row.owner + ": " + error.message);
        continue;
      }
      for (const [key, ref] of Object.entries(row.propertyRefs ?? {})) {
        if (!bindings.has(key)) bindings.set(key, new Set(Object.hasOwn(base, key) ? [base[key]] : []));
        bindings.get(key).add(ref);
      }
      valid.push({ row, protocols });
    }
    for (const [key, refs] of bindings)
      if (refs.size > 1)
        issue(
          "conformance.conflict",
          id,
          "Conflicting bindings for " + id + "." + key + ": " + [...refs].sort().join(", "),
        );
    for (const { row, protocols } of valid) {
      if (Object.keys(row.propertyRefs ?? {}).some((key) => bindings.get(key).size > 1)) continue;
      const effective = (conformances[id] ??= {});
      for (const protocol of protocols) {
        providers.add(protocol);
        const owners = (effective[protocol] ??= []);
        if (!owners.includes(row.owner)) owners.push(row.owner);
      }
      if (row.propertyRefs) Object.assign((properties[id] ??= { ...base }), row.propertyRefs);
    }
  }
  for (const table of Object.values(conformances)) for (const owners of Object.values(table)) owners.sort();
  return { conformances, properties, providers };
}
