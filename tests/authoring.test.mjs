import { test } from "node:test";
import assert from "node:assert/strict";
import { compileDefinitions, compileModule } from "../src/authoring.mjs";
import { parseExpression } from "../src/author-expression.mjs";
import { evaluate } from "../src/expressions.mjs";
import { readFileSync } from "node:fs";
import { resolve, applyProposal } from "../src/resolver.mjs";
import { proposeUse } from "../src/events.mjs";
import { resourceForm } from "../src/resource-actions.mjs";
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };

test("YAML grants work on systems, types, features, equipment and effects without wrapper features", () => {
  const original = structuredClone(mage);
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
aliases:
  Mage: dusk.mage
  Echo: dusk.echo
  Bound: rolemodel.context.linked.dusk.boundTo
system dusk.system:
  grants: [dusk.signal]
type Mage:
  grants: [Echo, dusk.training]
feature dusk.training:
  grants: [dusk.practice]
equipment dusk.sword:
  grants:
    - definitionRef: dusk.parry
      condition: =Bound
effect dusk.rune:
  grants: [dusk.glow]
capability Echo:
  name: Echo
  availability: =dusk.will > 0
capability dusk.signal: {}
capability dusk.practice: {}
capability dusk.parry: {}
capability dusk.glow: {}
`;
  const doc = compileModule(mage, yaml);
  assert.deepEqual(mage, original);
  const hero = resolve(doc);
  for (const name of ["echo", "signal", "practice", "flare"]) assert(hero.capabilities["dusk." + name]);
  assert(hero.instances["mira.rune"].capabilities["dusk.glow"]);
  assert(!hero.instances["mira.sword"].capabilities["dusk.parry"]);
  doc.character.build.instances["mira.sword"].links = { "dusk.boundTo": doc.document.id };
  assert(resolve(doc).instances["mira.sword"].capabilities["dusk.parry"]);
  assert.deepEqual(compileModule(doc, yaml), doc);
});

test("formulas respect precedence, associativity, grouping and data-only evaluation", () => {
  const calc = (s) =>
    evaluate(
      parseExpression(s, (x) => x),
      (key) => ({ a: 2, b: 3, dice: [2, 4] })[key],
    );
  assert.equal(calc("count(dice) * max(0, a + b)"), 10);
  assert.equal(calc("12 - 6 / 3 - 1"), 9);
  assert.equal(calc("-(a + b) * 2"), -10);
  assert.equal(calc("a >= 2 && !false || b == 1"), true);
  assert.equal(calc('contains(list("alpha", "beta"), "beta")'), true);
  for (const bad of ["1 +", "1 2", "sum(1,2)", "count()", "(a", "foo(1)", "a; b", "a[0]", "a.b()", "1 ** 2"])
    assert.throws(() => calc(bad), undefined, bad);
});

test("reject ambiguous bindings, invalid references, duplicate YAML and invalid compiled contracts", () => {
  const compile = (text) => compileDefinitions("activation: dusk.invoke\ncapability dusk.echo:\n" + text);
  assert.throws(() => compile("  name: A\n  name: B"), /unique/);
  assert.throws(() => compile("  availability: =Typo + 1"), /Unknown reference Typo/);
  assert.throws(
    () =>
      compile(
        "  contributions:\n    - {id: c, actionRef: dusk.take, stage: reduce, participation: optional, useRef: self, value: =use.outputs.typo}",
      ),
    /Unknown output/,
  );
  assert.throws(
    () => compile("  trigger: {actionRef: dusk.take, stage: reduce, value: =1}"),
    /Trigger must be descriptive text/,
  );
  assert.throws(
    () =>
      compile(
        "  changes:\n    - {operation: clear, resourceRef: dusk.one}\n    - {operation: clear, resourceRef: dusk.two}",
      ),
    /Specify resourceRef/,
  );
  assert.throws(() => compile("  name: A\ntype dusk.echo: {}"), /Duplicate declaration/);
  assert.throws(() => compileModule(mage, "type dusk.mage:\n  grants: [dusk.missing]"), /dusk.missing/);
  assert.throws(() => compileModule(mage, "type dusk.mage:\n  typo: true"), /Invalid Rolemodel/);
  assert.throws(() => compileModule(mage, "feature dusk.mage: {}"), /change kind/);
  assert.throws(() => compileDefinitions("option dusk.pick: {}"), /Invalid declaration/);
});

test("Channel restores a spent slot and disables itself at capacity", () => {
  const source = readFileSync(new URL("../examples/yaml/channel.yaml", import.meta.url), "utf8");
  const doc = compileModule(mage, source);
  const before = resolve(doc);
  assert.equal(before.capabilities["dusk.channel"].available, false);
  const cast = applyProposal(doc, before, proposeUse(doc, before, "dusk.flare"));
  const actor = resolve(cast);
  assert.equal(actor.values["dusk.slots"], 1);
  const action = resourceForm(cast, actor, "dusk.channel");
  const restored = action.preview({ amount: 1 }).after;
  assert.equal(restored.values["dusk.slots"], 2);
  assert.equal(restored.capabilities["dusk.channel"].available, false);
});

test("JSON modules retain document and definition aliases across subsequent edits", () => {
  const doc = compileModule(
    mage,
    JSON.stringify({
      sourceRef: "dusk.source",
      aliases: { Echo: "dusk.echo", Stat: "dusk.capacity", Mage: "dusk.mage" },
      "type Mage": { grants: ["Echo"] },
      "capability Echo": {
        aliases: { Stat: "dusk.will" },
        activation: "dusk.invoke",
        availability: "=Stat > 0",
      },
    }),
  );
  assert.equal(doc.aliases.Stat, "dusk.capacity");
  const edited = compileModule(doc, "capability Echo:\n  availability: =Stat > 1");
  assert.equal(edited.rules.definitions["dusk.echo"].aliases.Stat, "dusk.will");
  assert.equal(edited.rules.definitions["dusk.echo"].capability.availability.args[0].valueRef, "dusk.will");
  assert(resolve(edited).capabilities["dusk.echo"].available);
});

test("YAML modify and confer shorthand and components total compile idempotently", () => {
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
aliases:
  Mage: dusk.mage
  Will: dusk.will
  Slots: dusk.slots
protocol dusk.arcane:
  appliesTo: capability
  properties:
    power: { type: value, valueType: integer }
value dusk.powerVal:
  valueType: integer
  default: 1
feature dusk.boost:
  modify:
    - targetValueRef: Will
      phase: add
      operation: add
      priority: 10
      value: 2
      condition: =dusk.powerVal > 0
    - protocolRef: dusk.arcane
      property: power
      phase: add
      operation: add
      priority: 10
      value: 1
  confer:
    - targetKind: capability
      matchProtocolRef: dusk.arcane
      protocolRef: dusk.arcane
      propertyRefs: { power: dusk.powerVal }
      condition: =dusk.powerVal > 0
capability dusk.absorb:
  inputs:
    incoming:
      type: components
      options: [Arcane]
  changes:
    - resourceRef: dusk.magic
      operation: subtract
      value: =total
  outputs:
    taken: =total
type Mage:
  grants: [dusk.boost, dusk.absorb]
`;
  const doc = compileModule(mage, yaml);
  const boost = doc.rules.definitions["dusk.boost"];
  assert.equal(boost.mechanics.length, 3);
  assert.deepEqual(boost.mechanics[0].kind, "modify");
  assert.deepEqual(boost.mechanics[2].kind, "confer");
  assert.deepEqual(boost.mechanics[2].propertyRefs, { power: "dusk.powerVal" });
  assert.equal(
    doc.rules.definitions["dusk.absorb"].capability.resourceAction.outputs.taken.valueRef,
    "rolemodel.context.operation.total",
  );
  assert.equal(resolve(doc).values["dusk.will"], 4);
  assert.deepEqual(compileModule(doc, yaml), doc);
});
