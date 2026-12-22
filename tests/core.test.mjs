import { proposeEvent, proposeUse } from "../src/events.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { instantiate, resolve, applyProposal } from "../src/resolver.mjs";
import { compose, validate } from "../src/library.mjs";
import { exchange, RevisionConflict } from "../src/http.mjs";
import goblin from "../examples/valid/goblin-trial.rolemodel.json" with { type: "json" };
import homebrew from "../examples/valid/homebrew-trial.rolemodel.json" with { type: "json" };
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };

test("Template IDs, grants, attached equipment, retroactive training and revision pins", () => {
  const archer = instantiate(goblin, "camp.sentry");
  const second = instantiate(goblin, "camp.second");
  assert.equal(resolve(archer).values["example.attack"], 3);
  assert.equal(resolve(compose(archer, homebrew)).values["example.attack"], 3);
  const trained = compose(archer, homebrew, ["camp.training"]);
  assert.equal(resolve(trained).values["example.attack"], 5);
  delete trained.character.build.instances["camp.sentry.child1"].links;
  assert.equal(resolve(trained).values["example.attack"], 4);
  assert.equal(resolve(second).values["example.attack"], 3);
  assert.equal(
    second.character.build.instances["camp.second.child1"].links["example.wieldedBy"],
    "camp.second",
  );
  trained.rules.pins["example.goblin"] = "3.0";
  assert.throws(() => validate(trained), /requires 3.0/);
});
test("Replacement conflicts invalidate only dependent values, explicit choice resolves them", () => {
  const doc = instantiate(goblin, "camp.guard");
  const defs = doc.rules.definitions;
  const a = "camp.red",
    b = "camp.blue";
  for (const id of [a, b]) {
    defs[id] = { ...structuredClone(defs["example.aim"]), id, replaces: "example.aim" };
    doc.character.build.typeRefs.push(id);
  }
  defs[b].mechanics[0].value.value = 8;
  const pending = resolve(validate(doc));
  assert(pending.diagnostics.some((d) => d.code === "override.conflict"));
  assert.equal(pending.values["example.strength"], 2);
  assert(!("example.attack" in pending.values));
  doc.character.build.overrides = [{ targetRef: "example.aim", replacementRef: b }];
  assert.equal(resolve(validate(doc)).values["example.attack"], 10);
});
test("A feature modifies capacity, spending is proposed, events enable reuse and rest recovers slots", () => {
  const doc = structuredClone(mage);
  const defs = doc.rules.definitions["dusk.system"].definitions;
  defs["dusk.mage"].mechanics.push({
    kind: "modify",
    targetValueRef: "dusk.capacity",
    phase: "add",
    priority: 1,
    operation: "add",
    value: { kind: "literal", value: 1 },
  });
  const first = resolve(validate(doc));
  const next = applyProposal(doc, first, proposeUse(doc, first, "dusk.flare"));
  assert.equal(doc.character.state.values["dusk.slots"], 2);
  assert.equal(next.character.state.values["dusk.slots"], 1);
  const spent = resolve(next);
  assert.equal(spent.capabilities["dusk.flare"].available, false);
  const reset = applyProposal(next, spent, proposeEvent(next, spent, "dusk.combat"));
  const second = resolve(reset);
  assert.equal(second.capabilities["dusk.flare"].available, true);
  assert.equal(proposeEvent(reset, second, "dusk.rest").changes["dusk.slots"], 3);
  reset.character.state.values["dusk.slots"] = 0;
  assert.equal(resolve(reset).capabilities["dusk.flare"].available, false);
});
test("Attachments grant conformance only while attached, identical effects spend separately", () => {
  const sword = (doc) => resolve(doc, { subject: "mira.sword" });
  assert.deepEqual(sword(mage).protocols, ["dusk.rechargeable"]);
  const gem = resolve(mage, { subject: "mira.gem" });
  const copy = applyProposal(mage, gem, proposeUse(mage, gem, "dusk.spark"));
  const children = copy.character.build.instances;
  assert.equal(children["mira.gem"].state["dusk.charge"], 0);
  assert.equal(children["mira.rune"].state["dusk.charge"], 2);
  delete children["mira.gem"].links;
  delete children["mira.rune"].links;
  assert.deepEqual(sword(copy).protocols, []);
});
test("Transport validates downloads, uses conditional writes and reports conflicts", async () => {
  const url = "https://example.org/mira";
  const read = await exchange(url, {
    request: async () => Response.json(mage, { headers: { etag: '"one"' } }),
  });
  const request = async (_, opts) => {
    assert.equal(opts.method, "PUT");
    assert.equal(opts.headers["If-Match"], '"one"');
    return new Response(null, { status: 412 });
  };
  await assert.rejects(exchange(url, { ...read, request }), RevisionConflict);
  await exchange(url, {
    document: mage,
    request: async (_, opts) => {
      assert.equal(opts.headers["If-None-Match"], "*");
      return new Response(null, { status: 201 });
    },
  });
  await assert.rejects(exchange(url, { request: async () => Response.json({}) }), /Invalid/);
});

test("Explicit root pools share resource expenditure across separate instances", () => {
  const doc = structuredClone(mage);
  for (const key of ["mira.gem", "mira.rune"]) {
    const item = doc.character.build.instances[key];
    item.sharedValues = ["dusk.charge"];
    delete item.state;
  }
  doc.character.state.values["dusk.charge"] = 3;

  const result = resolve(validate(doc), { subject: "mira.rune" });
  const copy = applyProposal(doc, result, proposeUse(doc, result, "dusk.spark"));
  const gem = resolve(validate(copy), { subject: "mira.gem" });
  assert.equal(gem.values["dusk.charge"], 2);
  assert.equal(gem.capabilities["dusk.spark"].available, true);
});

test("An unsatisfied protocol supplies no defaults or equipment benefits", () => {
  const doc = instantiate(goblin, "camp.guide");
  delete doc.character.baseValues["example.strength"];
  const result = resolve(validate(doc));
  assert.deepEqual(result.protocols, []);
  assert(!result.active.includes("example.aim"));
  assert(result.diagnostics.some((d) => d.code === "contract.unsatisfied"));
});

test("Removing an attachment recalculates the target without spending preview state", () => {
  const doc = instantiate(goblin, "camp.archer");
  const before = resolve(doc);
  const after = structuredClone(doc);
  delete after.character.build.instances["camp.archer.child1"].links;
  assert.equal(resolve(after).values["example.attack"], 2);
  assert.equal(before.traces["example.attack"].at(-1).source, "example.aim");
  assert.equal(resolve(doc).values["example.attack"], 3);
});

test("Formula traces follow the evaluated branch and omit unselected inputs", async () => {
  const { evaluateFormula } = await import("../src/expressions.mjs");
  const condition = { kind: "reference", valueRef: "test.enabled" };
  const expression = {
    kind: "conditional",
    condition,
    whenTrue: {
      kind: "operator",
      operator: "multiply",
      args: [
        { kind: "literal", value: 2 },
        { kind: "reference", valueRef: "test.amount" },
      ],
    },
    whenFalse: { kind: "reference", valueRef: "test.unavailable" },
  };
  const trace = evaluateFormula(expression, (key) => {
    assert.notEqual(key, "test.unavailable");
    return key === "test.enabled" ? true : 4;
  });
  assert.equal(trace.result, 8);
  assert.equal(trace.args[0].result, true);
  assert.deepEqual(
    trace.args[1].args.map((arg) => arg.result),
    [2, 4],
  );
});

test("Supplement aliases survive composition and conflicting bindings require a choice", () => {
  const actor = instantiate(goblin, "camp.sentry");
  actor.aliases = { Attack: "example.attack" };
  const pack = { ...homebrew, aliases: { Training: "camp.training" } };
  assert.deepEqual(compose(actor, pack).aliases, { Attack: "example.attack", Training: "camp.training" });
  assert.throws(
    () => compose(actor, { ...pack, aliases: { Attack: "camp.training" } }),
    /Conflicting alias Attack/,
  );
});
