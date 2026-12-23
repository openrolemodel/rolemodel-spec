import { resolveBindingRef, valueBindings } from "./protocols.mjs";
// A property points at an ordinary value. Expand selectors before applying
// the usual phase ordering, stacking rules and calculation traces.
export function expandProperties(rows, active, defs, sources, { conformances, properties }) {
  const conforms = (id, protocol) => !!conformances[id]?.[protocol];
  const result = [];
  for (const row of rows) {
    if (row.kind !== "modify" || !row.property) {
      result.push(row);
      continue;
    }
    if (row.attached) continue;
    if (row.sourceProtocolRef && !sources.some((id) => active.has(id) && conforms(id, row.sourceProtocolRef)))
      continue;
    const targets = row.definitionRef
      ? [row.definitionRef]
      : [...active].filter((id) => conforms(id, row.protocolRef));
    const refs = new Set();
    for (const id of targets) {
      if (!active.has(id)) continue;
      const d = defs[id];
      const bindings = properties[id] ?? valueBindings(d, defs);
      const extraProtocols = Object.keys(conformances[id] ?? {});
      const key =
        row.property === "maximum" && d.resource
          ? d.resource.maximumValueRef
          : resolveBindingRef(bindings, d, row.property, defs, row.protocolRef, extraProtocols);
      if (key && !refs.has(key)) {
        let condition = row.condition;
        if (row.whenProperty) {
          const propertyRef = resolveBindingRef(
            bindings,
            d,
            row.whenProperty.key,
            defs,
            row.protocolRef,
            extraProtocols,
          );
          if (!propertyRef) continue;
          const matches = {
            kind: "operator",
            operator: "equal",
            args: [
              { kind: "reference", valueRef: propertyRef },
              { kind: "literal", value: row.whenProperty.equals },
            ],
          };
          condition = condition ? { kind: "operator", operator: "and", args: [condition, matches] } : matches;
        }
        result.push({ ...row, condition, targetValueRef: key });
        refs.add(key);
      }
    }
  }
  return result;
}

export function adjustedCurrent(current, previous, maximum, policy, integer) {
  if (maximum < 0) throw new Error("Negative resource maximum");
  let n = current;
  if (previous !== undefined && previous !== maximum) {
    if (policy === "spent") n = maximum - (previous - current);
    if (policy === "fraction") n = previous === 0 ? 0 : (maximum * current) / previous;
    if (policy === "refill") n = maximum;
  }
  return Math.max(0, Math.min(maximum, integer ? Math.floor(n) : n));
}

// Commit the effective capacity once, only on a live state transition.
// Disabled grants retain their stored values and last known capacity.
export function recordResources(doc, result) {
  const child = doc.character.build.instances[result.subject];
  for (const [key, r] of Object.entries(result.resources)) {
    const local = child && !child.sharedValues?.includes(key);
    const holder = local ? child : doc.character.state;
    const values = local ? (child.state ??= {}) : holder.values;
    values[key] = r.dice ? structuredClone(r.dice) : r.items ? [...r.items] : r.current;
    if (r.maximum !== null) (holder.capacities ??= {})[key] = r.maximum;
  }
}
