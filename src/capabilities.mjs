import { evaluate, boolean, typed } from "./expressions.mjs";

export function availability(cap, read, resources, types, defs, owner, properties, inherited, shared) {
  const prefix = "rolemodel.context.owner.";
  const property = "rolemodel.context.property.";
  function input(id) {
    if (id.startsWith(property)) return read(properties?.[id.slice(property.length)] ?? id);
    return read(!owner && id.startsWith(prefix) ? id.slice(prefix.length) : id);
  }
  const reasons = [],
    costs = {},
    gains = {},
    local = { changes: {} },
    remote = { changes: {} };
  let unknown = false,
    activation = cap.activation;
  try {
    if (cap.activationRef) {
      activation = read(cap.activationRef);
      if (!types?.some((t) => t.kind === "capability" && t.id === activation))
        throw new Error("Invalid activation type");
    }
    for (const rule of [...inherited, cap]) {
      if (rule.availability && !boolean(evaluate(rule.availability, input)))
        reasons.push(rule.reason ?? "Requirements not met");
      for (const [field, totals] of [
        ["costs", costs],
        ["gains", gains],
      ]) {
        for (const [path, expr] of Object.entries(rule[field] ?? {})) {
          const key = path.startsWith(prefix) ? path.slice(prefix.length) : path;
          const external = owner && (path.startsWith(prefix) || (shared.has(key) && owner.resources[key]));
          const pool = (external ? owner.resources : resources)[key];
          if (!pool) throw new Error("Inactive resource: " + (defs[key]?.name ?? key));
          const amount = typed(pool.dice ? "integer" : defs[key].valueType, evaluate(expr, input));
          if (amount < 0) throw new Error("Negative " + field.slice(0, -1));
          const target = external ? prefix + key : key;
          totals[target] = typed("number", (totals[target] ?? 0) + amount);
        }
      }
    }
    for (const field of cap.resourceAction?.inputs ?? []) {
      if (field.type !== "selection") continue;
      const pool = defs[field.resourceRef];
      if ((resources[pool.resource.currentValueRef]?.dice?.length ?? 0) < (field.minimum ?? 1))
        reasons.push("Insufficient " + pool.name);
    }
    for (const path of new Set([...Object.keys(costs), ...Object.keys(gains)])) {
      const external = path.startsWith(prefix),
        key = external ? path.slice(prefix.length) : path;
      const pool = (external ? owner.resources : resources)[key],
        output = external ? remote : local;
      const cost = costs[path] ?? 0,
        gain = gains[path] ?? 0;
      if (pool.current < cost) reasons.push("Insufficient " + path);
      if (pool.dice) (output.diceChanges ??= {})[key] = [-cost, gain].filter(Boolean);
      else output.changes[key] = Math.min(pool.maximum ?? Infinity, pool.current - cost + gain);
    }
  } catch (e) {
    reasons.push(e.message);
    unknown = true;
  }
  const available = unknown ? null : !reasons.length;
  if (Object.keys(remote.changes).length || remote.diceChanges) local.owner = remote;
  return {
    available,
    reasons,
    activation,
    costs,
    operation: available ? { ...local, events: cap.emits ?? [] } : null,
  };
}
