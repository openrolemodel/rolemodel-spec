import { protocolsOf } from "./protocols.mjs";
import { boolean, evaluate, typed } from "./expressions.mjs";

// Branch-local options are never read from a document or formula context.
export const invocation = Symbol("invocation");

export function activationTerms(defs, activation) {
  const def = defs[activation];
  const terms = {};
  if (!def) return terms;
  for (const id of [activation, ...protocolsOf(def, defs)]) {
    const rule = defs[id]?.onUse;
    for (const key of ["activationCost", "continuation"])
      if (rule?.[key] && !terms[key]) terms[key] = rule[key];
  }
  return terms;
}

export function sameActivity(a, b) {
  return a.subject === b.subject && a.capabilityRef === b.capabilityRef && a.activation === b.activation;
}

// Work out the amount due before combining it with ordinary costs. The owner
// pays for an attached item's activation; ordinary item costs stay on the item.
export function quote(defs, def, activation, read, pools, runtime, reasons) {
  const { activationCost, continuation } = activationTerms(defs, activation);
  const cap = def.capability;
  if (!activationCost && cap.activationCost) throw new Error("Missing activation resource");
  const { state, subject, call } = runtime;
  const key = { subject, capabilityRef: def.id, activation };
  const activities = state.activities ?? [];
  const prior = activities.find((a) => sameActivity(a, key));
  const included = call?.activationCost === "included";
  const price =
    prior && continuation?.pricing !== "dynamic"
      ? prior.required
      : activationCost
        ? typed("integer", evaluate(cap.activationCost ?? activationCost.amount, read))
        : 0;
  if (price < 0) throw new Error("Negative activation cost");
  const required = included ? 0 : price;
  if (prior && call) reasons.push("Already in progress");
  for (const other of activities) {
    if (other === prior || other.paused) continue;
    const policy = activationTerms(defs, other.activation).continuation;
    if (policy?.sequential && (required > 0 || policy.allowFreeActivations === false))
      reasons.push("Finish or abandon " + defs[other.capabilityRef].name + " first");
  }
  if (cap.sustainRef && Object.hasOwn(state.effects ?? {}, cap.sustainRef) && (!prior || prior.paused))
    reasons.push("End the current activity first");
  if (!activationCost) {
    if (runtime.amount !== undefined) throw new Error("Unpriced activation");
    return;
  }
  const resourceRef = activationCost.resourceRef;
  const poolRef = defs[resourceRef].resource.currentValueRef;
  const pool = pools[poolRef];
  if (!pool || pool.items || pool.dice) throw new Error("Invalid activation resource " + resourceRef);
  const paid = prior?.paid ?? 0;
  const remaining = Math.max(0, required - paid);
  const maximum = Math.min(remaining, pool.current);
  const split =
    !call &&
    continuation &&
    (prior || required >= (continuation.minimumCost ?? 2)) &&
    (!continuation.condition || boolean(evaluate(continuation.condition, read)));
  const occupied =
    continuation?.effectRef &&
    (!prior || prior.paused) &&
    Object.hasOwn(state.effects ?? {}, continuation.effectRef);
  const choice = Boolean(split && !occupied && continuation.payment === "playerChoice");
  const amount = runtime.amount ?? (split ? maximum : remaining);
  if (
    runtime.amount !== undefined &&
    (!choice || !Number.isSafeInteger(amount) || amount < 1 || amount > maximum)
  )
    throw new Error("Invalid activation payment");
  if (split && remaining > 0 && maximum < 1) reasons.push("Insufficient " + defs[resourceRef].name);
  const partial = amount < remaining;
  if (partial && occupied) reasons.push("End the current activity first");
  return { ...key, resourceRef, poolRef, required, paid, amount, maximum, partial, choice, prior };
}

// Called only for committed progress or completion. Resolved projections and
// previews never mutate the saved activity.
export function activityTransition(defs, state, payment, sustainRef) {
  if (!sustainRef && !payment?.partial && !payment?.prior) return {};
  const activities = [...(state.activities ?? [])];
  const effects = { ...state.effects };
  const changed = {};
  if (payment && (payment.partial || payment.prior)) {
    const { subject, capabilityRef, activation, required, paid, amount, resourceRef, upfront } = payment;
    const index = activities.findIndex((a) => sameActivity(a, payment));
    if (index >= 0) activities.splice(index, 1);
    const { effectRef } = activationTerms(defs, activation).continuation;
    if (payment.partial) {
      activities.push({
        subject,
        capabilityRef,
        activation,
        resourceRef,
        required,
        paid: paid + amount,
        ...(upfront && { upfront }),
      });
      if (effectRef) effects[effectRef] = 0;
    } else if (effectRef && !payment.prior.paused) delete effects[effectRef];
    changed.activities = activities;
    if (effectRef) changed.effects = effects;
  }
  if (sustainRef && !payment?.partial) {
    effects[sustainRef] = 0;
    changed.effects = effects;
  }
  return changed;
}

export function interruptActivities(defs, state, pools, writes, effects, eventRef, selected) {
  const activities = [];
  let changed = false;
  for (const activity of state.activities ?? []) {
    const policy = activationTerms(defs, activity.activation).continuation;
    const ended = policy.effectRef && !Object.hasOwn(effects, policy.effectRef);
    if (
      selected
        ? !sameActivity(selected, activity)
        : activity.paused || (!ended && !policy.interruptedBy?.includes(eventRef))
    ) {
      activities.push(activity);
      continue;
    }
    changed = true;
    if (policy.effectRef && !activity.paused) delete effects[policy.effectRef];
    if (policy.interruption === "pause" && !selected) activities.push({ ...activity, paused: true });
    if (policy.interruption === "refund") {
      const refund = { ...activity.upfront };
      const key = defs[activity.resourceRef].resource.currentValueRef;
      refund[key] = (refund[key] ?? 0) + activity.paid;
      for (const [id, n] of Object.entries(refund)) {
        const pool = pools[id];
        if (!pool) throw new Error("Cannot refund inactive pool " + id);
        writes[id] = Math.min(pool.maximum ?? Infinity, (writes[id] ?? pool.current) + n);
      }
    }
  }
  return changed ? activities : undefined;
}
