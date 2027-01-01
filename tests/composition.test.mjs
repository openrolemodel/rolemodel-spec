import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve, applyProposal } from "../src/resolver.mjs";
import { proposeEvent, proposeUse, proposeChange } from "../src/events.mjs";
import { validate } from "../src/library.mjs";
import { recordResources } from "../src/resources.mjs";
import { compileModule } from "../src/authoring.mjs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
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
  define("dusk.quick", "protocol", {
    appliesTo: "capability",
    presentation: { section: true, order: 15 },
    onUse: { costs: { "dusk.slots": literal(1) } },
  });
  defs["dusk.cast"].onUse = { costs: { "dusk.slots": literal(2) } };
  defs["dusk.flare"].propertyRefs = { price: "spell.price", timing: "spell.timing" };
  defs["dusk.flare"].capability.costs["dusk.slots"] = reference("spell.price");
  defs["dusk.flare"].capability.activationRef = "spell.timing";
  // Before modifying timing, dusk.cast's onUse (cost 2) + flare's cost (2) = 4 > 2 slots -> unavailable.
  const before = resolve(validate(doc));
  assert.equal(before.capabilities["dusk.flare"].activation, "dusk.cast");
  assert.equal(before.capabilities["dusk.flare"].available, false);
  assert(before.conformances["dusk.flare"]["dusk.cast"]);

  owner.mechanics.push(modify("dusk.flare", "price", -1), {
    ...modify("dusk.flare", "timing", 0),
    phase: "replace",
    operation: "set",
    value: literal("dusk.quick"),
  });
  const r = resolve(validate(doc));
  assert.equal(r.capabilities["dusk.flare"].activation, "dusk.quick");
  assert(r.conformances["dusk.flare"]["dusk.quick"]);
  assert(!r.conformances["dusk.flare"]["dusk.cast"]);
  // dusk.quick's onUse (cost 1) + modified flare cost (1) = 2 -> spends all 2 slots to 0.
  assert.equal(proposeUse(doc, r, "dusk.flare").changes["dusk.slots"], 0);

  // Invalid dynamic activationRef (resource-only protocol) makes capability unknown/unavailable.
  define("dusk.notCap", "protocol", { appliesTo: "resource" });
  owner.mechanics.push({
    ...modify("dusk.flare", "timing", 0),
    phase: "replace",
    operation: "set",
    priority: 100,
    value: literal("dusk.notCap"),
  });
  const bad = resolve(validate(doc));
  assert.equal(bad.capabilities["dusk.flare"].available, null);
  assert(bad.capabilities["dusk.flare"].reasons.some((m) => /Invalid activation protocol/.test(m)));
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
  define("spell.grade", "protocol", {
    appliesTo: "capability",
    roll: {
      bindings: [{ id: "focus", name: "Focus", where: { kept: true }, count: 1 }],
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
    },
  });
  const rule = defs["spell.grade"];
  const action = defs["dusk.flare"];
  action.conformsTo = ["spell.cast", "spell.grade"];
  action.propertyRefs = { power: "spell.power" };
  action.capability.roll = { property: "power", label: "Cast" };
  const row = { protocolRef: "spell.cast", participation: "optional" };
  owner.contributions = [
    {
      ...row,
      id: "retry",
      name: "Retry",
      stage: "afterRoll",
      dieOperations: [{ operation: "reroll", target: "focus" }],
      costs: { "dusk.slots": literal(1) },
    },
    {
      ...row,
      id: "extra",
      name: "Extra",
      stage: "afterOutcome",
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
    stage: "beforeRoll",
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
  rule.roll.outcomes.reverse();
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

const { resourceForm, proposeOverride } = await import("../src/resource-actions.mjs");
const { semanticValidate } = await import("../src/semantic.mjs");

test("Resource form supports protocolRef, group exclusivity, required choices, inline costs and self gating", () => {
  const { doc, defs, owner, define } = setup();
  define("spell.damageable", "protocol", { appliesTo: "capability" });
  define("spell.damageVal", "value", { valueType: "integer", default: 10 });
  define("spell.damageMax", "value", { valueType: "integer", default: 10 });
  define("spell.damagePool", "resource", {
    resource: {
      currentValueRef: "spell.damageVal",
      maximumValueRef: "spell.damageMax",
      initial: "maximum",
    },
  });
  define("spell.takeDamage", "capability", {
    conformsTo: ["spell.damageable"],
    capability: {
      activation: "dusk.invoke",
      resourceAction: {
        resourceRef: "spell.damagePool",
        inputs: [
          { id: "incoming", name: "Incoming", type: "components", options: ["Physical", "Lightning"], minimum: 1 },
        ],
        stages: [{ id: "reduce", scope: "total" }],
        changes: [
          {
            resourceRef: "spell.damagePool",
            operation: "subtract",
            value: reference("rolemodel.context.operation.total"),
          },
        ],
      },
    },
  });
  define("spell.ward", "capability", {
    presentation: { summary: "Reduce incoming damage" },
    capability: {
      activation: "dusk.invoke",
      availability: {
        kind: "operator",
        operator: "greaterThan",
        args: [reference("dusk.slots"), literal(0)],
      },
      resourceAction: {
        resourceRef: "dusk.magic",
        changes: [{ resourceRef: "dusk.magic", operation: "subtract", value: literal(1) }],
        outputs: { reduced: literal(2) },
      },
    },
    contributions: [
      {
        id: "ward",
        protocolRef: "spell.damageable",
        stage: "reduce",
        participation: "optional",
        useRef: "spell.ward",
        value: {
          kind: "operator",
          operator: "subtract",
          args: [
            reference("rolemodel.context.operation.value"),
            reference("rolemodel.context.use.outputs.reduced"),
          ],
        },
      },
    ],
  });
  define("spell.stanceA", "feature", {
    contributions: [
      {
        id: "a",
        name: "Stance A",
        protocolRef: "spell.damageable",
        stage: "reduce",
        participation: "required",
        group: "spell.stance",
        costs: { "dusk.slots": literal(1) },
        value: {
          kind: "operator",
          operator: "subtract",
          args: [reference("rolemodel.context.operation.value"), literal(1)],
        },
      },
    ],
  });
  define("spell.stanceB", "feature", {
    contributions: [
      {
        id: "b",
        name: "Stance B",
        protocolRef: "spell.damageable",
        stage: "reduce",
        participation: "required",
        group: "spell.stance",
        costs: { "dusk.slots": literal(2) },
        value: {
          kind: "operator",
          operator: "subtract",
          args: [reference("rolemodel.context.operation.value"), literal(3)],
        },
      },
    ],
  });
  owner.mechanics.push(
    { kind: "grant", definitionRef: "spell.damagePool" },
    { kind: "grant", definitionRef: "spell.takeDamage" },
    { kind: "grant", definitionRef: "spell.ward" },
    { kind: "grant", definitionRef: "spell.stanceA" },
    { kind: "grant", definitionRef: "spell.stanceB" },
  );

  doc.character.state.values["spell.damageVal"] = 10;
  const actor = resolve(validate(doc));
  const form = resourceForm(doc, actor, "spell.takeDamage");
  const ward = form.contributions.find((c) => c.id === "ward");
  const stanceA = form.contributions.find((c) => c.id === "a");
  const stanceB = form.contributions.find((c) => c.id === "b");
  assert.equal(ward.name, "spell.ward");
  assert.equal(ward.description, "Reduce incoming damage");
  assert.equal(stanceA.prices[0].amount, 1);

  // Missing required group throws
  assert.throws(
    () => form.preview({ incoming: [{ type: "Physical", amount: 5 }] }),
    /Choose a required option/,
  );
  // Selecting two from the same group throws
  assert.throws(
    () => form.preview({ incoming: [{ type: "Physical", amount: 5 }] }, { [stanceA.key]: true, [stanceB.key]: true }),
    /only one option per group/,
  );
  // Combining stanceA (inline cost 1, -1 damage) + ward (self useRef cost 1, -2 damage)
  const out = form.preview(
    { incoming: [{ type: "Physical", amount: 5 }] },
    { [stanceA.key]: true, [ward.key]: true },
  );
  assert.equal(out.after.values["dusk.slots"], 0);
  assert.equal(out.total, 2);
  assert.equal(out.after.values["spell.damageVal"], 8);
  assert.equal(stanceA.available, true);

  // When dusk.slots === 0, self-useRef contribution (ward) is omitted, while stances show available: false.
  doc.character.state.values["dusk.slots"] = 0;
  const depleted = resourceForm(doc, resolve(validate(doc)), "spell.takeDamage");
  assert.equal(depleted.contributions.find((c) => c.id === "ward"), undefined);
  assert.equal(depleted.contributions.find((c) => c.id === "a").available, false);
});

test("Operation contributions support actionRef, owner-subject useRef dice selection and use.outputs", () => {
  const { doc, defs, owner, define } = setup();
  define("spell.furyList", "value", { valueType: "list" });
  define("spell.furyMax", "value", { valueType: "integer", default: 3 });
  define("spell.furyFaces", "value", { valueType: "integer", default: 6 });
  define("spell.fury", "resource", {
    resource: {
      currentValueRef: "spell.furyList",
      maximumValueRef: "spell.furyMax",
      initial: "empty",
      dice: { facesRef: "spell.furyFaces" },
    },
  });
  define("spell.spendFury", "capability", {
    capability: {
      activation: "dusk.invoke",
      resourceAction: {
        resourceRef: "spell.fury",
        inputs: [
          { id: "dice", name: "Fury Dice", type: "selection", resourceRef: "spell.fury", minimum: 1 },
        ],
        changes: [{ resourceRef: "spell.fury", operation: "remove", inputId: "dice" }],
        outputs: {
          bonus: { kind: "operator", operator: "sum", args: [reference("rolemodel.context.operation.dice.results")] },
        },
      },
    },
    contributions: [
      {
        id: "furyBonus",
        actionRef: "dusk.spark",
        stage: "afterOutcome",
        participation: "optional",
        useRef: "spell.spendFury",
        bonus: reference("rolemodel.context.use.outputs.bonus"),
      },
    ],
  });
  define("spell.dmg", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  define("spell.sparkRule", "protocol", {
    appliesTo: "capability",
    roll: { outcomes: [{ id: "hit", name: "Hit" }] },
  });
  defs["dusk.spark"].conformsTo = ["spell.sparkRule"];
  defs["dusk.spark"].propertyRefs = { dmg: "spell.dmg" };
  defs["dusk.spark"].capability.roll = { property: "dmg", label: "Spark" };
  owner.mechanics.push(
    { kind: "grant", definitionRef: "spell.fury" },
    { kind: "grant", definitionRef: "spell.spendFury" },
  );
  doc.character.state.values["spell.furyList"] = [
    { kind: "rolledDie", id: "fury.1", faces: 6, result: 4 },
    { kind: "rolledDie", id: "fury.2", faces: 6, result: 5 },
  ];

  const weapon = resolve(validate(doc), { subject: "mira.rune" });
  const op = startOperation(doc, weapon, "dusk.spark");
  assert.equal(op.stage, "beforeRoll");
  const afterRoll = op.advance({}, () => 0);
  assert.equal(afterRoll.stage, "afterRoll");
  const afterOutcome = afterRoll.advance();
  assert.equal(afterOutcome.stage, "afterOutcome");
  assert.equal(afterOutcome.choices.length, 1);
  const furyChoice = afterOutcome.choices[0];
  assert.equal(furyChoice.affordable, true);
  assert.equal(furyChoice.useInputs.length, 1);

  const done = afterOutcome.advance({ [furyChoice.key]: { dice: ["fury.1"] } });
  assert.equal(done.stage, "complete");
  assert.equal(done.total, 1 + 4);
  const proposal = done.preview().propose();
  const next = applyProposal(doc, weapon, proposal);
  const heroAfter = resolve(next);
  assert.deepEqual(
    heroAfter.resources["spell.furyList"].dice.map((d) => d.id),
    ["fury.2"],
  );
  assert.equal(doc.character.state.values["spell.furyList"].length, 2);
});

test("Semantic validation rejects invalid unified contribution contracts", () => {
  function errorsFor(mutate) {
    const { doc, defs, owner, define } = setup();
    define("spell.proto", "protocol", { appliesTo: "capability" });
    define("spell.featProto", "protocol", { appliesTo: "feature" });
    define("spell.plainCap", "capability", { capability: { activation: "dusk.invoke" } });
    define("spell.resVal", "value", { valueType: "integer", default: 5 });
    define("spell.resMax", "value", { valueType: "integer", default: 5 });
    define("spell.resPool", "resource", {
      resource: {
        currentValueRef: "spell.resVal",
        maximumValueRef: "spell.resMax",
        initial: "maximum",
      },
    });
    define("spell.stagedCap", "capability", {
      conformsTo: ["spell.proto"],
      capability: {
        activation: "dusk.invoke",
        resourceAction: {
          resourceRef: "spell.resPool",
          stages: [{ id: "reduce", scope: "total" }],
          changes: [{ resourceRef: "spell.resPool", operation: "subtract", value: literal(1) }],
        },
      },
    });
    mutate({ doc, defs, owner, define });
    return semanticValidate(doc).errors.map((e) => e.code);
  }

  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        { id: "c1", actionRef: "spell.stagedCap", stage: "missing", participation: "optional", value: literal(1) },
      ];
    }).includes("contribution.stage"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        { id: "c2", protocolRef: "spell.proto", stage: "missing", participation: "optional", value: literal(1) },
      ];
    }).includes("contribution.stage"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        { id: "c3", protocolRef: "spell.proto", stage: "badRoll", participation: "optional", bonus: literal(1) },
      ];
    }).includes("contribution.stage"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        {
          id: "c4",
          actionRef: "spell.stagedCap",
          stage: "reduce",
          participation: "optional",
          value: literal(1),
          bonus: literal(1),
        },
      ];
    }).includes("contribution.kind"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        {
          id: "c5",
          protocolRef: "spell.proto",
          stage: "beforeRoll",
          participation: "optional",
          when: literal(true),
        },
      ];
    }).includes("contribution.kind"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        { id: "c6", actionRef: "spell.plainCap", stage: "beforeRoll", participation: "optional", bonus: literal(1) },
      ];
    }).includes("contribution.target"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        {
          id: "c7",
          actionRef: "spell.stagedCap",
          stage: "reduce",
          participation: "optional",
          useRef: "spell.plainCap",
          value: reference("rolemodel.context.use.outputs.typo"),
        },
      ];
    }).includes("contribution.output"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        { id: "c8", protocolRef: "spell.proto", stage: "beforeRoll", participation: "required", bonus: literal(1) },
      ];
    }).includes("contribution.group"),
  );
  assert(
    errorsFor(({ owner, define }) => {
      define("spell.linkCap", "capability", {
        capability: {
          activation: "dusk.invoke",
          relationshipChange: { operation: "link", relationshipRef: "dusk.boundTo" },
        },
      });
      owner.contributions = [
        {
          id: "c9",
          protocolRef: "spell.proto",
          stage: "beforeRoll",
          participation: "optional",
          useRef: "spell.linkCap",
          bonus: literal(1),
        },
      ];
    }).includes("contribution.use"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        { id: "c10", protocolRef: "spell.featProto", stage: "beforeRoll", participation: "optional", bonus: literal(1) },
      ];
    }).includes("protocol.kind"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        {
          id: "c11",
          protocolRef: "spell.proto",
          stage: "beforeRoll",
          participation: "optional",
          condition: reference("rolemodel.context.use.outputs.nope"),
          bonus: literal(1),
        },
      ];
    }).includes("contribution.output"),
  );
  assert(
    errorsFor(({ owner, define }) => {
      define("spell.dieList", "value", { valueType: "list" });
      define("spell.dieMax", "value", { valueType: "integer", default: 2 });
      define("spell.dieFaces", "value", { valueType: "integer", default: 4 });
      define("spell.diePool", "resource", {
        resource: {
          currentValueRef: "spell.dieList",
          maximumValueRef: "spell.dieMax",
          initial: "empty",
          dice: { facesRef: "spell.dieFaces" },
        },
      });
      owner.contributions = [
        {
          id: "c12",
          actionRef: "spell.stagedCap",
          stage: "reduce",
          participation: "optional",
          costs: { "spell.dieList": literal(1) },
          value: literal(1),
        },
      ];
    }).includes("contribution.cost"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        {
          id: "c13",
          actionRef: "spell.plainCap",
          useRef: "spell.plainCap",
          stage: "beforeRoll",
          participation: "optional",
          bonus: literal(1),
        },
      ];
    }).includes("contribution.nested"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        {
          id: "c14",
          actionRef: "spell.stagedCap",
          stage: "reduce",
          participation: "optional",
          value: literal(1),
          dieOperations: [],
        },
      ];
    }).includes("contribution.kind"),
  );
  assert(
    errorsFor(({ owner }) => {
      owner.contributions = [
        {
          id: "c15",
          protocolRef: "spell.proto",
          stage: "beforeRoll",
          participation: "optional",
          when: literal(false),
        },
      ];
    }).includes("contribution.kind"),
  );
});

test("Roll stage affordability includes useRef costs and skips prepareFields when unavailable", () => {
  const { doc, defs, owner, define } = setup();
  define("spell.dmg", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  define("spell.rollRule", "protocol", {
    appliesTo: "capability",
    roll: { outcomes: [{ id: "hit", name: "Hit" }] },
  });
  define("spell.paySlot", "capability", {
    capability: { activation: "dusk.invoke", costs: { "dusk.slots": literal(1) } },
  });
  define("spell.badInit", "value", { valueType: "integer" });
  define("spell.poolVal", "value", { valueType: "integer", default: 1 });
  define("spell.poolMax", "value", { valueType: "integer", default: 1 });
  define("spell.pool", "resource", {
    resource: { currentValueRef: "spell.poolVal", maximumValueRef: "spell.poolMax", initial: "maximum" },
  });
  define("spell.unavailableWithInput", "capability", {
    capability: {
      activation: "dusk.invoke",
      availability: literal(false),
      resourceAction: {
        resourceRef: "spell.pool",
        inputs: [{ id: "amt", name: "Amount", type: "integer", initial: reference("spell.badInit") }],
        changes: [],
      },
    },
  });
  defs["dusk.flare"].conformsTo = ["spell.rollRule"];
  defs["dusk.flare"].propertyRefs = { dmg: "spell.dmg" };
  defs["dusk.flare"].capability.costs = { "dusk.slots": literal(1) };
  defs["dusk.flare"].capability.roll = { property: "dmg", label: "Flare" };
  owner.contributions = [
    {
      id: "pay",
      actionRef: "dusk.flare",
      stage: "beforeRoll",
      participation: "optional",
      useRef: "spell.paySlot",
      bonus: literal(1),
    },
    {
      id: "bad",
      actionRef: "dusk.flare",
      stage: "beforeRoll",
      participation: "optional",
      useRef: "spell.unavailableWithInput",
      bonus: literal(1),
    },
  ];
  owner.mechanics.push(
    { kind: "grant", definitionRef: "spell.paySlot" },
    { kind: "grant", definitionRef: "spell.pool" },
    { kind: "grant", definitionRef: "spell.unavailableWithInput" },
  );
  doc.character.state.values["dusk.slots"] = 1;
  const op = startOperation(doc, resolve(validate(doc)), "dusk.flare");
  const pay = op.choices.find((c) => c.id === "pay");
  const bad = op.choices.find((c) => c.id === "bad");
  assert.equal(pay.affordable, false);
  assert.equal(bad.affordable, false);
  assert.deepEqual(bad.useInputs, []);
});

test("removeAll removes multiple items in collection phase and rejects wrong phases", () => {
  const { doc, defs, owner, define } = setup();
  define("spell.all", "value", { valueType: "list", default: ["a", "b", "c", "d"] });
  define("spell.drop", "value", { valueType: "list", default: [] });
  define("spell.set", "value", { valueType: "set", default: ["x", "y", "z"] });
  owner.mechanics.push(
    {
      kind: "modify",
      targetValueRef: "spell.all",
      phase: "collection",
      operation: "removeAll",
      priority: 1,
      value: reference("spell.drop"),
    },
    {
      kind: "modify",
      targetValueRef: "spell.set",
      phase: "collection",
      operation: "removeAll",
      priority: 1,
      value: literal(["x", "z"]),
    },
  );
  let result = resolve(validate(doc));
  assert.deepEqual(result.values["spell.all"], ["a", "b", "c", "d"]);
  assert.deepEqual(result.values["spell.set"], ["y"]);
  doc.character.state.values["spell.drop"] = ["b", "d"];
  result = resolve(validate(doc));
  assert.deepEqual(result.values["spell.all"], ["a", "c"]);

  owner.mechanics.push({
    kind: "modify",
    targetValueRef: "spell.all",
    phase: "add",
    operation: "removeAll",
    priority: 1,
    value: literal(["a"]),
  });
  assert(semanticValidate(doc).errors.map((e) => e.code).includes("modifier.phaseOperation"));
});

test("Set resources support gains, costs, events, watched transitions, resource actions, rolls and overrides", () => {
  const { doc, defs, owner, define, event } = setup();
  define("spell.tags.val", "value", { valueType: "set" });
  define("spell.tags", "resource", {
    resource: { currentValueRef: "spell.tags.val", initial: "empty" },
    on: [
      { eventRef: "spell.resetTags", resourceRef: "spell.tags" },
      { eventRef: "spell.markTag", resourceRef: "spell.tags", amount: literal("marked") },
    ],
  });
  define("spell.bounded.val", "value", { valueType: "set" });
  define("spell.bounded.max", "value", { valueType: "integer", default: 2 });
  define("spell.bounded", "resource", {
    resource: {
      currentValueRef: "spell.bounded.val",
      maximumValueRef: "spell.bounded.max",
      initial: "empty",
    },
    on: [{ eventRef: "spell.resetBounded", resourceRef: "spell.bounded" }],
  });
  define("spell.resetTags", "event");
  define("spell.markTag", "event");
  define("spell.resetBounded", "event");
  define("spell.wInc", "event", { watch: { resourceRef: "spell.bounded", change: "increase" } });
  define("spell.wDec", "event", { watch: { resourceRef: "spell.bounded", change: "decrease" } });
  define("spell.wFull", "event", { watch: { resourceRef: "spell.bounded", change: "full" } });
  define("spell.wEmpty", "event", { watch: { resourceRef: "spell.bounded", change: "empty" } });
  define("spell.gainOne", "capability", {
    capability: {
      activation: "dusk.invoke",
      gains: { "spell.tags.val": literal("fire"), "spell.bounded.val": literal("alpha") },
    },
  });
  define("spell.gainMany", "capability", {
    capability: {
      activation: "dusk.invoke",
      gains: {
        "spell.tags.val": literal(["fire", "ice"]),
        "spell.bounded.val": literal(["alpha", "beta"]),
      },
    },
  });
  define("spell.gainThird", "capability", {
    capability: {
      activation: "dusk.invoke",
      gains: { "spell.bounded.val": literal("gamma") },
    },
  });
  define("spell.spendTag", "capability", {
    capability: {
      activation: "dusk.invoke",
      costs: { "spell.tags.val": literal("ice") },
    },
  });
  define("spell.useSet", "capability", {
    capability: {
      activation: "dusk.invoke",
      costs: { "spell.tags.val": literal("fire") },
    },
  });
  define("spell.manageSet", "capability", {
    capability: {
      activation: "dusk.invoke",
      resourceAction: {
        resourceRef: "spell.tags",
        inputs: [
          { id: "mode", name: "Mode", type: "enum", options: ["add", "sub", "set", "clear"] },
        ],
        changes: [
          {
            resourceRef: "spell.tags",
            operation: "add",
            condition: {
              kind: "operator",
              operator: "equal",
              args: [reference("rolemodel.context.operation.mode"), literal("add")],
            },
            value: literal(["earth", "fire"]),
          },
          {
            resourceRef: "spell.tags",
            operation: "subtract",
            condition: {
              kind: "operator",
              operator: "equal",
              args: [reference("rolemodel.context.operation.mode"), literal("sub")],
            },
            value: literal("fire"),
          },
          {
            resourceRef: "spell.tags",
            operation: "set",
            condition: {
              kind: "operator",
              operator: "equal",
              args: [reference("rolemodel.context.operation.mode"), literal("set")],
            },
            value: literal(["wind"]),
          },
          {
            resourceRef: "spell.tags",
            operation: "clear",
            condition: {
              kind: "operator",
              operator: "equal",
              args: [reference("rolemodel.context.operation.mode"), literal("clear")],
            },
          },
        ],
      },
    },
  });
  define("spell.dmg", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  define("spell.rollRule", "protocol", {
    appliesTo: "capability",
    roll: { outcomes: [{ id: "hit", name: "Hit" }] },
  });
  defs["dusk.flare"].conformsTo = ["spell.rollRule"];
  defs["dusk.flare"].propertyRefs = { dmg: "spell.dmg" };
  defs["dusk.flare"].capability.roll = { property: "dmg", label: "Flare" };
  owner.contributions = [
    {
      id: "withUse",
      actionRef: "dusk.flare",
      stage: "beforeRoll",
      participation: "optional",
      useRef: "spell.useSet",
      bonus: literal(2),
    },
    {
      id: "withCost",
      actionRef: "dusk.flare",
      stage: "beforeRoll",
      participation: "optional",
      costs: { "spell.tags.val": literal("marked") },
      bonus: literal(1),
    },
  ];
  owner.mechanics.push(
    ...[
      "spell.tags",
      "spell.bounded",
      "spell.wInc",
      "spell.wDec",
      "spell.wFull",
      "spell.wEmpty",
      "spell.gainOne",
      "spell.gainMany",
      "spell.gainThird",
      "spell.spendTag",
      "spell.useSet",
      "spell.manageSet",
    ].map((definitionRef) => ({ kind: "grant", definitionRef })),
  );

  // Initialization
  let r0 = resolve(validate(doc));
  assert.deepEqual(r0.resources["spell.tags.val"].items, []);
  assert.equal(r0.resources["spell.tags.val"].current, 0);
  assert.equal(r0.resources["spell.tags.val"].maximum, null);
  assert.deepEqual(r0.resources["spell.bounded.val"].items, []);
  assert.equal(r0.resources["spell.bounded.val"].maximum, 2);
  assert.equal(r0.capabilities["spell.spendTag"].available, false);

  // Gains (single, list, deduplication, maximum enforcement)
  let work = applyProposal(doc, r0, proposeUse(doc, r0, "spell.gainOne"));
  let r1 = resolve(work);
  assert.deepEqual(r1.resources["spell.tags.val"].items, ["fire"]);
  assert.deepEqual(r1.resources["spell.bounded.val"].items, ["alpha"]);
  const gainManyProp = proposeUse(work, r1, "spell.gainMany");
  assert(gainManyProp.events.includes("spell.wInc"));
  assert(gainManyProp.events.includes("spell.wFull"));
  work = applyProposal(work, r1, gainManyProp);
  let r2 = resolve(work);
  assert.deepEqual(r2.resources["spell.tags.val"].items, ["fire", "ice"]);
  assert.deepEqual(r2.resources["spell.bounded.val"].items, ["alpha", "beta"]);
  assert.equal(r2.capabilities["spell.gainThird"].available, false);

  // Cost removes item; event adds string; event reset clears to []
  work = applyProposal(work, r2, proposeUse(work, r2, "spell.spendTag"));
  let r3 = resolve(work);
  assert.deepEqual(r3.resources["spell.tags.val"].items, ["fire"]);
  assert.equal(r3.capabilities["spell.spendTag"].available, false);
  work = applyProposal(work, r3, proposeEvent(work, r3, "spell.markTag"));
  let r4 = resolve(work);
  assert.deepEqual(r4.resources["spell.tags.val"].items, ["fire", "marked"]);

  // Roll startOperation with set-resource useRef and contribution.costs
  const op = startOperation(work, r4, "dusk.flare");
  const withUse = op.choices.find((c) => c.id === "withUse");
  const withCost = op.choices.find((c) => c.id === "withCost");
  assert.equal(withUse.affordable, true);
  assert.equal(withCost.affordable, true);
  assert.equal(withCost.prices[0].amount, "marked");
  const rolled = op
    .advance({ [withUse.key]: true, [withCost.key]: true }, () => 0.5)
    .advance()
    .advance();
  work = applyProposal(work, r4, rolled.preview().propose());
  assert.deepEqual(resolve(work).resources["spell.tags.val"].items, []);

  // resourceAction add/subtract/set/clear
  let act = (mode) => {
    const cur = resolve(work);
    const form = resourceForm(work, cur, "spell.manageSet");
    work = applyProposal(work, cur, form.preview({ mode }).proposal);
    return resolve(work).resources["spell.tags.val"].items;
  };
  assert.deepEqual(act("add"), ["earth", "fire"]);
  assert.deepEqual(act("sub"), ["earth"]);
  assert.deepEqual(act("set"), ["wind"]);
  assert.deepEqual(act("clear"), []);

  // Watched decrease & empty on reset
  const curBounded = resolve(work);
  const resetProp = proposeEvent(work, curBounded, "spell.resetBounded");
  assert(resetProp.events.includes("spell.wDec"));
  assert(resetProp.events.includes("spell.wEmpty"));
  work = applyProposal(work, curBounded, resetProp);
  assert.deepEqual(resolve(work).resources["spell.bounded.val"].items, []);

  // proposeChange & proposeOverride
  let rc = resolve(work);
  work = applyProposal(work, rc, proposeChange(work, rc, { changes: { "spell.tags.val": ["a", "b"] } }));
  rc = resolve(work);
  assert.deepEqual(rc.resources["spell.tags.val"].items, ["a", "b"]);
  assert.throws(() => proposeChange(work, rc, { changes: { "spell.tags.val": ["a", "a"] } }));
  assert.throws(() => proposeChange(work, rc, { changes: { "spell.bounded.val": ["a", "b", "c"] } }));
  work = applyProposal(work, rc, proposeOverride(work, rc, "spell.tags.val", ["z"]));
  assert.deepEqual(resolve(work).resources["spell.tags.val"].items, ["z"]);
  assert.throws(() => proposeOverride(work, resolve(work), "spell.tags.val", [1]));

  // Event reset clears tags
  work = applyProposal(work, resolve(work), proposeEvent(work, resolve(work), "spell.resetTags"));
  assert.deepEqual(resolve(work).resources["spell.tags.val"].items, []);
  void event;
});

test("Semantic validation rejects invalid set resource definitions, states and restore actions", () => {
  function codes(mutate) {
    const { doc, define } = setup();
    define("spell.s.val", "value", { valueType: "set" });
    define("spell.s.max", "value", { valueType: "integer", default: 2 });
    define("spell.s", "resource", {
      resource: { currentValueRef: "spell.s.val", initial: "empty" },
    });
    mutate({ doc, define });
    return semanticValidate(doc).errors.map((e) => e.code);
  }
  assert(
    codes(({ doc }) => {
      doc.rules.definitions["dusk.system"].definitions["spell.s"].resource.initial = "maximum";
    }).includes("resource.set"),
  );
  assert(
    codes(({ doc }) => {
      doc.rules.definitions["dusk.system"].definitions["spell.s"].resource.capacityPolicy = "spent";
    }).includes("resource.set"),
  );
  assert(
    codes(({ doc }) => {
      doc.character.state.values["spell.s.val"] = ["a", "a"];
    }).includes("resource.set"),
  );
  assert(
    codes(({ doc }) => {
      doc.character.state.values["spell.s.val"] = [42];
    }).includes("resource.set"),
  );
  assert(
    codes(({ doc, define }) => {
      define("spell.s.badMax", "value", { valueType: "number", default: 2 });
      doc.rules.definitions["dusk.system"].definitions["spell.s"].resource.maximumValueRef = "spell.s.badMax";
    }).includes("resource.type"),
  );
  assert(
    codes(({ define }) => {
      define("spell.restoreSet", "capability", {
        capability: {
          activation: "dusk.invoke",
          resourceAction: {
            resourceRef: "spell.s",
            changes: [{ resourceRef: "spell.s", operation: "restore" }],
          },
        },
      });
    }).includes("action.amount"),
  );
});

test("Roll protocols inherit config, merge bindings by id, emit onOutcome events and detect conflicts", () => {
  const { doc, defs, owner, define } = setup();
  define("spell.die", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  define("spell.boom", "event");
  define("spell.baseRoll", "protocol", {
    appliesTo: "capability",
    roll: {
      groups: ["base"],
      adjustmentInput: { negative: "Penalty", neutral: "Flat", positive: "Bonus" },
      steps: [
        {
          operation: "addDice",
          group: "base",
          count: {
            kind: "operator",
            operator: "max",
            args: [literal(0), reference("rolemodel.context.roll.adjustment")],
          },
        },
        {
          operation: "drop",
          group: "base",
          orderBy: "result",
          count: {
            kind: "operator",
            operator: "max",
            args: [literal(0), reference("rolemodel.context.roll.adjustment")],
          },
        },
      ],
      bindings: [
        { id: "primary", name: "Primary", where: { group: "base", kept: true }, orderBy: "position", count: 1 },
        { id: "keep", name: "Keep", where: { group: "base", kept: true }, orderBy: "position", count: 1 },
      ],
    },
  });
  define("spell.checkRoll", "protocol", {
    conformsTo: ["spell.baseRoll"],
    roll: {
      bindings: [
        { id: "primary", name: "High", where: { group: "base", kept: true }, orderBy: "result", descending: true, count: 1 },
      ],
      outcomes: [
        {
          id: "win",
          name: "Win",
          when: {
            kind: "operator",
            operator: "greaterThanOrEqual",
            args: [reference("rolemodel.context.roll.primary.result"), literal(4)],
          },
        },
        { id: "lose", name: "Lose" },
      ],
    },
  });
  define("spell.altRoll", "protocol", {
    appliesTo: "capability",
    roll: { outcomes: [{ id: "other", name: "Other" }] },
  });
  defs["dusk.flare"].conformsTo = ["spell.checkRoll"];
  defs["dusk.flare"].propertyRefs = { die: "spell.die" };
  defs["dusk.flare"].capability.roll = {
    property: "die",
    label: "Cast",
    onOutcome: { win: { emits: ["spell.boom"] } },
  };
  const op = startOperation(doc, resolve(validate(doc)), "dusk.flare", { situational: 1 });
  const done = op
    .advance({}, { request: () => [2, 5] })
    .advance()
    .advance();
  assert.equal(done.outcome.id, "win");
  assert.equal(done.parts[0].dice[1].selections.find((s) => s.id === "primary").name, "High");
  assert.equal(done.parts[0].dice[1].selections.find((s) => s.id === "keep").name, "Keep");
  assert.deepEqual(done.preview().propose().events, ["spell.boom"]);

  // Sibling conflict fails semantic validation until resolved inline on capability.roll.
  defs["dusk.flare"].conformsTo = ["spell.checkRoll", "spell.altRoll"];
  assert(semanticValidate(doc).errors.map((e) => e.code).includes("roll.conflict"));
  defs["dusk.flare"].capability.roll.outcomes = [{ id: "win", name: "Win" }];
  assert.deepEqual(semanticValidate(doc).errors, []);
});

test("Contribution check supports protocolRef, outcomes, onOutcome, and inline roll steps", () => {
  const { doc, defs, owner, define } = setup();
  define("spell.die", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  define("spell.fail", "event");
  define("spell.adv", "protocol", {
    appliesTo: "capability",
    roll: {
      groups: ["base"],
      steps: [
        { operation: "addDice", group: "base", count: reference("rolemodel.context.roll.adjustment") },
        { operation: "drop", group: "base", orderBy: "result", count: reference("rolemodel.context.roll.adjustment") },
      ],
      bindings: [{ id: "pair", name: "Pair", where: { kept: true }, count: 2 }],
    },
  });
  define("spell.rollProto", "protocol", {
    appliesTo: "capability",
    roll: { outcomes: [{ id: "hit", name: "Hit" }] },
  });
  defs["dusk.flare"].conformsTo = ["spell.rollProto"];
  defs["dusk.flare"].propertyRefs = { die: "spell.die" };
  defs["dusk.flare"].capability.roll = { property: "die", label: "Cast" };
  owner.contributions = [
    {
      id: "protoCheck",
      actionRef: "dusk.flare",
      stage: "beforeRoll",
      participation: "automatic",
      check: {
        dice: literal({ kind: "dice", count: 1, faces: 20 }),
        adjustment: literal(1),
        protocolRef: "spell.adv",
      },
    },
  ];
  // Steps-only check referencing a protocol with a multi-die binding does not fail on unused bindings.
  let op = startOperation(doc, resolve(validate(doc)), "dusk.flare");
  assert.equal(op.preview().firstGroup.size, 2);
  const doneSteps = op.advance({}, { request: (q) => (q.faces === 20 ? [4, 9] : [3]) }).advance();
  assert.equal(doneSteps.preview().entries[0].test.total, 9);

  // Protocol-backed check with outcomes, dynamic properties, and onOutcome emits only on matching outcome.
  define("spell.saveCheck", "protocol", {
    appliesTo: "capability",
    properties: { dc: { type: "value", valueType: "integer" } },
    roll: {
      groups: ["base"],
      steps: [
        { operation: "addDice", group: "base", count: reference("rolemodel.context.roll.adjustment") },
        { operation: "drop", group: "base", orderBy: "result", count: reference("rolemodel.context.roll.adjustment") },
      ],
      bindings: [{ id: "primary", name: "Primary", where: { kept: true }, orderBy: "position", count: 1 }],
      outcomes: [
        {
          id: "pass",
          name: "Pass",
          when: {
            kind: "operator",
            operator: "greaterThanOrEqual",
            args: [reference("rolemodel.context.roll.total"), reference("rolemodel.context.property.dc")],
          },
        },
        { id: "fail", name: "Fail" },
      ],
    },
  });
  owner.contributions[0].check = {
    dice: literal({ kind: "dice", count: 1, faces: 20 }),
    modifier: literal(2),
    adjustment: literal(1),
    properties: { dc: literal(12) },
    protocolRef: "spell.saveCheck",
    onOutcome: { fail: { emits: ["spell.fail"] } },
  };
  const failed = startOperation(doc, resolve(validate(doc)), "dusk.flare")
    .advance({}, { request: (q) => (q.faces === 20 ? [4, 9] : [3]) })
    .advance();
  assert.equal(failed.preview().entries[0].test.outcome.id, "fail");
  assert(failed.preview().base.events.includes("spell.fail"));
  const passed = startOperation(doc, resolve(validate(doc)), "dusk.flare")
    .advance({}, { request: (q) => (q.faces === 20 ? [4, 12] : [3]) })
    .advance();
  assert.equal(passed.preview().entries[0].test.outcome.id, "pass");
  assert(!passed.preview().base.events.includes("spell.fail"));

  // Inline groups and steps without protocolRef.
  owner.contributions[0].check = {
    dice: literal({ kind: "dice", count: 1, faces: 20 }),
    groups: ["base"],
    steps: [
      { operation: "addDice", group: "base", count: literal(2) },
      { operation: "drop", group: "base", orderBy: "result", count: literal(2) },
    ],
  };
  op = startOperation(doc, resolve(validate(doc)), "dusk.flare");
  assert.equal(op.preview().firstGroup.size, 3);
});

test("Roll protocols inherit property, adjustmentProperty, additive onOutcome, and step.count reads values", () => {
  const { doc, defs, define } = setup();
  define("spell.die", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  define("spell.adj", "value", { valueType: "integer", default: 0 });
  define("spell.bonusDice", "value", { valueType: "integer", default: 2 });
  define("spell.evA", "event");
  define("spell.evB", "event");
  define("spell.evC", "event");
  define("spell.base", "protocol", {
    appliesTo: "capability",
    properties: {
      die: { type: "value", valueType: "dice" },
      adj: { type: "value", valueType: "integer" },
    },
    roll: {
      property: "die",
      adjustmentProperty: "adj",
      groups: ["base"],
      steps: [{ operation: "addDice", group: "base", count: reference("spell.bonusDice") }],
      outcomes: [{ id: "hit", name: "Hit" }],
      onOutcome: { hit: { emits: ["spell.evA"] } },
    },
  });
  define("spell.mixin", "protocol", {
    appliesTo: "capability",
    roll: {
      onOutcome: { hit: { emits: ["spell.evB"] } },
    },
  });
  defs["dusk.flare"].conformsTo = ["spell.base", "spell.mixin"];
  defs["dusk.flare"].propertyRefs = { die: "spell.die", adj: "spell.adj" };
  defs["dusk.flare"].capability.roll = { onOutcome: { hit: { emits: ["spell.evC"] } } };
  assert.deepEqual(semanticValidate(doc).errors, []);
  const op = startOperation(doc, resolve(validate(doc)), "dusk.flare");
  assert.equal(op.preview().mainGroup.size, 3);
  const done = op.advance({}, () => 0).advance();
  assert.deepEqual(done.preview().base.events, ["spell.evA", "spell.evB", "spell.evC"]);

  // Sibling conflict on roll.property reports only roll.conflict, not a cascading capability.roll.
  define("spell.alt", "protocol", {
    appliesTo: "capability",
    properties: { other: { type: "value", valueType: "dice" } },
    roll: { property: "other" },
  });
  defs["dusk.flare"].conformsTo.push("spell.alt");
  const conflictCodes = semanticValidate(doc).errors.map((e) => e.code);
  assert(conflictCodes.includes("roll.conflict"));
  assert(!conflictCodes.includes("capability.roll"));
});

test("Semantic validation reports invalid roll protocol, bindings, targets, and onOutcome contracts", () => {
  function codes(mutate) {
    const { doc, define, defs, owner } = setup();
    define("spell.die", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
    define("spell.watchEv", "event", {
      watch: { resourceRef: "dusk.slots", change: "empty" },
    });
    define("spell.rp", "protocol", {
      appliesTo: "capability",
      roll: {
        groups: ["base"],
        bindings: [
          { id: "primary", name: "Primary", where: { kept: true }, count: 1 },
          { id: "pair", name: "Pair", where: { kept: true }, count: 2 },
        ],
        outcomes: [{ id: "hit", name: "Hit" }],
      },
    });
    defs["dusk.flare"].conformsTo = ["spell.rp"];
    defs["dusk.flare"].propertyRefs = { die: "spell.die" };
    defs["dusk.flare"].capability.roll = { property: "die", label: "Cast" };
    mutate({ doc, define, defs, owner });
    return semanticValidate(doc).errors.map((e) => e.code);
  }
  assert(
    codes(({ define }) => {
      define("spell.badDef", "feature", { roll: { outcomes: [{ id: "a", name: "A" }] } });
    }).includes("roll.definition"),
  );
  assert(
    codes(({ define }) => {
      define("spell.badKind", "protocol", {
        appliesTo: "feature",
        roll: { outcomes: [{ id: "a", name: "A" }] },
      });
    }).includes("roll.kind"),
  );
  assert(
    codes(({ defs }) => {
      defs["dusk.flare"].capability.roll.onOutcome = { missing: { emits: [] } };
    }).includes("roll.outcome"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.onOutcome = { missing: { emits: [] } };
    }).includes("roll.outcome"),
  );
  assert(
    codes(({ defs, define }) => {
      define("spell.badMixin", "protocol", {
        appliesTo: "capability",
        roll: { onOutcome: { missing: { emits: [] } } },
      });
      defs["dusk.flare"].conformsTo.push("spell.badMixin");
    }).includes("roll.outcome"),
  );
  assert(
    codes(({ owner }) => {
      owner.contributions = [
        {
          id: "chk",
          actionRef: "dusk.flare",
          stage: "beforeRoll",
          participation: "automatic",
          check: {
            dice: literal({ kind: "dice", count: 1, faces: 20 }),
            protocolRef: "spell.rp",
            onOutcome: { missing: { emits: [] } },
          },
        },
      ];
    }).includes("roll.outcome"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.adjustmentInput = { negative: "N", neutral: "Z", positive: "P" };
    }).includes("roll.input"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.groups = ["base"];
      defs["spell.rp"].roll.steps = [{ operation: "addDice", group: "other", count: literal(1) }];
    }).includes("roll.group"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.steps = [
        { operation: "addDice", group: "base", count: reference("rolemodel.context.roll.primary.result") },
      ];
    }).includes("roll.binding"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.outcomes = [
        { id: "crit", name: "Crit", when: reference("rolemodel.context.roll.primry.result") },
        { id: "hit", name: "Hit" },
      ];
    }).includes("roll.binding"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.outcomes = [
        { id: "crit", name: "Crit", when: reference("rolemodel.context.roll.pair.result") },
        { id: "hit", name: "Hit" },
      ];
    }).includes("roll.binding"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.outcomes = [
        { id: "crit", name: "Crit", when: reference("rolemodel.context.roll.outcome") },
        { id: "hit", name: "Hit" },
      ];
    }).includes("roll.binding"),
  );
  assert(
    codes(({ owner }) => {
      owner.contributions = [
        {
          id: "c",
          actionRef: "dusk.flare",
          stage: "afterRoll",
          participation: "optional",
          condition: reference("rolemodel.context.roll.outcome"),
          bonus: literal(1),
        },
      ];
    }).includes("roll.binding"),
  );
  assert(
    codes(({ owner }) => {
      owner.contributions = [
        {
          id: "c",
          actionRef: "dusk.flare",
          stage: "beforeRoll",
          participation: "optional",
          condition: reference("rolemodel.context.roll.primary.result"),
          bonus: literal(1),
        },
      ];
    }).includes("roll.binding"),
  );
  assert(
    codes(({ owner }) => {
      owner.contributions = [
        {
          id: "c",
          actionRef: "dusk.flare",
          stage: "afterOutcome",
          participation: "optional",
          bonus: reference("rolemodel.context.roll.primry.result"),
        },
      ];
    }).includes("roll.binding"),
  );
  assert(
    codes(({ owner }) => {
      owner.contributions = [
        {
          id: "c",
          actionRef: "dusk.flare",
          stage: "afterRoll",
          participation: "optional",
          dieOperations: [{ operation: "reroll", target: "missing" }],
        },
      ];
    }).includes("roll.target"),
  );
  assert(
    codes(({ owner }) => {
      owner.contributions = [
        {
          id: "c",
          protocolRef: "spell.rp",
          stage: "afterRoll",
          participation: "optional",
          dieOperations: [{ operation: "reroll", target: "missing" }],
        },
      ];
    }).includes("roll.target"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.outcomes = [
        { id: "crit", name: "Crit", when: literal(true), draw: { target: "missing" } },
        { id: "hit", name: "Hit" },
      ];
    }).includes("roll.target"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.outcomes = [
        { id: "crit", name: "Crit", when: literal(true), draw: { target: "pair" } },
        { id: "hit", name: "Hit" },
      ];
    }).includes("roll.target"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.outcomes = [
        { id: "crit", name: "Crit", when: literal(true), draw: { target: "primary" } },
        { id: "hit", name: "Hit" },
      ];
      defs["dusk.flare"].capability.roll.bindings = [
        { id: "primary", name: "Primary", where: { kept: true }, count: 2 },
      ];
    }).includes("roll.target"),
  );
  assert(
    codes(({ defs }) => {
      defs["dusk.flare"].capability.roll = {};
    }).includes("capability.roll"),
  );
  assert(
    codes(({ defs }) => {
      defs["dusk.flare"].capability.roll.onOutcome = { hit: { emits: ["spell.watchEv"] } };
    }).includes("event.automatic"),
  );
  // Unknown die field in binding.when
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.bindings.push({
        id: "hits",
        when: reference("rolemodel.context.item.bogus"),
      });
    }).includes("roll.binding"),
  );
  // Disallowed roll ref in binding.when and step.condition
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.bindings.push({
        id: "hits",
        when: reference("rolemodel.context.roll.total"),
      });
    }).includes("roll.binding"),
  );
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.steps = [
        { operation: "addDice", group: "base", count: literal(1), condition: reference("rolemodel.context.roll.total") },
      ];
    }).includes("roll.binding"),
  );
  // Variable-size binding rejects single-die fields while allowing .results
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.bindings.push({
        id: "hits",
        when: {
          kind: "operator",
          operator: "greaterThanOrEqual",
          args: [reference("rolemodel.context.item.result"), literal(4)],
        },
      });
      defs["spell.rp"].roll.outcomes = [
        { id: "hit", name: "Hit", when: reference("rolemodel.context.roll.hits.result") },
        { id: "miss", name: "Miss" },
      ];
    }).includes("roll.binding"),
  );
  assert(
    !codes(({ defs }) => {
      defs["spell.rp"].roll.bindings.push({
        id: "hits",
        when: {
          kind: "operator",
          operator: "greaterThanOrEqual",
          args: [reference("rolemodel.context.item.result"), literal(4)],
        },
      });
      defs["spell.rp"].roll.outcomes = [
        {
          id: "hit",
          name: "Hit",
          when: {
            kind: "operator",
            operator: "greaterThan",
            args: [{ kind: "operator", operator: "count", args: [reference("rolemodel.context.roll.hits.results")] }, literal(0)],
          },
        },
        { id: "miss", name: "Miss" },
      ];
    }).includes("roll.binding"),
  );
  // Variable-size binding rejected as draw.target
  assert(
    codes(({ defs }) => {
      defs["spell.rp"].roll.bindings.push({
        id: "hits",
        when: literal(true),
      });
      defs["spell.rp"].roll.outcomes = [
        { id: "crit", name: "Crit", when: literal(true), draw: { target: "hits" } },
        { id: "hit", name: "Hit" },
      ];
    }).includes("roll.target"),
  );
  // $use.outputs.* rejected in check.steps[].condition and check.bindings[].when
  assert(
    codes(({ owner }) => {
      owner.contributions = [
        {
          id: "chk",
          actionRef: "dusk.flare",
          stage: "beforeRoll",
          participation: "automatic",
          check: {
            dice: literal({ kind: "dice", count: 1, faces: 6 }),
            groups: ["base"],
            steps: [
              {
                operation: "addDice",
                group: "base",
                count: literal(1),
                condition: reference("rolemodel.context.use.outputs.bad"),
              },
            ],
            outcomes: [{ id: "ok", name: "OK" }],
          },
        },
      ];
    }).includes("contribution.output"),
  );
  assert(
    codes(({ owner }) => {
      owner.contributions = [
        {
          id: "chk",
          actionRef: "dusk.flare",
          stage: "beforeRoll",
          participation: "automatic",
          check: {
            dice: literal({ kind: "dice", count: 1, faces: 6 }),
            groups: ["base"],
            bindings: [{ id: "hits", when: reference("rolemodel.context.use.outputs.bad") }],
            outcomes: [{ id: "ok", name: "OK" }],
          },
        },
      ];
    }).includes("contribution.output"),
  );
});

test("Roll-and-keep protocol runs keep with step.condition, formats plan, and reselects on die operations", async () => {
  const { startOperation } = await import("../src/operations.mjs");
  const { doc, define, defs, owner } = setup();
  define("spell.pool", "value", { valueType: "dice", default: { kind: "dice", count: 0, faces: 6 } });
  define("spell.rollKeep", "protocol", {
    appliesTo: "capability",
    roll: {
      groups: ["pool"],
      adjustmentInput: { negative: "Zero", neutral: "Zero", positive: "Dice" },
      steps: [
        {
          operation: "addDice",
          group: "pool",
          count: literal(2),
          condition: {
            kind: "operator",
            operator: "lessThanOrEqual",
            args: [reference("rolemodel.context.roll.adjustment"), literal(0)],
          },
        },
        {
          operation: "keep",
          group: "pool",
          orderBy: "result",
          count: literal(1),
          condition: {
            kind: "operator",
            operator: "lessThanOrEqual",
            args: [reference("rolemodel.context.roll.adjustment"), literal(0)],
          },
        },
        {
          operation: "addDice",
          group: "pool",
          count: reference("rolemodel.context.roll.adjustment"),
          condition: {
            kind: "operator",
            operator: "greaterThan",
            args: [reference("rolemodel.context.roll.adjustment"), literal(0)],
          },
        },
        {
          operation: "keep",
          group: "pool",
          orderBy: "result",
          descending: true,
          count: literal(1),
          condition: {
            kind: "operator",
            operator: "greaterThan",
            args: [reference("rolemodel.context.roll.adjustment"), literal(0)],
          },
        },
      ],
      bindings: [{ id: "chosen", name: "Chosen", where: { group: "pool", kept: true }, orderBy: "position", count: 1 }],
      outcomes: [
        {
          id: "crit",
          name: "Critical",
          when: {
            kind: "operator",
            operator: "equal",
            args: [reference("rolemodel.context.roll.chosen.result"), literal(6)],
          },
        },
        { id: "ok", name: "Done" },
      ],
    },
  });
  defs["dusk.flare"].conformsTo = ["spell.rollKeep"];
  defs["dusk.flare"].propertyRefs = { pool: "spell.pool" };
  defs["dusk.flare"].capability.roll = { property: "pool", label: "Attempt" };
  owner.contributions = [
    {
      id: "slip",
      name: "Slip",
      actionRef: "dusk.flare",
      stage: "afterRoll",
      participation: "optional",
      dieOperations: [{ operation: "set", target: "chosen", value: literal(1), reselect: true }],
    },
  ];
  validate(doc);
  const actor = resolve(doc);
  const op = startOperation(doc, actor, "dusk.flare", { situational: 3 });
  const afterRoll = op.advance({}, { request: () => [2, 6, 4] });
  assert.deepEqual(afterRoll.parts[0].rolls, [6]);
  // Apply Slip (sets chosen 6 -> 1) with reselect: true; keep re-runs so 4 becomes kept.
  const afterOutcome = afterRoll.advance({ "dusk.mage/slip": true });
  assert.deepEqual(afterOutcome.parts[0].rolls, [4]);
  assert.equal(afterOutcome.outcome.id, "ok");
  assert.equal(afterOutcome.total, 4);
  // 0-dice fallback branch rolls 2d6 keep lowest.
  const zeroOp = startOperation(doc, actor, "dusk.flare", { situational: 0 });
  const zeroDone = zeroOp.advance({}, { request: () => [3, 5] }).advance();
  assert.deepEqual(zeroDone.parts[0].rolls, [3]);
});

test("Success-counting dice pool scopes $property across clashes, supports 0 hits, and skips empty variable dieOperations", async () => {
  const { startOperation } = await import("../src/operations.mjs");
  const { doc, define, defs, owner } = setup();
  define("spell.poolDice", "value", { valueType: "dice", default: { kind: "dice", count: 4, faces: 6 } });
  define("spell.poolTarget", "value", { valueType: "integer", default: 5 });
  define("spell.otherTarget", "value", { valueType: "integer", default: 99 });
  define("spell.bonus", "value", { valueType: "integer", default: 0 });
  define("spell.extraOnZero", "value", { valueType: "integer", default: 0 });
  define("spell.successPool", "protocol", {
    appliesTo: "capability",
    properties: { target: { type: "value", valueType: "integer" } },
    roll: {
      groups: ["pool"],
      steps: [
        {
          operation: "addDice",
          group: "pool",
          count: literal(1),
          condition: {
            kind: "operator",
            operator: "greaterThan",
            args: [reference("rolemodel.context.property.target"), literal(4)],
          },
        },
      ],
      bindings: [
        {
          id: "hits",
          name: "Hit",
          when: {
            kind: "operator",
            operator: "greaterThanOrEqual",
            args: [reference("rolemodel.context.item.result"), reference("rolemodel.context.property.target")],
          },
        },
        {
          id: "ones",
          name: "One",
          when: {
            kind: "operator",
            operator: "equal",
            args: [reference("rolemodel.context.item.result"), literal(1)],
          },
        },
      ],
      outcomes: [
        {
          id: "success",
          name: "Success",
          when: {
            kind: "operator",
            operator: "greaterThan",
            args: [
              { kind: "operator", operator: "count", args: [reference("rolemodel.context.roll.hits.results")] },
              literal(0),
            ],
          },
        },
        { id: "failure", name: "Failure" },
      ],
    },
  });
  define("spell.unrelated", "protocol", {
    appliesTo: "capability",
    properties: { target: { type: "value", valueType: "integer" } },
  });
  defs["dusk.flare"].conformsTo = ["spell.successPool", "spell.unrelated"];
  defs["dusk.flare"].propertyRefs = {
    pool: "spell.poolDice",
    "spell.successPool.target": "spell.poolTarget",
    "spell.unrelated.target": "spell.otherTarget",
  };
  defs["dusk.flare"].capability.roll = { property: "pool", label: "Pool" };
  owner.contributions = [
    {
      id: "rerollOnes",
      name: "Reroll ones",
      actionRef: "dusk.flare",
      stage: "afterRoll",
      participation: "optional",
      dieOperations: [{ operation: "reroll", target: "ones", reselect: true }],
    },
    {
      id: "hitSumBonus",
      name: "Hit sum",
      actionRef: "dusk.flare",
      stage: "afterOutcome",
      participation: "automatic",
      bonus: { kind: "operator", operator: "sum", args: [reference("rolemodel.context.roll.hits.results")] },
    },
  ];
  validate(doc);
  const actor = resolve(doc);

  // Single hit + a 1: step.condition adds 1 die (4 -> 5), rerolling ones turns 1 into 6 (now 2 hits).
  const oneHitOp = startOperation(doc, actor, "dusk.flare");
  const afterRoll = oneHitOp.advance({}, { request: () => [1, 2, 3, 4, 5] });
  assert.equal(afterRoll.parts[0].dice.length, 5);
  // Single-die field hits.result MUST NOT be exposed on a variable-size binding even when 1 die matches.
  assert.equal(afterRoll.preview().base.rollContext["rolemodel.context.roll.hits.result"], undefined);
  assert.deepEqual(afterRoll.preview().base.rollContext["rolemodel.context.roll.hits.results"], [5]);
  const rerolled = afterRoll.advance({ "dusk.mage/rerollOnes": true }, { request: () => [6] });
  assert.equal(rerolled.outcome.id, "success");
  assert.deepEqual(rerolled.preview().base.rollContext["rolemodel.context.roll.hits.results"], [6, 5]);
  // Total = sum of dice (6+2+3+4+5 = 20) + bonus sum of hits (5+6 = 11) = 31.
  const finished = rerolled.advance();
  assert.equal(finished.total, 31);

  // Zero hits and zero ones: rerollOnes is a clean no-op, failure outcome resolves without throwing.
  const missOp = startOperation(doc, actor, "dusk.flare");
  const missDone = missOp
    .advance({}, { request: () => [2, 2, 3, 3, 4] })
    .advance({ "dusk.mage/rerollOnes": true })
    .advance();
  assert.equal(missDone.outcome.id, "failure");
  assert.deepEqual(missDone.preview().base.rollContext["rolemodel.context.roll.hits.results"], []);
});

test("Conforming to a roll protocol automatically makes a capability a roll (static and conferred)", async () => {
  const { startOperation } = await import("../src/operations.mjs");
  const { doc, define, defs, owner } = setup();
  define("spell.die", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  define("spell.ev", "event");
  define("spell.autoRoll", "protocol", {
    appliesTo: "capability",
    properties: { die: { type: "value", valueType: "dice" } },
    roll: {
      property: "die",
      outcomes: [{ id: "hit", name: "Hit", emits: ["spell.ev"] }],
    },
  });
  // Static conformance without capability.roll.
  defs["dusk.flare"].conformsTo = ["spell.autoRoll"];
  defs["dusk.flare"].propertyRefs = { die: "spell.die" };
  delete defs["dusk.flare"].capability.roll;
  owner.contributions = [
    {
      id: "boost",
      name: "Boost",
      actionRef: "dusk.flare",
      stage: "afterOutcome",
      participation: "automatic",
      bonus: literal(2),
    },
  ];
  assert.deepEqual(semanticValidate(doc).errors, []);
  const staticOp = startOperation(doc, resolve(validate(doc)), "dusk.flare");
  const staticDone = staticOp.advance({}, { request: () => [4] }).advance().advance();
  assert.equal(staticDone.total, 6);
  assert.deepEqual(staticDone.preview().base.events, ["spell.ev"]);

  // Runtime confer of a roll protocol + propertyRefs onto a non-roll capability.
  define("spell.plainCap", "capability", {
    capability: { activation: "dusk.invoke" },
  });
  owner.mechanics.push(
    { kind: "grant", definitionRef: "spell.plainCap" },
    {
      kind: "confer",
      protocolRef: "spell.autoRoll",
      targetRef: "spell.plainCap",
      propertyRefs: { die: "spell.die" },
    },
  );
  assert.deepEqual(semanticValidate(doc).errors, []);
  const actor = resolve(validate(doc));
  assert(actor.capabilities["spell.plainCap"].operation.roll);
  const conferredOp = startOperation(doc, actor, "spell.plainCap");
  const conferredDone = conferredOp.advance({}, { request: () => [5] }).advance();
  assert.equal(conferredDone.total, 5);
  assert.deepEqual(conferredDone.preview().base.events, ["spell.ev"]);
});

test("Semantic validation enforces inherited roll conflicts and declared protocol properties", () => {
  function codes(mutate) {
    const { doc, define, defs, owner } = setup();
    define("spell.die", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
    define("spell.marker", "protocol");
    define("spell.rollProto", "protocol", {
      appliesTo: "capability",
      properties: { die: { type: "value", valueType: "dice" } },
      roll: { property: "die", outcomes: [{ id: "hit", name: "Hit" }] },
    });
    mutate({ doc, define, defs, owner });
    return semanticValidate(doc).errors.map((e) => e.code);
  }

  // Combining resourceAction or relationshipChange with an inherited roll protocol emits action.kind.
  assert(
    codes(({ define }) => {
      define("spell.resAndRoll", "capability", {
        conformsTo: ["spell.rollProto"],
        propertyRefs: { die: "spell.die" },
        capability: {
          activation: "dusk.invoke",
          resourceAction: { resourceRef: "dusk.magic", changes: [] },
        },
      });
    }).includes("action.kind"),
  );
  assert(
    codes(({ define }) => {
      define("spell.link", "relationship", { relationship: { cardinality: "many" } });
      define("spell.linkAndRoll", "capability", {
        conformsTo: ["spell.rollProto"],
        propertyRefs: { die: "spell.die" },
        capability: {
          activation: "dusk.invoke",
          relationshipChange: { operation: "link", relationshipRef: "spell.link" },
        },
      });
    }).includes("action.kind"),
  );
  // useRef targeting an inherited roll capability emits contribution.use.
  assert(
    codes(({ defs, owner }) => {
      defs["dusk.flare"].conformsTo = ["spell.rollProto"];
      defs["dusk.flare"].propertyRefs = { die: "spell.die" };
      delete defs["dusk.flare"].capability.roll;
      owner.contributions = [
        {
          id: "badUse",
          actionRef: "dusk.flare",
          stage: "afterOutcome",
          participation: "optional",
          useRef: "dusk.flare",
          bonus: literal(1),
        },
      ];
    }).includes("contribution.use"),
  );

  // protocol.roll.property undeclared or wrong type.
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        roll: { property: "missing", outcomes: [{ id: "ok", name: "OK" }] },
      });
    }).includes("property.unknown"),
  );
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        properties: { die: { type: "value", valueType: "integer" } },
        roll: { property: "die", outcomes: [{ id: "ok", name: "OK" }] },
      });
    }).includes("roll.property"),
  );
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        properties: { die: { type: "reference", conformsTo: "spell.marker" } },
        roll: { property: "die", outcomes: [{ id: "ok", name: "OK" }] },
      });
    }).includes("roll.property"),
  );

  // protocol.roll.adjustmentProperty undeclared or wrong type.
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        properties: { die: { type: "value", valueType: "dice" } },
        roll: { property: "die", adjustmentProperty: "missing", outcomes: [{ id: "ok", name: "OK" }] },
      });
    }).includes("property.unknown"),
  );
  for (const badType of ["dice", "string"]) {
    assert(
      codes(({ define }) => {
        define("spell.p", "protocol", {
          appliesTo: "capability",
          properties: {
            die: { type: "value", valueType: "dice" },
            adj: { type: "value", valueType: badType },
          },
          roll: { property: "die", adjustmentProperty: "adj", outcomes: [{ id: "ok", name: "OK" }] },
        });
      }).includes("roll.property"),
      badType,
    );
  }

  // Undeclared $property.* in protocol.onUse, protocol.roll (steps, bindings, outcomes), and protocolRef contribution.
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        onUse: { costs: { "rolemodel.context.owner.dusk.slots": reference("rolemodel.context.property.missing") } },
      });
    }).includes("property.unknown"),
  );
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        roll: {
          groups: ["base"],
          steps: [{ operation: "addDice", group: "base", count: reference("rolemodel.context.property.missing") }],
        },
      });
    }).includes("property.unknown"),
  );
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        roll: {
          groups: ["base"],
          bindings: [{ id: "hits", when: reference("rolemodel.context.property.missing") }],
        },
      });
    }).includes("property.unknown"),
  );
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        roll: {
          outcomes: [
            { id: "hit", name: "Hit", when: reference("rolemodel.context.property.missing") },
            { id: "miss", name: "Miss" },
          ],
        },
      });
    }).includes("property.unknown"),
  );
  assert(
    codes(({ define, owner }) => {
      define("spell.p", "protocol", { appliesTo: "capability" });
      owner.contributions = [
        {
          id: "c",
          protocolRef: "spell.p",
          stage: "afterOutcome",
          participation: "automatic",
          bonus: reference("rolemodel.context.property.missing"),
        },
      ];
    }).includes("property.unknown"),
  );

  // Reading a reference property as a value via $property.* emits protocol.property.
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        properties: { tag: { type: "reference", conformsTo: "spell.marker" } },
        onUse: { availability: reference("rolemodel.context.property.tag") },
      });
    }).includes("protocol.property"),
  );
  assert(
    codes(({ define }) => {
      define("spell.p", "protocol", {
        appliesTo: "capability",
        properties: { tag: { type: "reference", conformsTo: "spell.marker" } },
        roll: {
          outcomes: [
            { id: "hit", name: "Hit", when: reference("rolemodel.context.property.tag") },
            { id: "miss", name: "Miss" },
          ],
        },
      });
    }).includes("protocol.property"),
  );
});

test("After-outcome dice can drive event responses even when a miss zeroes the attack", () => {
  const { owner, row, rule, start } = operationFixture();
  rule.roll.outcomes[0].zero = true;
  owner.contributions = [{
    ...row, id: "demo.recoil", stage: "afterOutcome",
    extraDice: literal({ kind: "dice", count: 1, faces: 12 }),
  }];
  owner.on[0].condition.args = [reference("rolemodel.context.roll.extra.demo.recoil"), literal(6)];
  const stage = start().advance({}, () => 0.99).advance();
  const unselected = stage.advance();
  assert.equal(unselected.preview().propose().changes["dusk.flare.uses.current"], 0);
  const rolled = stage.advance({ [stage.choices[0].key]: true }, () => 0.49);
  assert.equal(rolled.total, 0);
  assert.equal(rolled.preview().propose().changes["dusk.flare.uses.current"], 1);
  assert.equal(unselected.preview().base.rollContext["rolemodel.context.roll.extra.demo.recoil"], undefined);
});

test("Dice-pool set updates selected dice in range and rejects invalid targets", () => {
  const base = structuredClone(mage);
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
namespace: dusk

type dusk.mage:
  grants: [Fury, Maximize, Surge]

resource Fury:
  name: Fury
  initial: empty
  maximum: 3
  dice:
    facesRef: Faces
    minimumRef: Minimum
  value Faces: { valueType: integer, default: 6 }
  value Minimum: { valueType: integer, default: 2 }

capability Maximize:
  name: Maximize
  inputs:
    pick: { type: selection, resourceRef: Fury, minimum: 1, maximum: 1 }
  changes:
    - { resourceRef: Fury, operation: set, inputId: pick, value: =Fury.Faces }

capability Surge:
  name: Surge
  inputs:
    pick: { type: selection, resourceRef: Fury, minimum: 1, maximum: 1 }
    face: { type: integer, minimum: 1, maximum: 10 }
  changes:
    - { resourceRef: Fury, operation: set, inputId: pick, value: =face }
`;
  const doc = compileModule(base, yaml);
  const roundTripped = parseRolemodel(stringifyRolemodel(doc, "yaml"), "yaml");
  assert.deepEqual(roundTripped, doc);

  doc.character.state.values["dusk.Fury.Current"] = [
    { id: "die.a", kind: "rolledDie", faces: 6, result: 2 },
    { id: "die.b", kind: "rolledDie", faces: 6, result: 4 },
  ];
  const actor = resolve(doc);
  const maxForm = resourceForm(doc, actor, "dusk.Maximize");
  const maxRes = maxForm.preview({ pick: ["die.a"] });
  assert.deepEqual(maxRes.after.values["dusk.Fury.Current"], [
    { id: "die.a", kind: "rolledDie", faces: 6, result: 6 },
    { id: "die.b", kind: "rolledDie", faces: 6, result: 4 },
  ]);

  const surgeForm = resourceForm(doc, actor, "dusk.Surge");
  assert.throws(() => surgeForm.preview({ pick: ["die.a"], face: 1 }), /allowed range/);
  assert.throws(() => surgeForm.preview({ pick: ["die.a"], face: 7 }), /allowed range/);
});

test("Resource actions support conditional emits that trigger dice-rolling event responses", () => {
  const base = structuredClone(mage);
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
namespace: dusk

event CritTaken:
  name: Critical hit taken

type dusk.mage:
  grants: [HP, Fury, TakeHit, OnCrit]

resource HP:
  name: HP
  initial: maximum
  maximum: 20

resource Fury:
  name: Fury
  initial: empty
  maximum: 3
  dice:
    facesRef: Faces
  value Faces: { valueType: integer, default: 6 }

feature OnCrit:
  name: On Crit
  on:
    - { eventRef: CritTaken, resourceRef: Fury, amount: 1 }

capability TakeHit:
  name: Take Hit
  resourceRef: HP
  inputs:
    amount: { type: integer, minimum: 1 }
    critical: { type: boolean }
  changes:
    - { resourceRef: HP, operation: subtract, value: =amount }
  emits:
    - { eventRef: CritTaken, condition: =critical }
`;
  const doc = compileModule(base, yaml);
  const roundTripped = parseRolemodel(stringifyRolemodel(doc, "yaml"), "yaml");
  assert.deepEqual(roundTripped, doc);

  const actor = resolve(doc);
  const form = resourceForm(doc, actor, "dusk.TakeHit");

  // Non-critical hit does not emit CritTaken or roll Fury.
  const normal = form.preview({ amount: 5, critical: false });
  assert.deepEqual(normal.proposal.events, []);
  assert.equal(normal.after.values["dusk.HP.Current"], 15);
  assert.deepEqual(normal.after.values["dusk.Fury.Current"], []);

  // Critical hit emits CritTaken and rolls a Fury die via decide.
  const crit = form.preview(
    { amount: 5, critical: true },
    {},
    ({ count, owner }) => {
      assert.equal(count, 1);
      assert.equal(owner, "dusk.OnCrit");
      return [{ id: "die.crit", result: 5 }];
    },
  );
  assert.deepEqual(crit.proposal.events, ["dusk.CritTaken"]);
  assert.equal(crit.after.values["dusk.HP.Current"], 15);
  assert.deepEqual(crit.after.values["dusk.Fury.Current"], [
    { id: "die.crit", kind: "rolledDie", faces: 6, result: 5 },
  ]);
});

test("repeatRoll carries the finished total through YAML, pays the new costs and expires on events", () => {
  const { start, doc, owner, row, defs } = operationFixture();
  const id = "dusk.flare";
  delete defs[id].capability.costs["dusk.flare.uses.current"];
  delete defs[id].capability.costs["dusk.slots"];
  const repeat = {
    ...row, id: "echo", name: "Echo", stage: "beforeRoll",
    repeatRoll: { outcomes: ["bright"], resetOn: ["dusk.rest"] },
    costs: { "dusk.slots": literal(1) },
  };
  owner.contributions.push(repeat);
  const initial = start();
  assert(!initial.choices.some((c) => c.repeatRoll));
  const first = initial.advance({}, () => 0.99).advance().advance({ "dusk.mage/extra": true });
  assert.equal(first.total, 8);
  const saved = applyProposal(doc, resolve(doc), first.preview().propose());
  const loaded = validate(parseRolemodel(stringifyRolemodel(saved, "yaml"), "yaml"));
  const actor = resolve(loaded);
  const next = startOperation(loaded, actor, id);
  const selected = { "dusk.mage/echo": true };
  assert.match(next.preview(selected).replacement, /Echo.*Bright.*8/);
  const copy = next.advance(selected, () => assert.fail("unexpected roll"));
  assert.equal(copy.total, 8);
  const proposal = copy.preview().propose();
  assert(proposal.events.includes("spell.success"));
  const final = applyProposal(loaded, actor, proposal);
  assert.equal(resolve(final).values["dusk.slots"], 0);
  assert(!final.character.state.storedRolls);
  const expired = applyProposal(loaded, actor, proposeEvent(loaded, actor, "dusk.rest"));
  assert(!expired.character.state.storedRolls);
  assert.throws(() => startOperation(expired, resolve(expired), id).advance(selected), /Ineligible/);
  repeat.stage = "afterRoll";
  assert.throws(start, /roll.repeat|beforeRoll/);
});
