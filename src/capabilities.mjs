import { quote } from "./activities.mjs";
import { evaluate, boolean, typed } from "./expressions.mjs";
import {
  activationList,
  protocolsOf,
  resolveActivationCandidates,
  resolveBindingRef,
} from "./protocols.mjs";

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
  system,
  selectedActivation,
  runtime,
) {
  const prefix = "rolemodel.context.owner.";
  const property = "rolemodel.context.property.";
  function makeInput(protocolScope, branchProtocols) {
    return function input(id) {
      if (id.startsWith(property)) {
        const key = id.slice(property.length);
        const ref = def
          ? resolveBindingRef(properties, def, key, defs, protocolScope, branchProtocols)
          : properties?.[key];
        return read(ref ?? id);
      }
      const local = !owner && id.startsWith(prefix) && !id.startsWith(prefix + "active.");
      return read(local ? id.slice(prefix.length) : id);
    };
  }

  function evaluateBranch(actId) {
    const branchProtocolSet = new Set(protocols ?? []);
    if (actId && defs[actId]) {
      branchProtocolSet.add(actId);
      for (const parent of protocolsOf(defs[actId], defs)) branchProtocolSet.add(parent);
    }
    const branchProtocols = [...branchProtocolSet];
    const seenProtocols = new Set((inherited ?? []).map((r) => r.protocol).filter(Boolean));
    const branchRules = [...(inherited ?? [])];
    for (const p of branchProtocols) {
      if (!seenProtocols.has(p) && defs[p]?.onUse) {
        seenProtocols.add(p);
        branchRules.push({ ...defs[p].onUse, protocol: p });
      }
    }
    branchRules.push(cap);

    const reasons = [],
      costs = {},
      gains = {},
      local = { changes: {} },
      remote = { changes: {} };
    let unknown = false, payment;
    const call = runtime?.call;
    try {
      payment = runtime?.replay ? runtime.payment : runtime && quote(
        defs, def, actId, makeInput(undefined, branchProtocols), owner?.resources ?? resources, runtime, reasons,
      );
      for (const rule of branchRules) {
        const input = makeInput(rule.protocol, branchProtocols);
        if (rule.availability && !boolean(evaluate(rule.availability, input)))
          reasons.push(rule.reason ?? "Requirements not met");
        for (const [field, totals] of [
          ["costs", costs],
          ["gains", gains],
        ]) {
          for (const [path, expr] of Object.entries(rule[field] ?? {})) {
            const key = path.startsWith(prefix) ? path.slice(prefix.length) : path;
            if (field === "gains" && call?.skipGain === key) continue;
            if (field === "costs" && payment?.prior?.upfront && (rule === cap || rule.protocol)) continue;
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
      if (payment) {
        if (payment.partial) {
          // Check affordability now, but only settle ordinary costs at the agreed stage.
          if (cap.costTiming === "upfront") {
            payment.upfront = { ...payment.prior?.upfront };
            for (const [path, amount] of Object.entries(costs)) {
              const key = path.replace(/^rolemodel\.context\.owner\./, "");
              const pool = (owner?.resources ?? resources)[key];
              if ((owner && !path.startsWith(prefix)) || !pool || pool.items || pool.dice)
                throw new Error("Upfront payments require numeric owner resources");
              payment.upfront[key] = amount;
            }
          } else {
            for (const [path, amount] of Object.entries(costs)) {
              const pool = path.startsWith(prefix) ? owner.resources[path.slice(prefix.length)] : resources[path];
              if (pool.items ? amount.some((item) => !pool.items.includes(item)) : pool.current < amount)
                reasons.push("Insufficient " + path);
              delete costs[path];
            }
          }
          for (const key of Object.keys(gains)) delete gains[key];
        }
        const key = (owner ? prefix : "") + payment.poolRef;
        if (payment.amount) costs[key] = (costs[key] ?? 0) + payment.amount;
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
    const grant = def?.grantOverride;
    if (grant?.consumeOnGain && !payment?.partial && !unknown) {
      const { resourceRef, consumeOnGain: rate } = grant;
      const pool = defs[resourceRef];
      const key = pool.resource.currentValueRef;
      const price = grant.rates?.[rate] ?? pool.grantPolicy.rates[rate];
      const maximum = Math.floor((local.changes[key] - resources[key]?.current) / price);
      if (!Number.isSafeInteger(maximum) || maximum < 1) reasons.push("Insufficient grant for " + resourceRef);
      else local.grantConsumption = { resourceRef, rate, maximum };
    }
    const available = unknown ? null : !reasons.length;
    if (Object.keys(remote.changes).length || remote.diceChanges) local.owner = remote;
    return {
      available,
      reasons,
      costs,
      ...(payment && { payment }),
      operation: available ? {
        ...local, sourceRef: def?.id, events: payment?.partial ? [] : cap.emits ?? [],
        ...(payment && { payment }),
        ...(call && { call }),
        ...(cap.sustainRef && { sustainRef: cap.sustainRef }),
        ...(cap.subActions && !payment?.partial && { subActions: cap.subActions }),
      } : null,
    };
  }

  let candidates;
  try {
    candidates = resolveActivationCandidates(cap, read, defs, system);
  } catch (e) {
    return {
      available: null,
      reasons: [e.message],
      activation: activationList(cap.activation)[0],
      availableActivations: [],
      activations: {},
      costs: {},
      operation: null,
    };
  }

  if (selectedActivation !== undefined) {
    if (!candidates.includes(selectedActivation)) {
      throw new Error("Invalid activation " + selectedActivation);
    }
    const branch = evaluateBranch(selectedActivation);
    return {
      available: branch.available,
      reasons: branch.reasons,
      activation: selectedActivation,
      availableActivations: branch.available === true ? [selectedActivation] : [],
      activations: { [selectedActivation]: branch },
      costs: branch.costs,
      operation: branch.operation,
    };
  }

  const activations = {};
  for (const actId of candidates) activations[actId] = evaluateBranch(actId);
  const availableActivations = candidates.filter((a) => activations[a].available === true);
  const effectiveActivation = availableActivations[0] ?? candidates[0];
  const chosen = activations[effectiveActivation];
  const available =
    availableActivations.length > 0
      ? true
      : candidates.some((a) => activations[a].available === null)
        ? null
        : false;
  const reasons =
    available === true
      ? []
      : candidates.length === 1
        ? chosen.reasons
        : candidates.flatMap((a) => activations[a].reasons.map((r) => (defs[a]?.name ?? a) + ": " + r));

  return {
    available,
    reasons,
    activation: effectiveActivation,
    availableActivations,
    activations,
    costs: chosen.costs,
    ...(chosen.payment && { payment: chosen.payment }),
    operation: available === true ? chosen.operation : null,
  };
}
