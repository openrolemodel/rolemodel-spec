export function activationList(activation) {
  if (!activation) return [];
  return Array.isArray(activation) ? activation : [activation];
}

export function declaredProtocols(definition) {
  const refs = [...(definition?.conformsTo ?? [])];
  if (definition?.kind === "capability" && definition.capability?.activation) {
    for (const act of activationList(definition.capability.activation)) {
      if (!refs.includes(act)) refs.push(act);
    }
  }
  return refs;
}

const defCaches = new WeakMap();
function cacheFor(defs) {
  if (!defs || typeof defs !== "object") return null;
  let entry = defCaches.get(defs);
  if (!entry) {
    entry = { protocols: new WeakMap(), allowed: new WeakMap(), slots: new WeakMap() };
    defCaches.set(defs, entry);
  }
  return entry;
}

function cachedProtocolsOf(definition, defs) {
  const c = cacheFor(defs);
  if (c && definition && typeof definition === "object") {
    let hit = c.protocols.get(definition);
    if (hit) return hit;
    hit = new Set(declaredProtocols(definition));
    for (const id of hit) for (const parent of defs[id]?.conformsTo ?? []) hit.add(parent);
    c.protocols.set(definition, hit);
    return hit;
  }
  const refs = new Set(declaredProtocols(definition));
  for (const id of refs) for (const parent of defs[id]?.conformsTo ?? []) refs.add(parent);
  return refs;
}

// Discovery runs before a choice is active, so only declared conformances count.
export function protocolsOf(definition, defs) {
  return new Set(cachedProtocolsOf(definition, defs));
}

export function isActivationProtocol(def, defs, system) {
  if (def?.kind !== "protocol") return false;
  const allowed = allowedKinds(def, defs);
  if (allowed && !allowed.has("capability")) return false;
  const baseRef = system?.activationProtocolRef;
  if (baseRef && def.id !== baseRef && !protocolsOf(def, defs).has(baseRef)) return false;
  return true;
}

export function resolveActivationCandidates(cap, read, defs, system) {
  if (cap.activationRef) {
    const raw = read(cap.activationRef);
    const list = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : null;
    if (
      !list ||
      !list.length ||
      !list.every((id) => typeof id === "string" && isActivationProtocol(defs[id], defs, system))
    ) {
      throw new Error("Invalid activation protocol");
    }
    return [...new Set(list)];
  }
  const list = activationList(cap.activation);
  if (!list.length || !list.every((id) => isActivationProtocol(defs[id], defs, system))) {
    throw new Error("Invalid activation protocol");
  }
  return [...new Set(list)];
}

// Omission leaves the kind open. An empty intersection is an invalid contract.
export function allowedKinds(protocol, defs) {
  const c = cacheFor(defs);
  if (c && protocol && typeof protocol === "object" && c.allowed.has(protocol)) {
    return c.allowed.get(protocol);
  }
  let allowed;
  const ancestors = new Set(cachedProtocolsOf(protocol, defs));
  if (protocol) ancestors.add(protocol.id);
  for (const id of ancestors) {
    const constraint = defs[id]?.appliesTo;
    if (!constraint) continue;
    const kinds = Array.isArray(constraint) ? constraint : [constraint];
    allowed = new Set(allowed ? kinds.filter((kind) => allowed.has(kind)) : kinds);
  }
  if (c && protocol && typeof protocol === "object") c.allowed.set(protocol, allowed);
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

export function parsePropertyKey(key) {
  const dot = typeof key === "string" ? key.lastIndexOf(".") : -1;
  if (dot === -1) return { name: key };
  return { protocol: key.slice(0, dot), name: key.slice(dot + 1) };
}

function collectSlots(protocolIds, defs) {
  const slots = new Map();
  const byName = new Map();
  for (const pid of [...protocolIds].sort()) {
    for (const [name, spec] of Object.entries(defs[pid]?.properties ?? {})) {
      const key = pid + "." + name;
      const entry = { protocol: pid, name, key, spec };
      slots.set(key, entry);
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(entry);
    }
  }
  return { slots, byName };
}

export function propertySlots(d, defs, onRedeclare) {
  const c = !onRedeclare ? cacheFor(defs) : null;
  if (c && d && typeof d === "object") {
    const hit = c.slots.get(d);
    if (hit) return hit;
  }
  const ancestors = cachedProtocolsOf(d, defs);
  const protocols = new Set(ancestors);
  if (d?.kind === "protocol") protocols.add(d.id);
  const result = collectSlots(protocols, defs);
  if (onRedeclare && d?.kind === "protocol" && d.properties) {
    for (const name of Object.keys(d.properties)) {
      const existing = [...ancestors].sort().filter((pid) => Object.hasOwn(defs[pid]?.properties ?? {}, name));
      if (existing.length) onRedeclare(name, existing);
    }
  }
  if (c && d && typeof d === "object") c.slots.set(d, result);
  return result;
}

export function propertiesOf(d, defs, conflict) {
  const { byName } = propertySlots(d, defs, conflict);
  const fields = new Map();
  for (const [name, entries] of byName) {
    if (entries.length === 1) fields.set(name, entries[0].spec);
  }
  return fields;
}

function effectiveProtocols(d, defs, extraProtocols) {
  const protocols = protocolsOf(d, defs);
  if (d?.kind === "protocol") protocols.add(d.id);
  for (const pid of extraProtocols ?? []) {
    protocols.add(pid);
    for (const parent of defs[pid]?.conformsTo ?? []) protocols.add(parent);
  }
  for (const pid of protocols) for (const parent of defs[pid]?.conformsTo ?? []) protocols.add(parent);
  return protocols;
}

export function resolveSlot(d, key, defs, protocolScope, extraProtocols) {
  const protocols = effectiveProtocols(d, defs, extraProtocols);
  const { slots, byName } = collectSlots(protocols, defs);
  if (typeof key === "string" && key.includes(".")) {
    const { protocol, name } = parsePropertyKey(key);
    const qualified = protocol + "." + name;
    if (slots.has(qualified)) return { status: "ok", slot: slots.get(qualified) };
    if (defs[protocol]?.kind === "protocol" && (d?.id === protocol || protocols.has(protocol))) {
      const entries = propertySlots(defs[protocol], defs).byName.get(name) ?? [];
      if (entries.length === 1) return { status: "ok", slot: entries[0] };
      if (entries.length > 1) return { status: "ambiguous", entries };
    }
    return { status: "unknown" };
  }
  if (protocolScope && defs[protocolScope]) {
    const entries = propertySlots(defs[protocolScope], defs).byName.get(key) ?? [];
    if (entries.length === 1) return { status: "ok", slot: entries[0] };
    if (entries.length > 1) return { status: "ambiguous", entries };
  }
  const entries = byName.get(key) ?? [];
  if (entries.length === 1) return { status: "ok", slot: entries[0] };
  if (entries.length > 1) return { status: "ambiguous", entries };
  return { status: "undeclared" };
}

export function resolveBindingRef(bindings, d, key, defs, protocolScope, extraProtocols) {
  if (!bindings || !key) return undefined;
  const res = resolveSlot(d, key, defs, protocolScope, extraProtocols);
  if (res.status === "ambiguous" || res.status === "unknown") return undefined;
  if (res.status === "undeclared") return bindings[key];
  if (Object.hasOwn(bindings, res.slot.key)) return bindings[res.slot.key];
  for (const k of Object.keys(bindings)) {
    if (!k.includes(".")) continue;
    const other = resolveSlot(d, k, defs, undefined, extraProtocols);
    if (other.status === "ok" && other.slot.key === res.slot.key) return bindings[k];
  }
  const protocols = effectiveProtocols(d, defs, extraProtocols);
  const { byName } = collectSlots(protocols, defs);
  if (byName.get(res.slot.name)?.length === 1 && Object.hasOwn(bindings, res.slot.name)) {
    return bindings[res.slot.name];
  }
  return undefined;
}

// Only bound values participate in calculations. Structural links are used for discovery and rank.
export function valueBindings(d, defs) {
  if (!d?.propertyRefs || !declaredProtocols(d).length) return d?.propertyRefs;
  return Object.fromEntries(
    Object.entries(d.propertyRefs).filter(([key]) => {
      const res = resolveSlot(d, key, defs);
      return !(res.status === "ok" && res.slot.spec.type === "reference");
    }),
  );
}

export function hasRollContract(d, defs, protocolIds = protocolsOf(d, defs)) {
  if (!d?.capability) return false;
  if (d.capability.roll) return true;
  for (const pid of protocolIds) if (defs[pid]?.roll) return true;
  return false;
}

export function resolveRollConfig(local = {}, defs, protocolIds = [], conflict, sources) {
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
      if (sources) sources[field] = undefined;
      continue;
    }
    const winners = maximal(protocols.filter((p) => p.roll[field] !== undefined));
    if (winners.length === 1) {
      result[field] = winners[0].roll[field];
      if (sources) sources[field] = winners[0].id;
    } else if (winners.length > 1) fail(field, winners);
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
    const bindingSources = {};
    for (const bid of bindingIds) {
      const own = local.bindings?.find((b) => b.id === bid);
      if (own) {
        merged.push(own);
        bindingSources[bid] = undefined;
        continue;
      }
      const winners = maximal(protocols.filter((p) => p.roll.bindings?.some((b) => b.id === bid)));
      if (winners.length === 1) {
        merged.push(winners[0].roll.bindings.find((b) => b.id === bid));
        bindingSources[bid] = winners[0].id;
      } else if (winners.length > 1) fail("bindings." + bid, winners);
    }
    result.bindings = merged;
    if (sources) sources.bindings = bindingSources;
  }
  return result;
}
