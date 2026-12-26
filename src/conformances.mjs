import {
  allowedKinds,
  protocolsOf,
  propertySlots,
  resolveActivationCandidates,
  resolveBindingRef,
  resolveSlot,
  valueBindings,
} from "./protocols.mjs";

// One table per subject. Entries are keyed by the definition being extended,
// so a protocol on one capability never makes its peers match a selector.
export function resolveConformances({ defs, active, previous, sources, requests, eligible, read, issue, system }) {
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
    const seen = new Set();
    for (const protocolRef of d.conformsTo ?? []) {
      seen.add(protocolRef);
      add(target, {
        protocolRef,
        owner: id,
        propertyRefs: d.extendsRef ? valueBindings(d, defs) : undefined,
      });
    }
    if (d.kind === "capability" && d.capability) {
      let actCandidates = [];
      try {
        actCandidates = resolveActivationCandidates(d.capability, read, defs, system);
      } catch {
        actCandidates = [];
      }
      if (actCandidates.length === 1) {
        if (!seen.has(actCandidates[0])) {
          add(target, { protocolRef: actCandidates[0], owner: id });
        }
      } else if (actCandidates.length > 1) {
        // Multi-activation uses OR semantics at execution time: never AND candidate
        // activations into effective.conformances[id]. Activate eligible providers
        // so their granted resources/mechanics still run.
        for (const actId of actCandidates) {
          const actDef = defs[actId];
          if (!actDef) continue;
          const chain = protocolsOf(actDef, defs);
          chain.add(actId);
          if ([...chain].every(eligible)) {
            for (const pid of chain) providers.add(pid);
          }
        }
      }
    }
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
    const declared = propertySlots(defs[id], defs);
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
      const protoSlots = propertySlots(protocol, defs);
      // A runtime grant cannot retroactively change discovery or supply static rank bindings.
      if (
        ([...protocols].some((p) => defs[p].rank) ||
          [...protoSlots.slots.values()].some((s) => s.spec.type === "reference")) &&
        !protocolsOf(defs[id], defs).has(row.protocolRef)
      ) {
        issue("conformance.static", id, row.protocolRef + " requires a declaration on " + id);
        continue;
      }
      if (![...protocols].every(eligible)) continue;
      const missing = [];
      const invalid = [];
      const normalized = new Map();
      for (const [key, ref] of Object.entries(row.propertyRefs ?? {})) {
        const pRes = resolveSlot(protocol, key, defs, row.protocolRef);
        const dRes = pRes.status === "ok" ? pRes : resolveSlot(defs[id], key, defs);
        const canon = dRes.status === "ok" ? dRes.slot.key : key;
        if (declared.slots.get(canon)?.spec.type === "reference")
          invalid.push(key + " is a fixed reference");
        normalized.set(canon, ref);
      }
      for (const slot of protoSlots.slots.values()) {
        if (slot.spec.type !== "value") continue;
        const ref =
          normalized.get(slot.key) ??
          resolveBindingRef(base, defs[id], slot.key, defs, row.protocolRef, [row.protocolRef]);
        const label = protoSlots.byName.get(slot.name).length > 1 ? slot.key : slot.name;
        if (!ref) missing.push(label);
        else if (defs[ref]?.valueType !== slot.spec.valueType)
          invalid.push(label + " requires " + slot.spec.valueType);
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
        for (const ref of normalized.values()) read(ref);
      } catch (error) {
        issue("conformance.unresolved", id, row.owner + ": " + error.message);
        continue;
      }
      for (const [canon, ref] of normalized) {
        if (!bindings.has(canon)) {
          const baseRef = declared.slots.has(canon)
            ? resolveBindingRef(base, defs[id], canon, defs)
            : Object.hasOwn(base, canon)
              ? base[canon]
              : undefined;
          bindings.set(canon, new Set(baseRef !== undefined ? [baseRef] : []));
        }
        bindings.get(canon).add(ref);
      }
      valid.push({ row, protocols, normalized });
    }
    for (const [key, refs] of bindings)
      if (refs.size > 1)
        issue(
          "conformance.conflict",
          id,
          "Conflicting bindings for " + id + "." + key + ": " + [...refs].sort().join(", "),
        );
    const accepted = [];
    for (const item of valid) {
      if ([...item.normalized.keys()].some((key) => bindings.get(key).size > 1)) continue;
      accepted.push(item);
      const effective = (conformances[id] ??= {});
      for (const protocol of item.protocols) {
        providers.add(protocol);
        const owners = (effective[protocol] ??= []);
        if (!owners.includes(item.row.owner)) owners.push(item.row.owner);
      }
    }
    const allProtos = Object.keys(conformances[id] ?? {});
    const allSlots = { slots: new Map(), byName: new Map() };
    for (const pid of [...new Set([...protocolsOf(defs[id], defs), ...allProtos])].sort()) {
      for (const [name, spec] of Object.entries(defs[pid]?.properties ?? {})) {
        const key = pid + "." + name;
        const entry = { protocol: pid, name, key, spec };
        allSlots.slots.set(key, entry);
        if (!allSlots.byName.has(name)) allSlots.byName.set(name, []);
        allSlots.byName.get(name).push(entry);
      }
    }
    const hasClashingSlot = [...allSlots.byName.values()].some((list) => list.length > 1);
    if (accepted.some((item) => item.row.propertyRefs) || hasClashingSlot) {
      const boundBySlot = new Map();
      const undeclared = {};
      for (const [key, ref] of Object.entries(base)) {
        const res = resolveSlot(defs[id], key, defs);
        if (res.status === "ok") boundBySlot.set(res.slot.key, ref);
        else undeclared[key] = ref;
      }
      for (const item of accepted) {
        for (const [canon, ref] of item.normalized) {
          if (allSlots.slots.has(canon)) boundBySlot.set(canon, ref);
          else undeclared[canon] = ref;
        }
      }
      const out = { ...undeclared };
      for (const [slotKey, ref] of boundBySlot) {
        const slot = allSlots.slots.get(slotKey);
        if (
          slot &&
          allSlots.byName.get(slot.name)?.length === 1 &&
          (Object.hasOwn(base, slot.name) || !Object.hasOwn(base, slotKey))
        )
          out[slot.name] = ref;
        else out[slotKey] = ref;
      }
      if (accepted.some((item) => item.row.propertyRefs) || Object.keys(base).some((k) => !Object.hasOwn(out, k)))
        properties[id] = out;
    }
  }
  for (const table of Object.values(conformances)) for (const owners of Object.values(table)) owners.sort();
  return { conformances, properties, providers };
}
