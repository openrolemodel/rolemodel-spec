import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve, applyProposal } from "../src/resolver.mjs";
import { proposeEvent, proposeUse, proposeChange } from "../src/events.mjs";
import { validate } from "../src/library.mjs";
import { recordResources } from "../src/resources.mjs";
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };

const literal = (value) => ({ kind: "literal", value });
const reference = (valueRef) => ({ kind: "reference", valueRef });
const modify = (definitionRef, property, amount) => ({
  kind: "modify",
  property,
  definitionRef,
  phase: "add",
  operation: "add",
  priority: 1,
  value: literal(amount),
});
function setup() {
  const doc = structuredClone(mage);
  const defs = doc.rules.definitions["dusk.system"].definitions;
  function define(id, kind, body = {}) {
    return (defs[id] = { id, name: id, kind, automation: { coverage: "complete" }, ...body });
  }
  const owner = defs["dusk.mage"];
  function event(ref) {
    const result = resolve(validate(doc));
    return applyProposal(doc, result, proposeEvent(doc, result, ref));
  }
  return { doc, defs, owner, define, event };
}

test("Resource policy applies once when a later feature raises and lowers an existing maximum", () => {
  for (const [capacityPolicy, after, back] of [
    ["current", 1, 1],
    ["spent", 3, 1],
    ["fraction", 2, 1],
    ["refill", 4, 2],
  ]) {
    const { doc, defs, define, owner } = setup();
    doc.character.state.values["dusk.slots"] = 1;
    defs["dusk.magic"].resource.capacityPolicy = capacityPolicy;
    recordResources(doc, resolve(doc));
    define("extra.capacity", "feature", { mechanics: [modify("dusk.magic", "maximum", 2)] });
    owner.mechanics.push({ kind: "grant", definitionRef: "extra.capacity" });
    const increased = resolve(validate(doc));
    assert.equal(increased.resources["dusk.slots"].current, after);
    assert.equal(increased.traces["dusk.capacity"].at(-1).source, "extra.capacity");
    assert.equal(doc.character.state.values["dusk.slots"], 1);
    recordResources(doc, increased);
    assert.equal(resolve(validate(doc)).resources["dusk.slots"].current, after);
    owner.mechanics.pop();
    assert.equal(resolve(doc).resources["dusk.slots"].current, back);
  }
});

test("A protocol selector modifies attached instances independently and detachment removes the bonus", () => {
  const { doc, owner } = setup();
  owner.mechanics.push({
    kind: "modify",
    protocolRef: "dusk.rechargeable",
    property: "maximum",
    attached: true,
    operation: "add",
    phase: "add",
    priority: 1,
    value: reference("dusk.will"),
  });
  const child = (subject) => resolve(validate(doc), { subject }).resources["dusk.charge"];
  for (const subject of ["mira.rune", "mira.gem"]) {
    doc.character.build.instances[subject].links["dusk.boundTo"] = doc.document.id;
    assert.equal(child(subject).maximum, 5);
  }
  delete doc.character.build.instances["mira.gem"].links;
  assert.equal(child("mira.gem").maximum, 3);
  assert.equal(child("mira.rune").maximum, 5);
  assert.equal(child("mira.gem").current, 1);
});

test("A later feature can change the value used by a capability's cost and activation", () => {
  const { doc, defs, define, owner } = setup();
  define("spell.price", "value", { valueType: "integer", default: 2 });
  define("spell.timing", "value", { valueType: "string", default: "dusk.cast" });
  defs["dusk.flare"].propertyRefs = { price: "spell.price", timing: "spell.timing" };
  defs["dusk.flare"].capability.costs["dusk.slots"] = reference("spell.price");
  defs["dusk.flare"].capability.activationRef = "spell.timing";
  doc.rules.definitions["dusk.system"].mechanicTypes = ["dusk.cast", "dusk.quick", "dusk.invoke"].map(
    (id) => ({ id, name: id, kind: "capability" }),
  );
  owner.mechanics.push(modify("dusk.flare", "price", -1), {
    ...modify("dusk.flare", "timing", 0),
    phase: "replace",
    operation: "set",
    value: literal("dusk.quick"),
  });
  const r = resolve(validate(doc));
  assert.equal(r.capabilities["dusk.flare"].activation, "dusk.quick");
  assert.equal(proposeUse(doc, r, "dusk.flare").changes["dusk.slots"], 1);
});

test("Nested events activate a timed effect that expires after two boundaries", () => {
  const { doc, define, owner, event } = setup();
  define("dusk.haste", "effect", {
    duration: { eventRef: "dusk.tick", occurrences: literal(2) },
    mechanics: [modify("dusk.magic", "maximum", 2)],
  });
  define("dusk.tick", "event");
  define("dusk.begin", "event");
  owner.on = [
    { eventRef: "dusk.combat", emitRef: "dusk.begin" },
    { eventRef: "dusk.begin", startRef: "dusk.haste" },
  ];
  const started = event("dusk.combat");
  assert.equal(resolve(validate(started)).resources["dusk.slots"].maximum, 4);
  assert.equal(doc.character.state.effects, undefined);
  const tick = (d) => {
    const r = resolve(d);
    return applyProposal(d, r, proposeEvent(d, r, "dusk.tick"));
  };
  const partial = tick(started);
  assert.equal(partial.character.state.effects["dusk.haste"], 1);
  const done = tick(partial);
  assert.equal(resolve(validate(done)).resources["dusk.slots"].maximum, 2);
  assert.deepEqual(done.character.state.effects, {});
});

test("Cycles abort the whole event and invalid event targets fail validation", () => {
  const { doc, owner, event } = setup();
  owner.on = [
    { eventRef: "dusk.rest", emitRef: "dusk.combat" },
    { eventRef: "dusk.combat", emitRef: "dusk.rest" },
  ];
  const before = structuredClone(doc);
  assert.throws(() => event("dusk.rest"), /Circular event/);
  assert.deepEqual(doc, before);
  owner.on = [{ eventRef: "dusk.rest", resourceRef: "dusk.will" }];
  assert.throws(() => validate(doc), /requires resource/);
});

test("Watched transitions can recover charges and only fire on a crossing", () => {
  const { doc, define, owner } = setup();
  define("dusk.full", "event", { watch: { resourceRef: "dusk.magic", change: "full" } });
  owner.on = [{ eventRef: "dusk.full", resourceRef: "dusk.flare.uses" }];
  const before = resolve(validate(doc));
  const spent = applyProposal(doc, before, proposeUse(doc, before, "dusk.flare"));
  const proposal = proposeEvent(spent, resolve(spent), "dusk.rest");
  assert.deepEqual(proposal.events, ["dusk.rest", "dusk.full"]);
  assert.equal(proposal.changes["dusk.flare.uses.current"], 1);
  assert.deepEqual(proposeChange(doc, before, { changes: { "dusk.slots": 2 } }).events, []);
});

test("Protocol costs compose once per protocol, across subjects, before any gains", () => {
  const { doc, defs, define } = setup();
  const target = "rolemodel.context.owner.dusk.slots";
  const subject = "mira.rune";
  const spark = defs["dusk.spark"];
  define("spell.price", "value", { valueType: "integer", default: 1 });
  define("spell.paid", "protocol", {
    properties: { price: { type: "value", valueType: "integer" } },
    onUse: { costs: { [target]: reference("rolemodel.context.property.price") } },
  });
  define("spell.alsoPaid", "protocol", { conformsTo: ["spell.paid"] });
  spark.conformsTo = ["spell.paid", "spell.alsoPaid"];
  spark.propertyRefs = { price: "spell.price" };
  spark.capability.costs[target] = literal(1);
  spark.capability.gains = { [target]: literal(1) };
  const actor = resolve(validate(doc), { subject });
  const proposal = proposeUse(doc, actor, "dusk.spark");
  assert.equal(actor.capabilities["dusk.spark"].costs[target], 2);
  assert.equal(resolve(doc).values["dusk.slots"], 2);
  const next = applyProposal(doc, actor, proposal);
  const after = resolve(next);
  assert.equal(after.values["dusk.slots"], 1);
  assert.equal(after.instances[subject].values["dusk.charge"], 1);
  assert.throws(() => proposeUse(next, after.instances[subject], "dusk.spark"), /Unavailable/);
  assert.equal(after.instances["mira.gem"].values["dusk.charge"], 1);
});

test("Counters accumulate beyond a fixed pool and reset on the declared event", () => {
  const { doc, defs, owner, define } = setup();
  define("spell.count", "value", { valueType: "integer" });
  const tally = define("spell.tally", "resource", {
    resource: { currentValueRef: "spell.count", initial: "empty" },
    on: [{ eventRef: "dusk.rest", resourceRef: "spell.tally" }],
  });
  owner.mechanics.push({ kind: "grant", definitionRef: tally.id });
  defs["dusk.flare"].capability.gains = { "spell.count": literal(444) };
  let r = resolve(validate(doc));
  const next = applyProposal(doc, r, proposeUse(doc, r, "dusk.flare"));
  r = resolve(next);
  assert.equal(r.values["spell.count"], 444);
  assert.equal(next.character.state.capacities?.["spell.count"], undefined);
  assert.equal(resolve(applyProposal(next, r, proposeEvent(next, r, "dusk.rest"))).values["spell.count"], 0);
  assert.throws(() => proposeChange(next, r, { changes: { "spell.count": -1 } }));
  tally.resource.initial = "maximum";
  assert.throws(() => validate(doc));
});

const { startOperation } = await import("../src/operations.mjs");
function operationFixture() {
  const f = setup(),
    { define, defs, owner, doc } = f;
  define("spell.cast", "protocol");
  define("spell.power", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  define("spell.success", "event");
  define("spell.focus", "selection", { selection: { where: { kept: true }, count: 1 } });
  const rule = define("spell.grade", "rollRule", {
    bindings: [{ id: "focus", selectionRef: "spell.focus" }],
    outcomes: [
      {
        id: "bright",
        name: "Bright",
        when: {
          kind: "operator",
          operator: "greaterThan",
          args: [reference("rolemodel.context.roll.focus.result"), literal(3)],
        },
        emits: ["spell.success"],
      },
      { id: "dim", name: "Dim" },
    ],
  });
  const action = defs["dusk.flare"];
  action.conformsTo = ["spell.cast"];
  action.propertyRefs = { power: "spell.power" };
  action.capability.roll = { property: "power", label: "Cast", ruleRef: rule.id };
  const row = { protocolRef: "spell.cast", participation: "optional" };
  owner.contributions = [
    {
      ...row,
      id: "retry",
      name: "Retry",
      timing: "afterRoll",
      dieOperations: [{ operation: "reroll", target: "focus" }],
      costs: { "dusk.slots": literal(1) },
    },
    {
      ...row,
      id: "extra",
      name: "Extra",
      timing: "afterOutcome",
      condition: {
        kind: "operator",
        operator: "equal",
        args: [reference("rolemodel.context.roll.outcome"), literal("bright")],
      },
      bonus: literal(2),
      costs: { "dusk.slots": literal(1) },
    },
  ];
  owner.on = [
    {
      eventRef: "spell.success",
      resourceRef: "dusk.flare.uses",
      condition: {
        kind: "operator",
        operator: "equal",
        args: [reference("rolemodel.context.roll.total"), literal(8)],
      },
    },
  ];
  return { ...f, rule, row, start: () => startOperation(doc, resolve(validate(doc)), "dusk.flare") };
}

test("Optional rerolls and outcome contributions draw from the same budget only on opt-in", () => {
  const { start, doc } = operationFixture();
  const first = start().advance({}, () => 0);
  const retry = first.choices[0].key;
  assert.throws(() => first.preview({ unknown: true }), /Ineligible/);
  const declined = first.advance();
  assert.equal(declined.choices.length, 0);
  assert.equal(declined.advance().preview().propose().changes["dusk.slots"], 1);
  const bright = first.advance({ [retry]: true }, () => 0.99);
  assert.equal(bright.parts[0].rolls[0], 6);
  assert.equal(first.parts[0].rolls[0], 1);
  const extra = bright.choices[0].key;
  assert.throws(() => bright.advance({ [extra]: true }), /Insufficient/);
  assert.equal(bright.advance().preview().propose().changes["dusk.slots"], 0);
  const plain = start()
    .advance({}, () => 0.99)
    .advance();
  assert.equal(plain.advance().total, 6);
  const boosted = plain.advance({ [extra]: true });
  assert.equal(boosted.total, 8);
  const proposal = boosted.preview().propose();
  assert.deepEqual(proposal.events, ["spell.success"]);
  assert.equal(proposal.changes["dusk.flare.uses.current"], 1);
  assert.equal(proposal.changes["dusk.slots"], 0);
  assert.equal(doc.character.state.values["dusk.slots"], 2);
});

test("Required choices block rolling, optional choices never default, malformed rules fail validation", () => {
  const { owner, row, rule, start } = operationFixture();
  owner.contributions = ["left", "right"].map((id) => ({
    ...row,
    participation: "required",
    timing: "beforeRoll",
    id,
    name: id,
    group: "spell.side",
    bonus: literal(1),
  }));
  const op = start();
  assert(op.preview().required);
  assert.throws(() => op.advance(), /required/);
  assert.throws(() => op.preview().propose(), /Finish/);
  const [a, b] = op.choices;
  assert.throws(() => op.preview({ [a.key]: true, [b.key]: true }), /only one/);
  assert.equal(
    op
      .advance({ [a.key]: true }, () => 0)
      .advance()
      .advance().total,
    2,
  );
  rule.outcomes.reverse();
  assert.throws(start, /unconditional|roll.default/);
});

test("Changing a selected die preserves its natural face, clamps only when requested, and supports a fresh pool", () => {
  const { owner, start } = operationFixture();
  const retry = owner.contributions[0];
  retry.dieOperations = [
    { operation: "rerollAll" },
    { operation: "add", target: "focus", value: literal(1), clamp: true },
  ];
  const original = start().advance({}, () => 0);
  const key = original.choices[0].key;
  for (const face of [5, 6]) {
    const changed = original.advance({ [key]: true }, { request: () => [face] });
    const die = changed.parts[0].dice[0];
    assert.equal(die.naturalResult, face);
    assert.equal(die.result, 6);
    assert.equal(changed.outcome.id, "bright");
    assert.equal(original.total, 1);
  }
  retry.dieOperations = [{ operation: "add", target: "focus", value: literal(2) }];
  assert.equal(
    start()
      .advance({}, () => 0.99)
      .advance({ [key]: true }).total,
    8,
  );
});
test("A player can keep the old or new face without changing a selected die's identity", () => {
  const { owner, start } = operationFixture();
  owner.contributions[0].dieOperations[0].keep = "playerChoice";
  const first = start().advance({}, () => 0);
  for (const choice of ["old", "new"]) {
    const next = first.advance(
      { [first.choices[0].key]: true },
      { request: () => [6], choose: () => choice },
    );
    assert.equal(next.total, choice === "old" ? 1 : 6);
    assert.equal(next.parts[0].dice[0].id, first.parts[0].dice[0].id);
  }
});
