import test from "node:test";
import assert from "node:assert/strict";
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };
import { validate } from "../src/library.mjs";
import { resolve, applyProposal } from "../src/resolver.mjs";
import { proposeUse, proposeEvent, proposeAbandon } from "../src/events.mjs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";

const literal = (value) => ({ kind: "literal", value });
const cast = "dusk.flare",
  slots = "dusk.slots",
  uses = "dusk.flare.uses.current";
const defs = (doc) => doc.rules.definitions["dusk.system"].definitions;
function fixture(policy = {}, timing = "completion") {
  const doc = structuredClone(mage);
  const d = defs(doc);
  d["dusk.cast"].onUse = {
    activationCost: { resourceRef: "dusk.magic", amount: literal(1) },
    continuation: { interruptedBy: ["dusk.combat"], ...policy },
  };
  d[cast].capability = {
    activation: "dusk.cast",
    activationCost: literal(3),
    costTiming: timing,
    costs: { [uses]: literal(1) },
  };
  return validate(doc);
}
function use(doc, options, id = cast) {
  const actor = resolve(doc);
  return applyProposal(doc, actor, proposeUse(doc, actor, id, options));
}
function event(doc, id) {
  const actor = resolve(doc);
  return applyProposal(doc, actor, proposeEvent(doc, actor, id));
}
const progress = (doc) => doc.character.state.activities?.[0];
const left = (doc, id = slots) => resolve(doc).resources[id].current;

test("Maximum payment commits only progress, survives YAML, resumes once and charges on completion", () => {
  const start = fixture();
  const partial = use(start);
  assert.equal(left(start), 2);
  assert.equal(left(partial), 0);
  assert.equal(left(partial, uses), 1);
  assert.equal(progress(partial).paid, 2);
  assert.equal(resolve(partial).capabilities[cast].available, false);
  const loaded = parseRolemodel(stringifyRolemodel(partial, "yaml"), "yaml");
  const complete = use(event(loaded, "dusk.rest"));
  assert.equal(left(complete), 1);
  assert.equal(left(complete, uses), 0);
  assert.equal(progress(complete), undefined);
  assert.throws(() => use(complete), /Unavailable/);
  assert.throws(() => use(start, { amount: 1 }), /Unavailable|payment/);
});

test("Choice permits smaller installments, with bounded payments and explicit abandonment", () => {
  const doc = fixture({ payment: "playerChoice" });
  for (const amount of [0, 1.5, 3]) assert.throws(() => use(doc, { amount }), /Unavailable|payment/);
  const work = use(doc, { amount: 1 });
  assert.equal(progress(work).paid, 1);
  assert.equal(left(work), 1);
  const actor = resolve(work);
  const cancelled = applyProposal(work, actor, proposeAbandon(work, actor, progress(work)));
  assert.equal(progress(cancelled), undefined);
  assert.equal(left(cancelled), 1);
  assert.equal(left(cancelled, uses), 1);
});

test("Cancel, pause and refund differ. Upfront expenses are never charged twice", () => {
  for (const interruption of ["cancel", "pause", "refund"]) {
    const doc = fixture({ interruption }, "upfront");
    const d = defs(doc);
    d["dusk.cast"].onUse.continuation.interruptedBy = ["dusk.break"];
    d["dusk.break"] = { ...d["dusk.rest"], id: "dusk.break" };
    d["dusk.mage"].mechanics.push({ kind: "grant", definitionRef: "dusk.break" });
    const partial = use(validate(doc));
    assert.equal(left(partial, uses), 0);
    const after = event(partial, "dusk.break");
    assert.equal(left(after), interruption === "refund" ? 2 : 0);
    assert.equal(left(after, uses), interruption === "refund" ? 1 : 0);
    if (interruption === "pause") {
      assert.equal(progress(after).paused, true);
      const done = use(event(after, "dusk.rest"));
      assert.equal(left(done, uses), 0);
      assert.equal(progress(done), undefined);
    } else assert.equal(progress(after), undefined);
  }
});

test("Fixed pricing preserves the quote, dynamic pricing credits all invested actions", () => {
  for (const pricing of ["fixed", "dynamic"]) {
    const doc = fixture({ pricing });
    const ready = event(use(doc), "dusk.rest");
    defs(ready)[cast].capability.activationCost = literal(2);
    const done = use(ready);
    assert.equal(left(done), pricing === "fixed" ? 1 : 2);
    assert.equal(progress(done), undefined);
  }
});

test("Included child costs are scoped, steps see earlier payments and failures leave no writes", () => {
  for (const accounting of ["individual", "collective", "exempt"]) {
    const doc = fixture();
    const d = defs(doc);
    d[cast].capability = {
      activation: "dusk.cast",
      activationCost: literal(2),
      subActions: [
        { actionRef: "dusk.hit", count: 2, activationCost: "included", counterRef: "dusk.magic", accounting },
      ],
    };
    d["dusk.hit"] = {
      id: "dusk.hit",
      kind: "capability",
      name: "Hit",
      automation: { coverage: "complete" },
      capability: { activation: "dusk.cast", gains: { [slots]: literal(1) } },
    };
    d["dusk.mage"].mechanics.push({ kind: "grant", definitionRef: "dusk.hit" });
    const done = use(validate(doc));
    assert.equal(left(done), { individual: 2, collective: 1, exempt: 0 }[accounting]);
    d["dusk.hit"].capability.costs = { [uses]: literal(1) };
    assert.throws(() => use(doc), /eligible/);
    assert.equal(left(doc, uses), 1);
    assert.equal(left(doc), 2);
  }
});

test("An inherited policy determines which other paid and free actions may interleave", () => {
  for (const [sequential, allowFreeActivations] of [
    [false, true],
    [true, true],
    [true, false],
  ]) {
    const doc = fixture({ sequential, allowFreeActivations, payment: "playerChoice" });
    const d = defs(doc);
    d["dusk.invoke"].conformsTo = ["dusk.cast"];
    d[cast].capability.activation = "dusk.invoke";
    for (const [id, amount] of [
      ["dusk.free", 0],
      ["dusk.paid", 1],
    ]) {
      d[id] = {
        id,
        kind: "capability",
        name: id,
        automation: { coverage: "complete" },
        capability: { activation: "dusk.cast", activationCost: literal(amount) },
      };
      d["dusk.mage"].mechanics.push({ kind: "grant", definitionRef: id });
    }
    const work = use(validate(doc), { amount: 1 });
    const caps = resolve(work).capabilities;
    assert.equal(caps["dusk.free"].available, allowFreeActivations);
    assert.equal(caps["dusk.paid"].available, !sequential);
    assert.equal(caps[cast].available, true);
    if (!sequential) assert.equal(progress(use(work, {}, "dusk.paid")).paid, 1);
  }
});

test("A conditional child skips an absent grant, never an unaffordable granted use", () => {
  const doc = fixture();
  const d = defs(doc);
  d[cast].capability = {
    activation: "dusk.cast",
    subActions: [{ actionRef: "dusk.check", ifGranted: true }],
  };
  d["dusk.check"] = {
    id: "dusk.check",
    kind: "capability",
    name: "Check",
    automation: { coverage: "complete" },
    capability: { activation: "dusk.cast", activationCost: literal(2) },
  };
  assert.equal(left(use(validate(doc))), 1);
  d["dusk.mage"].mechanics.push({ kind: "grant", definitionRef: "dusk.check" });
  assert.throws(() => use(validate(doc)), /No eligible sub-action/);
  assert.equal(left(doc), 2);
});

test("Event offers validate sources, optionality and sub-action targets", () => {
  const doc = fixture();
  const response = { eventRef: "dusk.rest", offer: { actionRef: cast, activationCost: "included" } };
  defs(doc)["dusk.mage"].on = [response];
  validate(doc);
  response.grantSourceRef = cast;
  assert.throws(() => validate(doc), /only filter sources on grant completion/);
  delete response.grantSourceRef;
  response.offer.optional = false;
  assert.throws(() => validate(doc), /cannot require an offered action/);
  delete response.offer.optional;
  response.offer.actionRef = "dusk.unknown";
  assert.throws(() => validate(doc), /dusk.unknown/);
});
