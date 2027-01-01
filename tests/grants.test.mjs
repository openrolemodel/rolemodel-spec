import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };
import { validate } from "../src/library.mjs";
import { resolve, applyProposal } from "../src/resolver.mjs";
import { proposeUse } from "../src/events.mjs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { emptyLedger, grantViews, reconcile, consumeGrants } from "../src/grants.mjs";

function setup(selection = "automatic", first = {}, second = {}) {
  const ledger = emptyLedger();
  reconcile(ledger, 2, "a");
  reconcile(ledger, 8, "b");
  return grantViews(
    { ledgers: { pool: ledger } },
    { points: { ref: "pool", current: 8 } },
    {
      pool: { grantPolicy: { selection, timing: "retained", combinable: true, rates: { standard: 1, premium: 2 } } },
      a: { grantOverride: { resourceRef: "pool", ...first } },
      b: { grantOverride: { resourceRef: "pool", ...second } },
    },
  ).pool;
}

const standard = (units) => ({ rate: "standard", units });

test("Automatic allocation combines grants in order, tracking cost separately from units", () => {
  const view = setup();
  const { ledger, event, remaining } = consumeGrants(view, {
    segments: [standard(3), { rate: "premium", units: 2 }],
  });
  assert.deepEqual(event, { units: 5, cost: 7, totalUnits: 5, grantIds: [1, 2] });
  assert.equal(remaining, 1);
  assert.deepEqual(
    ledger.grants.map((g) => [g.units, g.spent]),
    [
      [2, 2],
      [3, 5],
    ],
  );
  assert.equal(view.grants[0].remaining, 2);
  const cheaper = setup("automatic", {}, { rates: { premium: 1 } });
  assert.deepEqual(
    consumeGrants(cheaper, { segments: [{ rate: "premium", units: 1 }] }).event.grantIds,
    [2],
  );
});

test("An immediate exclusive grant must cover the whole request and expires at the stop", () => {
  const view = setup("automatic", { timing: "immediate", combinable: false });
  const { event, remaining } = consumeGrants(view, { segments: [standard(1), standard(2)] });
  assert.deepEqual(event.grantIds, [2]);
  assert.equal(remaining, 3);
  const { ledger } = consumeGrants(view, { segments: [standard(1)], complete: false });
  const open = { ...view, ...ledger, grants: ledger.grants.map((g, i) => ({ ...view.grants[i], ...g })) };
  assert.throws(() => consumeGrants(open, { segments: [standard(2)] }), /Insufficient/);
  assert.equal(consumeGrants(open, { segments: [] }).event.units, 1);
});

test("Player choice requires a grant and explicit actions restrict the source", () => {
  const view = setup("playerChoice");
  assert.throws(() => consumeGrants(view, { segments: [standard(1)] }), /Select/);
  assert.deepEqual(consumeGrants(view, { segments: [{ ...standard(1), grantId: 2 }] }).event.grantIds, [2]);
  const pinned = { ...setup("explicit"), sourceRef: "b" };
  assert.deepEqual(consumeGrants(pinned, { segments: [standard(2)] }).event.grantIds, [2]);
  assert.throws(() => consumeGrants(pinned, { segments: [{ ...standard(1), grantId: 1 }] }), /Insufficient/);
});

test("Invalid reports fail atomically and bonus grants require a matching type", () => {
  const view = setup("automatic", { type: "bonus" });
  for (const segment of [standard(-1), standard(0), standard(1.5), standard(7), { units: 1, rate: "unknown" }])
    assert.throws(() => consumeGrants(view, { segments: [standard(1), segment] }));
  assert.throws(() => consumeGrants(view, { segments: [] }));
  assert.equal(view.totalUnits, 0);
  assert.deepEqual(consumeGrants(view, { segments: [{ ...standard(1), type: "bonus" }] }).event.grantIds, [1]);
});

test("Spell slots and flare uses track independent sequences across save and reload", () => {
  let doc = structuredClone(mage);
  const defs = doc.rules.definitions["dusk.system"].definitions;
  const flare = defs["dusk.flare"];
  const uses = flare.definitions["dusk.flare.uses"];
  uses.resource.initial = "empty";
  doc.character.state.values[uses.resource.currentValueRef] = 1;
  for (const [pool, eventRef] of [[defs["dusk.magic"], "dusk.channelled"], [uses, "dusk.fired"]]) {
    defs[eventRef] = { ...defs["dusk.combat"], id: eventRef };
    pool.grantPolicy = {
      eventRef, selection: "automatic", timing: "retained", combinable: true,
      rates: { standard: 1, enhanced: 2 },
    };
  }
  flare.consumeRef = "dusk.magic";
  delete flare.capability.costs;
  const fire = structuredClone(flare);
  delete fire.definitions;
  fire.id = "dusk.fire";
  fire.consumeRef = uses.id;
  defs[fire.id] = fire;
  defs["dusk.mage"].mechanics.push({ kind: "grant", definitionRef: fire.id });
  validate(doc);
  function spend(id, segments, complete) {
    const actor = resolve(doc);
    const proposal = proposeUse(doc, actor, id, { consumption: { segments, complete } });
    doc = applyProposal(doc, actor, proposal);
    return proposal.completions;
  }
  assert.equal(spend(flare.id, [{ units: 1, rate: "enhanced" }], false), undefined);
  doc = parseRolemodel(stringifyRolemodel(doc, "yaml"), "yaml");
  const fired = spend(fire.id, [standard(1)], true);
  assert.equal(fired["dusk.fired"].cost, 1);
  assert.equal(resolve(doc).ledgers["dusk.magic"].currentUnits, 1);
  const finished = spend(flare.id, [], true);
  assert.equal(finished["dusk.channelled"].cost, 2);
  assert.equal(resolve(doc).ledgers[uses.id].lastUnits, 1);
});

test("Immediate crafting consumes only the new grant at its configured rate", () => {
  const doc = structuredClone(mage);
  const defs = doc.rules.definitions["dusk.system"].definitions;
  const pool = defs["dusk.magic"];
  delete pool.resource.maximumValueRef;
  pool.grantPolicy = {
    eventRef: "dusk.finished", selection: "playerChoice", timing: "retained", combinable: true,
    rates: { decorated: 2 },
  };
  defs["dusk.finished"] = { ...defs["dusk.combat"], id: "dusk.finished" };
  const craft = defs["dusk.flare"];
  craft.capability = { activation: "dusk.cast", gains: { "dusk.slots": { kind: "literal", value: 5 } } };
  craft.grantOverride = { resourceRef: pool.id, timing: "immediate", consumeOnGain: "decorated" };
  validate(doc);
  const actor = resolve(doc);
  assert.equal(actor.capabilities[craft.id].operation.grantConsumption.maximum, 2);
  const proposal = proposeUse(doc, actor, craft.id);
  const after = resolve(applyProposal(doc, actor, proposal)).ledgers[pool.id];
  assert.equal(after.remaining, 2);
  assert.equal(after.lastUnits, 2);
  assert.equal(after.grants.at(-1).spent, 4);
  assert.equal(after.grants.at(-1).remaining, 0);
  for (const segment of [{ rate: "decorated", units: 3 }, { rate: "decorated", units: 1, grantId: 1 },
    { rate: "other", units: 1 }])
    assert.throws(() => proposeUse(doc, actor, craft.id, { consumption: { segments: [segment] } }), /Invalid consumption/);
  craft.grantOverride.consumeOnGain = "other";
  assert.throws(() => validate(doc), /defined rate/);
});
