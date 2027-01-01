// Links are stored on the source. Only relationships marked as attachments
// activate onAttach contributions, even when several links share a target.
export function attachedTo(instance, target, defs) {
  return Object.entries(instance?.links ?? {}).some(
    ([ref, id]) => id === target && defs[ref].relationship.attachment,
  );
}

// Capacity is shared by all incoming links using the same target value.
// Resolve both ends first so ordinary modifiers can affect cost and capacity.
export function resolveRelationships(doc, root, defs) {
  const instances = doc.character.build.instances;
  const actors = { ...root.instances, [root.subject]: root };
  // Derived from links on each resolution. No separate counter can drift from the links.
  const capacities = Object.values(defs).flatMap((d) => d.relationship?.capacityRef ?? []);
  for (const actor of Object.values(actors)) {
    actor.capacityUsage = Object.fromEntries(
      capacities.filter((id) => Object.hasOwn(actor.values, id)).map((id) => [id, 0]),
    );
  }
  function reservation(source, target, contract) {
    const { capacityRef, unitsRef } = contract;
    if (!capacityRef) return;
    const units = unitsRef ? source.values[unitsRef] : 1;
    const limit = target.values[capacityRef];
    return { units, limit, used: target.capacityUsage[capacityRef], name: defs[capacityRef].name };
  }
  function problem(target, contract, slot) {
    const ref = contract.targetProtocolRef;
    if (ref && !target.protocols.includes(ref)) return "Requires " + defs[ref].name;
    if (!slot) return;
    if (
      !Number.isSafeInteger(slot.used) ||
      !Number.isSafeInteger(slot.units) ||
      slot.units < 0 ||
      !Number.isSafeInteger(slot.limit)
    )
      return "Unresolved capacity for " + slot.name;
    if (slot.used + slot.units > slot.limit) return "Insufficient " + slot.name;
  }
  for (const [id, item] of Object.entries(instances)) {
    for (const [ref, targetId] of Object.entries(item.links ?? {})) {
      const target = actors[targetId],
        contract = defs[ref].relationship;
      const slot = reservation(actors[id], target, contract);
      if (slot) {
        const key = contract.capacityRef;
        target.capacityUsage[key] =
          Number.isSafeInteger(slot.units) &&
          slot.units >= 0 &&
          Number.isSafeInteger(slot.used) &&
          Number.isSafeInteger(slot.used + slot.units)
            ? slot.used + slot.units
            : null;
      }
      const message = problem(target, contract, slot);
      if (message)
        root.diagnostics.push({ code: "relationship.invalid", id, subject: id, message, severity: "error" });
    }
  }
  for (const actor of Object.values(actors)) {
    for (const [id, cap] of Object.entries(actor.capabilities)) {
      const change = defs[id].capability.relationshipChange;
      if (!change || !cap.operation) continue;
      const { operation, relationshipRef: ref } = change;
      const contract = defs[ref].relationship;
      const current = instances[actor.subject]?.links?.[ref];
      let reason;
      if (actor === root) reason = "Requires an owned instance";
      else if (operation === "unlink") {
        if (current !== root.subject) reason = "Not linked to owner";
      } else if (current) reason = "Already linked";
      else reason = problem(root, contract, reservation(actor, root, contract));
      if (reason) {
        cap.reasons.push(reason);
        cap.available = false;
        cap.operation = null;
        cap.availableActivations = [];
        for (const branch of Object.values(cap.activations)) {
          branch.available = false;
          branch.operation = null;
        }
        continue;
      }
      for (const branch of Object.values(cap.activations)) {
        if (!branch.operation || branch.payment?.partial) continue;
        branch.operation.relationshipChange = {
          ...change,
          subject: actor.subject,
          target: root.subject,
          capabilityRef: id,
        };
      }
    }
  }
}
