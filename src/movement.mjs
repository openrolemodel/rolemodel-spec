// The character owns the ledger. A client reports distance, never the cost.
export function emptyMovement() {
  return {
    grants: [],
    nextId: 1,
    currentDistance: 0,
    currentCost: 0,
    currentGrantIds: [],
    lastDistance: 0,
    turnDistance: 0,
  };
}

export function movementView(state, resources, defs) {
  const pool = Object.values(resources).find((p) => defs[p.ref]?.movement);
  if (!pool) return;
  const config = defs[pool.ref].movement;
  const ledger = structuredClone(state.movement ?? emptyMovement());
  reconcile(ledger, pool.current, pool.ref);
  return {
    ...ledger,
    resourceRef: pool.ref,
    remaining: pool.current,
    ...config,
    grants: ledger.grants.map((g) => ({
      timing: config.timing,
      combinable: config.combinable,
      ...defs[g.sourceRef]?.movementGrant,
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
      distanceTravelled: 0,
    });
  for (const g of m.grants) {
    if (diff >= 0) break;
    const take = Math.min(g.remaining, -diff);
    g.remaining -= take;
    diff += take;
  }
}

export function ledgerFor(view) {
  const m = emptyMovement();
  for (const key of Object.keys(m)) m[key] = structuredClone(view[key]);
  m.grants = m.grants.map(({ id, sourceRef, amount, remaining, spent, distanceTravelled }) => ({
    id,
    sourceRef,
    amount,
    remaining,
    spent,
    distanceTravelled,
  }));
  return m;
}

export function endMovement(m, view) {
  if (!m.currentDistance) return;
  const event = {
    distance: m.currentDistance,
    cost: m.currentCost,
    turnDistance: m.turnDistance,
    grantIds: m.currentGrantIds,
  };
  m.lastDistance = m.currentDistance;
  m.currentDistance = m.currentCost = 0;
  m.currentGrantIds = [];
  expireImmediate(m, view);
  return event;
}

export function expireImmediate(m, view) {
  for (const g of m.grants)
    if (view.grants.find((p) => p.id === g.id)?.timing === "immediate") g.remaining = 0;
}

export function spendMovement(view, request) {
  const { segments, complete = true } = request ?? {};
  if (
    !Array.isArray(segments) ||
    segments.length > 256 ||
    typeof complete !== "boolean" ||
    (!segments.length && !(view.currentDistance && complete))
  )
    throw new Error("Supply movement segments or finish an open movement");
  const m = ledgerFor(view);
  const profiles = new Map(view.grants.map((g) => [g.id, g]));
  for (const [index, { distance, terrain, grantId, type = "walk" }] of segments.entries()) {
    if (!Number.isSafeInteger(distance) || distance <= 0 || !Object.hasOwn(view.terrain, terrain))
      throw new Error("Invalid distance or terrain");
    if (view.selection === "playerChoice" && grantId === undefined)
      throw new Error("Select a movement grant");
    const price = (p) => p.terrain?.[terrain] ?? view.terrain[terrain];
    const candidates = m.grants
      .filter((g) => {
        const p = profiles.get(g.id);
        if (grantId !== undefined && grantId !== g.id) return false;
        if ((view.selection === "explicit" || view.sourceRef) && g.sourceRef !== view.sourceRef) return false;
        if ((p.type ?? "walk") !== type || g.remaining < price(p)) return false;
        if (m.currentGrantIds.some((id) => id !== g.id && (!p.combinable || !profiles.get(id).combinable)))
          return false;
        if (p.combinable) return true;
        // An exclusive grant must cover the entire remaining route.
        let budget = g.remaining;
        return segments.slice(index).every((s) => {
          if ((s.type ?? "walk") !== type || (s.grantId !== undefined && s.grantId !== g.id)) return false;
          budget -= s.distance * (p.terrain?.[s.terrain] ?? view.terrain[s.terrain]);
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
    let left = distance;
    for (const g of candidates) {
      const p = profiles.get(g.id);
      if (left !== distance && !p.combinable) continue;
      const n = Math.min(left, Math.floor(g.remaining / price(p)));
      if (!n) continue;
      const cost = n * price(p);
      g.remaining -= cost;
      g.spent += cost;
      g.distanceTravelled += n;
      m.currentCost += cost;
      m.currentDistance += n;
      m.turnDistance += n;
      if (!m.currentGrantIds.includes(g.id)) m.currentGrantIds.push(g.id);
      left -= n;
      if (!left) break;
    }
    if (left) throw new Error("Insufficient compatible movement");
  }
  const event = complete ? endMovement(m, view) : undefined;
  return { ledger: m, event, remaining: balance(m) };
}

export function movementUpdate(actor, defs, base) {
  const view = actor.movement;
  const key = defs[view.resourceRef].resource.currentValueRef;
  if (base.movementRequest) {
    const sourceRef = defs[base.sourceRef].movementSourceRef;
    return spendMovement({ ...view, sourceRef }, base.movementRequest);
  }
  const ledger = ledgerFor(view);
  const event = endMovement(ledger, view);
  if (!base.call) expireImmediate(ledger, view);
  const delta = (base.changes[key] ?? view.remaining) - view.remaining;
  reconcile(ledger, balance(ledger) + delta, base.sourceRef);
  return { ledger, event, remaining: balance(ledger) };
}
