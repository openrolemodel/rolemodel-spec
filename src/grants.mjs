// Clients supply units and rate keys. Only the resolver computes cost.
export function emptyLedger() {
  return {
    grants: [],
    nextId: 1,
    currentUnits: 0,
    currentCost: 0,
    currentGrantIds: [],
    lastUnits: 0,
    totalUnits: 0,
  };
}

export function grantViews(state, resources, defs) {
  return Object.fromEntries(Object.values(resources)
    .filter(pool => defs[pool.ref]?.grantPolicy)
    .map(pool => [pool.ref, grantView(state, pool, defs)]));
}

export function grantOverride(defs, sourceRef, resourceRef) {
  const override = defs[sourceRef]?.grantOverride;
  return override?.resourceRef === resourceRef ? override : undefined;
}

function grantView(state, pool, defs) {
  const config = defs[pool.ref].grantPolicy;
  const ledger = structuredClone(state.ledgers?.[pool.ref] ?? emptyLedger());
  reconcile(ledger, pool.current, pool.ref);
  return describeLedger(ledger, pool.ref, config, defs);
}

function describeLedger(ledger, resourceRef, config, defs) {
  return {
    ...ledger,
    resourceRef,
    remaining: balance(ledger),
    ...config,
    grants: ledger.grants.map((g) => ({
      timing: config.timing,
      combinable: config.combinable,
      ...grantOverride(defs, g.sourceRef, resourceRef),
      ...g,
    })),
  };
}

const balance = (m) => m.grants.reduce((n, g) => n + g.remaining, 0);

// Import old numeric allowances and account for explicit sheet corrections.
export function reconcile(m, amount, sourceRef) {
  let diff = amount - balance(m);
  if (diff > 0)
    m.grants.push({
      id: m.nextId++,
      sourceRef,
      amount: diff,
      remaining: diff,
      spent: 0,
      units: 0,
    });
  for (const g of m.grants) {
    if (diff >= 0) break;
    const take = Math.min(g.remaining, -diff);
    g.remaining -= take;
    diff += take;
  }
}

export function ledgerFor(view) {
  const m = emptyLedger();
  for (const key of Object.keys(m)) m[key] = structuredClone(view[key]);
  m.grants = m.grants.map(({ id, sourceRef, amount, remaining, spent, units }) => ({
    id,
    sourceRef,
    amount,
    remaining,
    spent,
    units,
  }));
  return m;
}

export function finishSequence(m, view) {
  if (!m.currentUnits) return;
  const event = {
    units: m.currentUnits,
    cost: m.currentCost,
    totalUnits: m.totalUnits,
    grantIds: m.currentGrantIds,
  };
  m.lastUnits = m.currentUnits;
  m.currentUnits = m.currentCost = 0;
  m.currentGrantIds = [];
  expireImmediate(m, view);
  return event;
}

export function expireImmediate(m, view) {
  for (const g of m.grants)
    if (view.grants.find((p) => p.id === g.id)?.timing === "immediate") g.remaining = 0;
}

export function consumeGrants(view, request) {
  const { segments, complete = true } = request ?? {};
  if (
    !Array.isArray(segments) ||
    segments.length > 256 ||
    typeof complete !== "boolean" ||
    (!segments.length && !(view.currentUnits && complete))
  )
    throw new Error("Supply grant consumption segments or finish an open sequence");
  const m = ledgerFor(view);
  const profiles = new Map(view.grants.map((g) => [g.id, g]));
  for (const [index, { units, rate, grantId, type = "default" }] of segments.entries()) {
    if (!Number.isSafeInteger(units) || units <= 0 || !Object.hasOwn(view.rates, rate))
      throw new Error("Invalid units or rate");
    if (view.selection === "playerChoice" && grantId === undefined)
      throw new Error("Select a grant");
    const price = (p) => p.rates?.[rate] ?? view.rates[rate];
    const candidates = m.grants
      .filter((g) => {
        const p = profiles.get(g.id);
        if (grantId !== undefined && grantId !== g.id) return false;
        if ((view.selection === "explicit" || view.sourceRef) && g.sourceRef !== view.sourceRef) return false;
        if ((p.type ?? "default") !== type || g.remaining < price(p)) return false;
        if (m.currentGrantIds.some((id) => id !== g.id && (!p.combinable || !profiles.get(id).combinable)))
          return false;
        if (p.combinable) return true;
        // An exclusive grant must cover the entire remaining request.
        let budget = g.remaining;
        return segments.slice(index).every((s) => {
          if ((s.type ?? "default") !== type || (s.grantId !== undefined && s.grantId !== g.id)) return false;
          budget -= s.units * (p.rates?.[s.rate] ?? view.rates[s.rate]);
          return budget >= 0;
        });
      })
      .sort((a, b) => {
        const x = profiles.get(a.id),
          y = profiles.get(b.id);
        return (
          Number(y.timing === "immediate") - Number(x.timing === "immediate") ||
          (x.priority ?? 0) - (y.priority ?? 0) ||
          Number(!!y.expiresOn?.length) - Number(!!x.expiresOn?.length) ||
          price(x) - price(y) ||
          a.id - b.id
        );
      });
    let left = units;
    for (const g of candidates) {
      const p = profiles.get(g.id);
      if (left !== units && !p.combinable) continue;
      const n = Math.min(left, Math.floor(g.remaining / price(p)));
      if (!n) continue;
      const cost = n * price(p);
      g.remaining -= cost;
      g.spent += cost;
      g.units += n;
      m.currentCost += cost;
      m.currentUnits += n;
      m.totalUnits += n;
      if (!m.currentGrantIds.includes(g.id)) m.currentGrantIds.push(g.id);
      left -= n;
      if (!left) break;
    }
    if (left) throw new Error("Insufficient compatible grants");
  }
  const event = complete ? finishSequence(m, view) : undefined;
  return { ledger: m, event, remaining: balance(m) };
}

export function updateGrants(view, defs, base, resetting) {
  const key = defs[view.resourceRef].resource.currentValueRef;
  if (base.consumeRef === view.resourceRef) {
    const sourceRef = defs[base.sourceRef].grantSourceRef;
    return consumeGrants({ ...view, sourceRef }, base.consumption);
  }
  const ledger = ledgerFor(view);
  const immediate = base.grantConsumption?.resourceRef === view.resourceRef;
  const event = resetting || view.finishOnAction || immediate ? finishSequence(ledger, view) : undefined;
  if (base.sourceRef && !base.call) expireImmediate(ledger, view);
  const delta = (base.changes[key] ?? view.remaining) - view.remaining;
  reconcile(ledger, balance(ledger) + delta, base.sourceRef);
  if (immediate) {
    // Pin this sequence to the newly issued grant, even if the same source has older grants.
    const { units, maximum, rate } = base.grantConsumption;
    const issued = describeLedger(ledger, view.resourceRef, defs[view.resourceRef].grantPolicy, defs);
    const grant = issued.grants.at(-1);
    if (grant?.id !== view.nextId) throw new Error("Expected a new grant");
    const spent = consumeGrants({ ...issued, sourceRef: base.sourceRef }, {
      segments: [{ units: units ?? maximum, rate, grantId: grant.id, type: grant.type }],
    });
    return { ...spent, previous: event };
  }
  return { ledger, event, remaining: balance(ledger) };
}
