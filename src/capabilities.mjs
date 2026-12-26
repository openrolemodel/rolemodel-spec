import { evaluate, boolean, typed } from "./expressions.mjs";
import { isActivationProtocol, resolveBindingRef } from "./protocols.mjs";

export function availability(
  cap,
  read,
  resources,
  defs,
  owner,
  properties,
  inherited,
  shared,
  def,
  protocols,
) {
  const prefix = "rolemodel.context.owner.";
  const property = "rolemodel.context.property.";
  function makeInput(protocolScope) {
    return function input(id) {
      if (id.startsWith(property)) {
        const key = id.slice(property.length);
        const ref = def
          ? resolveBindingRef(properties, def, key, defs, protocolScope, protocols)
          : properties?.[key];
        return read(ref ?? id);
      }
      return read(!owner && id.startsWith(prefix) ? id.slice(prefix.length) : id);
    };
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
      if (typeof activation !== "string" || !isActivationProtocol(defs[activation], defs))
        throw new Error("Invalid activation protocol");
    }
    for (const rule of [...inherited, cap]) {
      const input = makeInput(rule.protocol);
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
          const target = external ? prefix + key : key;
          if (pool.items) {
            const raw = evaluate(expr, input);
            const list = Array.isArray(raw) ? raw : [raw];
            if (!list.every((x) => typeof x === "string"))
              throw new Error("Expected string item for " + (defs[key]?.name ?? key));
            totals[target] = [...new Set([...(totals[target] ?? []), ...list])];
            continue;
          }
          const amount = typed(pool.dice ? "integer" : defs[key].valueType, evaluate(expr, input));
          if (amount < 0) throw new Error("Negative " + field.slice(0, -1));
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
      if (pool.items) {
        const spend = costs[path] ?? [],
          add = gains[path] ?? [];
        if (spend.some((x) => !pool.items.includes(x))) reasons.push("Insufficient " + path);
        const next = pool.items.filter((x) => !spend.includes(x));
        for (const item of add) if (!next.includes(item)) next.push(item);
        if (pool.maximum !== null && next.length > pool.maximum) reasons.push("Exceeds maximum " + path);
        output.changes[key] = next;
        continue;
      }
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
