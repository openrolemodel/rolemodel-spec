import { activityTransition, interruptActivities, invocation, sameActivity } from "./activities.mjs";
import { movementUpdate, ledgerFor, reconcile, emptyMovement } from "./movement.mjs";
import { composeActions } from "./sub-actions.mjs";
import { changeDice } from "./dice.mjs";
import { boolean, evaluate, typed } from "./expressions.mjs";
import { flattenDefinitions } from "./semantic.mjs";
import { activeInput, resolve, applyProposal } from "./resolver.mjs";

export function proposeEvent(doc, result, eventRef, decide) {
  if (!result.events.includes(eventRef)) throw new Error("Inactive event " + eventRef);
  const { definitions } = flattenDefinitions(doc.rules.definitions);
  if (definitions[eventRef].watch || Object.values(definitions).some(d => d.movement?.eventRef === eventRef))
    throw new Error("Automatic events require a resource change");
  const proposal = plan(doc, result, { changes: {}, events: [eventRef] }, decide);
  return withOffers(doc, result, proposal, [], decide);
}

export function proposeUse(doc, result, id, decide, options) {
  if (decide && typeof decide === "object") {
    options = decide;
    decide = options.decide;
  }
  if (options?.amount !== undefined) {
    result = resolve(doc, { subject: result.subject, context: result.context,
      [invocation]: { subject: result.subject, id, amount: options.amount } });
  }
  const cap = result.capabilities[id];
  if (!cap) throw new Error("Unavailable capability " + id);
  let base = cap.operation;
  if (options?.activation !== undefined) {
    if (!cap.activations || !Object.hasOwn(cap.activations, options.activation)) {
      throw new Error("Invalid activation " + options.activation + " for " + id);
    }
    base = cap.activations[options.activation].operation;
  }
  if (!base) throw new Error("Unavailable capability " + id);
  if (cap.resourceAction && !base.payment?.partial) throw new Error("Resource operation requires inputs");
  if (cap.spendMovementRef) {
    if (!options?.movement) throw new Error("Supply a movement report");
    base = { ...base, movementRequest: options.movement };
  } else if (options?.movement) throw new Error("Not a movement operation");
  return proposeOperation(doc, result, base, decide);
}

export function proposeOperation(doc, result, base, decide) {
  const proposal = planUse(doc, result, base, decide);
  return withOffers(doc, result, proposal, base.subActions ?? [], decide);
}

function withOffers(doc, result, proposal, subActions, decide) {
  const offers = (proposal.ownerProposal ?? proposal).offers ?? [];
  const steps = [...offers.map((actionRef) => ({actionRef, optional:true})), ...subActions];
  return steps.length ? composeActions(doc, result, proposal, steps, decide) : proposal;
}

export function proposeAbandon(doc, result, activity) {
  if (result.subject !== doc.document.id || !doc.character.state.activities?.some((a) => sameActivity(a, activity)))
    throw new Error("Unknown activity");
  const { definitions } = flattenDefinitions(doc.rules.definitions);
  const effects = { ...result.effects };
  const changes = {};
  const activities = interruptActivities(definitions, doc.character.state, result.resources,
    changes, effects, undefined, activity);
  return plan(doc, result, { changes, transition: { effects, activities } });
}

function planUse(doc, result, base, decide) {
  const { definitions } = flattenDefinitions(doc.rules.definitions);
  const transition = activityTransition(definitions, doc.character.state, base.payment, base.sustainRef);
  const moving = Object.keys(transition).length > 0;
  if (result.subject === doc.document.id || (!base.owner && !moving && !doc.character.state.movement?.grants.length))
    return plan(doc, result, moving ? { ...base, transition } : base, decide);
  const root = resolve(doc, { context: result.context });
  const ownerProposal = plan(doc, root, { changes: {}, ...base.owner, sourceRef: base.sourceRef,
    call: base.call, ...(moving && {transition}) }, decide);
  const work = applyProposal(doc, root, ownerProposal);
  const child = resolve(work, { subject: result.subject, context: result.context });
  return { ...plan(work, child, base, decide), ownerProposal };
}

export function proposeChange(doc, result, { changes }) {
  const { definitions } = flattenDefinitions(doc.rules.definitions);
  for (const [key, n] of Object.entries(changes)) {
    const pool = result.resources[key];
    if (!pool || pool.dice) throw new Error("Invalid resource change for " + key);
    if (pool.items) {
      if (
        !Array.isArray(n) ||
        !n.every((x) => typeof x === "string") ||
        new Set(n).size !== n.length ||
        n.length > (pool.maximum ?? Infinity)
      )
        throw new Error("Invalid resource change for " + key);
      typed("set", n);
      continue;
    }
    if (n < 0 || n > (pool.maximum ?? Infinity)) throw new Error("Invalid resource change for " + key);
    typed(definitions[key].valueType, n);
  }
  return plan(doc, result, { changes });
}

// Project the complete chain privately. A failed response discards the whole proposal.
function plan(doc, initial, base, decide) {
  const { definitions: defs } = flattenDefinitions(doc.rules.definitions);
  const { subject, context } = initial;
  const queue = [],
    events = [],
    log = [],
    changes = {},
    capacities = {};
  let work = doc,
    activityChange,
    result = initial;
  function enqueue(ref, path) {
    if (path.includes(ref)) throw new Error("Circular event chain: " + [...path, ref].join(" → "));
    if (events.length + queue.length >= 128) throw new Error("Event chain limit exceeded");
    queue.push({ ref, path: [...path, ref] });
  }
  function transition(writes, effects, path, relationshipChange, activities) {
    const previous = result;
    if (activities) activityChange = activities;
    work = applyProposal(work, previous, { changes: writes, effects, relationshipChange, activities, movement });
    result = resolve(work, { subject, context });
    Object.assign(changes, writes);
    for (const [key, r] of Object.entries(result.resources)) {
      const old = previous.resources[key];
      if (!old || r.maximum !== old.maximum) {
        if (r.maximum !== null) capacities[key] = r.maximum;
        changes[key] = r.dice ?? r.items ?? r.current;
      }
    }
    for (const id of previous.events) {
      const watch = defs[id].watch;
      if (!watch) continue;
      const key = defs[watch.resourceRef].resource.currentValueRef;
      const old = previous.resources[key],
        now = result.resources[key];
      if (!old || !now || now.current === old.current) continue;
      if (
        {
          increase: now.current > old.current,
          decrease: now.current < old.current,
          full: now.current === now.maximum && old.current < old.maximum,
          empty: now.current === 0,
        }[watch.change]
      )
        enqueue(id, path);
    }
  }
  const offers = [];
  const direct = { ...base.changes };
  const view = initial.movement;
  const poolKey = view && defs[view.resourceRef].resource.currentValueRef;
  let movement, moved;
  const resetting = view?.currentDistance && initial.responses.some(r =>
    r.resourceRef === view.resourceRef && r.amount === undefined && !r.condition && base.events?.includes(r.eventRef));
  if (view && !base.sourceRef && direct[poolKey] !== undefined) {
    movement = ledgerFor(view);
    reconcile(movement, direct[poolKey], view.resourceRef);
  }
  if (resetting || (view && base.sourceRef && (base.movementRequest || view.grants.length || direct[poolKey] !== undefined))) {
    const update = movementUpdate(initial, defs, base);
    movement = update.ledger;
    if (update.remaining !== view.remaining || direct[poolKey] !== undefined) direct[poolKey] = update.remaining;
    if (update.event) {
      moved = update.event;
      enqueue(view.eventRef, []);
    }
  }
  for (const id of base.events ?? []) enqueue(id, []);
  for (const [key, deltas] of Object.entries(base.diceChanges ?? {})) {
    const pool = result.resources[key];
    direct[key] = deltas.reduce((dice, delta) => changeDice(pool, dice, delta, decide), pool.dice);
  }
  if (Object.keys(direct).length || base.relationshipChange || base.transition || moved)
    transition(direct, base.transition?.effects, [], base.relationshipChange, base.transition?.activities);
  while (queue.length) {
    const { ref, path } = queue.shift();
    events.push(ref);
    let owner;
    const read = (id) => {
      if (id.startsWith("rolemodel.context.owner.active.") && subject !== work.document.id)
        owner ??= resolve(work, { context });
      const activity = activeInput(id, result.active, owner?.active);
      if (activity !== undefined) return activity;
      if (moved && ref === view.eventRef && id.startsWith("rolemodel.context.event."))
        return moved[id.slice("rolemodel.context.event.".length)];
      if (base.inputs && Object.hasOwn(base.inputs, id)) return base.inputs[id];
      if (base.rollContext && Object.hasOwn(base.rollContext, id)) return base.rollContext[id];
      if (id.startsWith("rolemodel.context.roll.extra.")) return 0;
      if (Object.hasOwn(result.context, id)) return result.context[id];
      if (!Object.hasOwn(result.values, id)) throw new Error("Unresolved event input " + id);
      return result.values[id];
    };
    const effects = { ...result.effects };
    const writes = {};
    for (const [id, left] of Object.entries(effects)) {
      if (defs[id].duration?.eventRef !== ref) continue;
      if (left === 1) delete effects[id];
      else effects[id]--;
      log.push({ eventRef: ref, owner: id, effectRef: id, remaining: effects[id] });
    }
    if (view) {
      const expired = (movement ?? view).grants.filter((g) =>
        g.remaining && defs[g.sourceRef]?.movementGrant?.expiresOn?.includes(ref));
      if (expired.length) {
        movement ??= ledgerFor(view);
        for (const g of movement.grants) if (expired.some((e) => e.id === g.id)) g.remaining = 0;
        writes[poolKey] = movement.grants.reduce((n,g) => n + g.remaining, 0);
      }
    }
    for (const response of result.responses) {
      const { owner, eventRef, resourceRef, condition, amount, emitRef, startRef, endRef } = response;
      if (eventRef !== ref || (condition && !boolean(evaluate(condition, read)))) continue;
      if (response.offerRef) offers.push(response.offerRef);
      else if (emitRef) enqueue(emitRef, path);
      else if (resourceRef) {
        const key = defs[resourceRef].resource.currentValueRef;
        const pool = result.resources[key];
        if (!pool) throw new Error("Inactive or unresolved event target " + resourceRef);
        if (pool.dice) {
          const before = writes[key] ?? pool.dice;
          const after = amount ? changeDice(pool, before, evaluate(amount, read), decide, owner) : [];
          writes[key] = after;
          log.push({ eventRef, owner, resourceRef, before: before.length, after: after.length });
          continue;
        }
        if (pool.items) {
          const before = writes[key] ?? pool.items;
          let after;
          if (amount === undefined) after = [];
          else {
            const raw = evaluate(amount, read);
            const add = Array.isArray(raw) ? raw : [raw];
            if (!add.every((x) => typeof x === "string"))
              throw new Error("Expected string item for " + resourceRef);
            after = [...before];
            for (const item of add) if (!after.includes(item)) after.push(item);
            if (pool.maximum !== null && after.length > pool.maximum)
              throw new Error("Resource maximum exceeded for " + resourceRef);
          }
          writes[key] = typed("set", after);
          log.push({ eventRef, owner, resourceRef, before: before.length, after: after.length });
          continue;
        }
        const before = writes[key] ?? pool.current;
        const after = amount
          ? Math.min(pool.maximum ?? Infinity, Math.max(0, before + typed("number", evaluate(amount, read))))
          : (pool.maximum ?? 0);
        writes[key] = typed(defs[key].valueType, after);
        if (key === poolKey) {
          movement ??= ledgerFor(view);
          if (amount === undefined) movement = emptyMovement();
          reconcile(movement, after, owner);
        }
        log.push({ eventRef, owner, resourceRef, before, after });
      } else {
        if (startRef) {
          const duration = defs[startRef].duration;
          const n = duration ? typed("integer", evaluate(duration.occurrences, read)) : 0;
          if (duration && n < 1) throw new Error("Effect duration must be positive");
          effects[startRef] = n;
        } else delete effects[endRef];
        log.push({ eventRef, owner, effectRef: startRef ?? endRef, remaining: effects[startRef ?? endRef] });
      }
    }
    const activities = subject === doc.document.id
      ? interruptActivities(defs, work.character.state, result.resources, writes, effects, ref)
      : undefined;
    transition(writes, effects, path, undefined, activities);
  }
  // Expiry also applies to events emitted as part of the same operation.
  let storedRolls = base.storedRolls;
  if (subject === doc.document.id && events.length) {
    const saved = storedRolls ?? doc.character.state.storedRolls;
    for (const key of Object.keys(saved ?? {})) {
      const [source, name] = key.split("/");
      const rule = defs[source]?.contributions?.find((c) => c.id === name)?.repeatRoll;
      if (!rule || rule.resetOn.some((ref) => events.includes(ref))) {
        storedRolls ??= { ...saved };
        delete storedRolls[key];
      }
    }
  }
  return {
    changes,
    events,
    ...(movement && {movement}),
    ...(moved && {moved}),
    ...(offers.length && {offers}),
    ...(storedRolls && { storedRolls }),
    log,
    ...(base.roll && { roll: base.roll }),
    ...(base.relationshipChange && { relationshipChange: base.relationshipChange }),
    ...((events.length || base.transition?.effects) && { effects: result.effects }),
    ...(activityChange && { activities: activityChange }),
    capacities,
  };
}
