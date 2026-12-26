import { test } from "node:test";
import assert from "node:assert/strict";
import { compileDefinitions, compileModule } from "../src/authoring.mjs";
import { formatExpression, parseExpression, readFormula } from "../src/author-expression.mjs";
import { mapDocument } from "../src/formula-fields.mjs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import { CompilationError } from "../src/diagnostics.mjs";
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
        "  contributions:\n    - {id: c, actionRef: dusk.take, stage: reduce, participation: optional, useRef: self, value: =$use.outputs.typo}",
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
  assert.equal(before.capabilities["dusk.Channel"].available, false);
  const cast = applyProposal(doc, before, proposeUse(doc, before, "dusk.flare"));
  const actor = resolve(cast);
  assert.equal(actor.values["dusk.slots"], 1);
  const action = resourceForm(cast, actor, "dusk.Channel");
  const restored = action.preview({ amount: 1 }).after;
  assert.equal(restored.values["dusk.slots"], 2);
  assert.equal(restored.capabilities["dusk.Channel"].available, false);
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
      value: =$total
  outputs:
    taken: =$total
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

test("abs operator evaluates and round-trips through formula formatting", () => {
  const node = readFormula("=abs(a - b)", (name) => name);
  assert.deepEqual(node, {
    kind: "operator",
    operator: "abs",
    args: [
      {
        kind: "operator",
        operator: "subtract",
        args: [
          { kind: "reference", valueRef: "a" },
          { kind: "reference", valueRef: "b" },
        ],
      },
    ],
  });
  assert.equal(evaluate(node, (key) => ({ a: 2, b: 7 })[key]), 5);
  assert.equal(evaluate(node, (key) => ({ a: 7, b: 2 })[key]), 5);
  assert.equal(formatExpression(node), "abs(a - b)");
});

test("$ context prefixes expand and compact losslessly without colliding with definitions", () => {
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
aliases:
  Slots: dusk.slots
  Bound: rolemodel.context.linked.dusk.boundTo
value dusk.die:
  valueType: dice
  default: { kind: dice, count: 1, faces: 6 }
value dusk.dc:
  valueType: integer
  default: 4
value property.dc:
  valueType: integer
  default: 9
protocol dusk.checkProto:
  appliesTo: capability
  properties:
    dc: { type: value, valueType: integer }
    die: { type: value, valueType: dice }
    limit: { type: value, valueType: integer }
  onUse:
    costs:
      $owner.Slots: =$property.limit
  roll:
    property: die
    groups: [base]
    steps:
      - { operation: addDice, group: base, count: =abs($roll.adjustment) }
      - { operation: drop, group: base, orderBy: result, count: "=max(0, $roll.adjustment)" }
      - { operation: drop, group: base, orderBy: result, descending: true, count: "=max(0, -$roll.adjustment)" }
    bindings:
      - { id: primary, where: { group: base, kept: true }, orderBy: position, count: 1 }
    outcomes:
      - { id: hit, name: Hit, when: =$roll.primary.result >= $property.dc && property.dc > 0 }
      - { id: miss, name: Miss }
capability dusk.castSpell:
  conformsTo: [dusk.checkProto]
  dc: dusk.dc
  die: dusk.die
  limit: dusk.dc
  availability: =$property.dc > 0 && $characterLevel >= 1 && $attached && Bound && $progressionLevel.dusk.track >= 0
  costs:
    $owner.Slots: =$property.dc
  contributions:
    - id: boost
      actionRef: dusk.castSpell
      stage: afterOutcome
      participation: optional
      condition: '=$roll.outcome == "hit" && $owner.Slots > 0'
      bonus: =$property.dc + $roll.primary.result
capability dusk.take:
  inputs:
    incoming: { type: components, options: [Fire] }
  stages:
    - { id: reduce, scope: total }
  changes:
    - { resourceRef: dusk.magic, operation: subtract, value: =$total }
  outputs:
    left: =$total
capability dusk.ward:
  resourceRef: dusk.magic
  changes:
    - { resourceRef: dusk.magic, operation: subtract, value: 1 }
  outputs:
    damageReduction: 1
  contributions:
    - id: shield
      actionRef: dusk.take
      stage: reduce
      participation: optional
      input: { id: amount, type: integer, name: Amount, minimum: 0 }
      when: '=$item.type == "Fire"'
      value: =$operation.value - amount
    - id: wardUse
      actionRef: dusk.take
      stage: reduce
      participation: optional
      useRef: self
      value: =$operation.value - $use.outputs.damageReduction
`;
  const doc = compileModule(mage, yaml);
  const proto = doc.rules.definitions["dusk.checkProto"];
  assert.equal(proto.onUse.costs["rolemodel.context.owner.dusk.slots"].valueRef, "rolemodel.context.property.limit");
  assert.equal(proto.roll.steps[0].count.operator, "abs");
  assert.equal(proto.roll.steps[0].count.args[0].valueRef, "rolemodel.context.roll.adjustment");
  assert.equal(proto.roll.outcomes[0].when.args[0].args[0].valueRef, "rolemodel.context.roll.primary.result");
  // $property.dc always resolves to runtime context; bare property.dc resolves to the definition.
  assert.equal(proto.roll.outcomes[0].when.args[0].args[1].valueRef, "rolemodel.context.property.dc");
  assert.equal(proto.roll.outcomes[0].when.args[1].args[0].valueRef, "property.dc");

  const cast = doc.rules.definitions["dusk.castSpell"];
  assert.equal(cast.capability.roll, undefined);
  assert.equal(cast.capability.costs["rolemodel.context.owner.dusk.slots"].valueRef, "rolemodel.context.property.dc");
  assert.equal(cast.contributions[0].condition.args[0].args[0].valueRef, "rolemodel.context.roll.outcome");
  assert.equal(cast.contributions[0].bonus.args[1].valueRef, "rolemodel.context.roll.primary.result");
  assert.equal(
    cast.capability.availability.args[0].args[0].args[0].args[1].args[0].valueRef,
    "rolemodel.context.characterLevel",
  );
  assert.equal(cast.capability.availability.args[0].args[0].args[1].valueRef, "rolemodel.context.attached");
  assert.equal(cast.capability.availability.args[0].args[1].valueRef, "rolemodel.context.linked.dusk.boundTo");
  assert.equal(
    cast.capability.availability.args[1].args[0].valueRef,
    "rolemodel.context.progressionLevel.dusk.track",
  );
  const take = doc.rules.definitions["dusk.take"];
  assert.equal(take.capability.resourceAction.changes[0].value.valueRef, "rolemodel.context.operation.total");
  assert.equal(take.capability.resourceAction.outputs.left.valueRef, "rolemodel.context.operation.total");
  const ward = doc.rules.definitions["dusk.ward"];
  assert.equal(ward.contributions[0].when.args[0].valueRef, "rolemodel.context.item.type");
  assert.equal(ward.contributions[0].value.args[0].valueRef, "rolemodel.context.operation.value");
  assert.equal(ward.contributions[0].value.args[1].valueRef, "rolemodel.context.operation.selection");
  assert.equal(ward.contributions[1].value.args[1].valueRef, "rolemodel.context.use.outputs.damageReduction");

  const compact = mapDocument(doc, true);
  const cProto = compact.rules.definitions["dusk.checkProto"];
  assert.equal(cProto.onUse.costs["$owner.Slots"], "=$property.limit");
  assert.equal(cProto.roll.steps[0].count, "=abs($roll.adjustment)");
  assert.equal(
    cProto.roll.outcomes[0].when,
    "=$roll.primary.result >= $property.dc && property.dc > 0",
  );
  const cCast = compact.rules.definitions["dusk.castSpell"];
  assert.equal(cCast.capability.costs["$owner.Slots"], "=$property.dc");
  assert.equal(
    cCast.contributions[0].condition,
    '=$roll.outcome == "hit" && $owner.Slots > 0',
  );
  assert.equal(cCast.contributions[0].bonus, "=$property.dc + $roll.primary.result");
  // Explicit alias pointing to rolemodel.context.* is preserved on export.
  assert.equal(
    cCast.capability.availability,
    "=$property.dc > 0 && $characterLevel >= 1 && $attached && Bound && $progressionLevel.dusk.track >= 0",
  );
  const cTake = compact.rules.definitions["dusk.take"];
  assert.equal(cTake.capability.resourceAction.changes[0].value, "=$total");
  const cWard = compact.rules.definitions["dusk.ward"];
  assert.equal(cWard.contributions[0].when, '=$item.type == "Fire"');
  assert.equal(cWard.contributions[0].value, "=$operation.value - amount");
  assert.equal(cWard.contributions[1].value, "=$operation.value - $use.outputs.damageReduction");

  // Inherited roll capability round-trips cleanly without capability.roll, and roll: true is rejected.
  const yamlText = stringifyRolemodel(doc, "yaml");
  const roundTripped = parseRolemodel(yamlText, "yaml");
  assert.equal(roundTripped.rules.definitions["dusk.castSpell"].capability.roll, undefined);
  assert.deepEqual(roundTripped.rules.definitions["dusk.castSpell"].conformsTo, ["dusk.checkProto"]);
  assert.equal(
    parseRolemodel(stringifyRolemodel(doc, "json"), "json").rules.definitions["dusk.castSpell"].capability.roll,
    undefined,
  );
  assert.throws(() =>
    compileModule(
      mage,
      `sourceRef: dusk.source\nactivation: dusk.invoke\ncapability dusk.badRoll:\n  roll: true\n`,
    ),
  );
  assert.throws(() =>
    parseRolemodel(
      yamlText.replace("  limit: dusk.dc\n", "  limit: dusk.dc\n  roll: true\n"),
      "yaml",
    ),
  );

  // Invalid $ context references and $ in function-call position fail cleanly.
  for (const expr of [
    "=$rol.total",
    "=$owner",
    "=$characterLevel.foo",
    "=$owner.UnknownAlias",
    "=$total",
  ]) {
    assert.throws(
      () => compileModule(mage, `sourceRef: dusk.source\nactivation: dusk.invoke\ncapability dusk.bad:\n  availability: ${expr}\n`),
      (err) => err instanceof CompilationError && err.diagnostics.some((d) => d.code === "reference.unknown"),
      expr,
    );
  }
  assert.throws(
    () => compileModule(mage, "sourceRef: dusk.source\nactivation: dusk.invoke\ncapability dusk.bad:\n  availability: =$roll(1)\n"),
    (err) => err instanceof CompilationError && err.diagnostics.some((d) => d.code === "formula.syntax"),
  );
});

test("checkSelfOutputs rejects $use.outputs.* inside contribution.check fields", () => {
  for (const snippet of [
    "dice: =$use.outputs.bad",
    "properties: { dc: =$use.outputs.bad }",
    "groups: [base]\n        steps: [{ operation: addDice, group: base, count: =$use.outputs.bad }]",
    "groups: [base]\n        steps: [{ operation: addDice, group: base, count: 1, condition: =$use.outputs.bad }]",
    "groups: [base]\n        bindings: [{ id: hits, when: =$use.outputs.bad }]",
    "outcomes: [{ id: ok, name: OK, when: =$use.outputs.bad }, { id: no, name: No }]",
  ]) {
    const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
value dusk.die: { valueType: dice, default: { kind: dice, count: 1, faces: 6 } }
capability dusk.selfUse:
  resourceRef: dusk.mana
  changes: []
  outputs: { good: 1 }
  contributions:
    - id: chk
      actionRef: dusk.flare
      stage: beforeRoll
      participation: automatic
      useRef: self
      check:
        ${snippet}
`;
    assert.throws(
      () => compileModule(mage, yaml),
      (err) => err instanceof CompilationError && err.diagnostics.some((d) => d.code === "contribution.output"),
    );
  }
});

test("YAML keep, step.condition, and variable-size binding.when compile and round-trip cleanly", () => {
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
value dusk.poolDice:
  valueType: dice
  default: { kind: dice, count: 4, faces: 6 }
value dusk.target:
  valueType: integer
  default: 5
protocol dusk.successPool:
  appliesTo: capability
  properties:
    target: { type: value, valueType: integer }
  roll:
    groups: [pool]
    steps:
      - operation: addDice
        group: pool
        count: 1
        condition: =$roll.adjustment > 0
      - operation: keep
        group: pool
        orderBy: result
        descending: true
        count: 3
        condition: =$roll.adjustment >= 0
    bindings:
      - id: hits
        when: "=$item.kept && $item.result >= $property.target"
    outcomes:
      - id: success
        name: Success
        when: "=count($roll.hits.results) > 0"
      - id: failure
        name: Failure
capability dusk.testPool:
  conformsTo: [dusk.successPool]
  propertyRefs:
    pool: dusk.poolDice
    target: dusk.target
  roll:
    property: pool
`;
  const doc = compileModule(mage, yaml);
  const proto = doc.rules.definitions["dusk.successPool"];
  assert.equal(proto.roll.steps[1].operation, "keep");
  assert.deepEqual(proto.roll.steps[1].condition, {
    kind: "operator",
    operator: "greaterThanOrEqual",
    args: [
      { kind: "reference", valueRef: "rolemodel.context.roll.adjustment" },
      { kind: "literal", value: 0 },
    ],
  });
  assert.equal(proto.roll.bindings[0].count, undefined);
  assert.equal(proto.roll.bindings[0].when.operator, "and");

  const exported = stringifyRolemodel(doc, "yaml");
  assert(exported.includes("operation: keep"));
  assert(exported.includes("$item.kept && $item.result >= $property.target"));
  assert(exported.includes("count($roll.hits.results) > 0"));
  assert.deepEqual(parseRolemodel(exported, "yaml"), doc);
});

test("Dice literals and lookup() shorthand parse, format, round-trip, and reject invalid syntax", () => {
  // Dice literals
  assert.deepEqual(readFormula("=0d6"), { kind: "literal", value: { kind: "dice", count: 0, faces: 6 } });
  assert.deepEqual(readFormula("=1d20"), { kind: "literal", value: { kind: "dice", count: 1, faces: 20 } });
  assert.deepEqual(readFormula('=1d10["Slashing"]'), {
    kind: "literal",
    value: { kind: "dice", count: 1, faces: 10, label: "Slashing" },
  });
  assert.deepEqual(readFormula('=1d6["Sneak Attack"]'), {
    kind: "literal",
    value: { kind: "dice", count: 1, faces: 6, label: "Sneak Attack" },
  });
  assert.equal(formatExpression(readFormula("=2d4")), "2d4");
  assert.equal(formatExpression(readFormula('=1d10["Slashing"]')), '1d10["Slashing"]');
  // Dice literal with modifier stays undefined so compact() keeps structured object losslessly.
  assert.equal(formatExpression({ kind: "literal", value: { kind: "dice", count: 1, faces: 6, modifier: 2 } }), undefined);
  // Bare d20 stays a reference identifier, not a die literal.
  assert.deepEqual(readFormula("=d20", (name) => "alias." + name), { kind: "reference", valueRef: "alias.d20" });
  // Nested in list() and addDiceModifier().
  const nestedDie = readFormula('=list(addDiceModifier(1d20, dusk.will))');
  assert.equal(formatExpression(nestedDie), "list(addDiceModifier(1d20, dusk.will))");
  // Invalid dice literals fail with formula.syntax.
  for (const bad of ["=1d1", "=1d0", "=1d6[Slashing]", '=1d6["Slashing"']) {
    assert.throws(
      () => readFormula(bad),
      (err) => err.issue?.code === "formula.syntax",
      bad,
    );
  }

  // lookup(...) shorthand
  const noDefault = readFormula('=lookup(mode, "A": 1, "B": 2)');
  assert.deepEqual(noDefault, {
    kind: "lookup",
    input: { kind: "reference", valueRef: "mode" },
    cases: { A: { kind: "literal", value: 1 }, B: { kind: "literal", value: 2 } },
  });
  assert.equal(formatExpression(noDefault), 'lookup(mode, "A": 1, "B": 2)');
  assert.equal(
    formatExpression(readFormula('=lookup(mode, "A": 1, "B": 2, 0)')),
    'lookup(mode, "A": 1, "B": 2, 0)',
  );
  // Trailing default starting with a string literal (or expression starting with string literal).
  const strDefault = readFormula('=lookup(mode, "A": "One", "None")');
  assert.deepEqual(strDefault.default, { kind: "literal", value: "None" });
  assert.equal(formatExpression(strDefault), 'lookup(mode, "A": "One", "None")');
  const exprDefault = readFormula('=lookup(mode, "A": true, "B" == mode)');
  assert.equal(exprDefault.default.operator, "equal");
  assert.equal(formatExpression(exprDefault), 'lookup(mode, "A": true, "B" == mode)');
  // Special keys including __proto__ and "=text".
  const special = readFormula('=lookup(mode, "=text": 1, "__proto__": 2)');
  assert(Object.hasOwn(special.cases, "__proto__"));
  assert.equal(Object.getOwnPropertyDescriptor(special.cases, "__proto__").value.value, 2);
  assert.equal(special.cases["=text"].value, 1);
  assert.equal(formatExpression(special), 'lookup(mode, "=text": 1, "__proto__": 2)');
  // Nested inside +, list(addDiceModifier(...)), and nested lookup(...).
  const combo = readFormula(
    '=10 + lookup(mode, "A": lookup(sub, "X": 1, 2), "B": 3)',
  );
  assert.equal(formatExpression(combo), '10 + lookup(mode, "A": lookup(sub, "X": 1, 2), "B": 3)');
  const diceCombo = readFormula('=list(addDiceModifier(1d20, lookup(mode, "A": dusk.will, 0)))');
  assert.equal(formatExpression(diceCombo), 'list(addDiceModifier(1d20, lookup(mode, "A": dusk.will, 0)))');

  // Invalid lookup(...) syntax fails with formula.syntax.
  for (const bad of [
    "=lookup()",
    "=lookup(x)",
    "=lookup(x, 0)",
    '=lookup(x, "A": 1, "A": 2)',
    '=lookup(x, "A": 1, 0, "B": 2)',
    "=lookup(x, A: 1)",
  ]) {
    assert.throws(
      () => readFormula(bad),
      (err) => err.issue?.code === "formula.syntax",
      bad,
    );
  }

  // YAML and JSON round-trip with dice literal, modifier-bearing die, and lookup().
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
value dusk.modDie:
  valueType: dice
  default: { kind: dice, count: 1, faces: 6 }
value dusk.out:
  valueType: list
value dusk.pick:
  valueType: integer
type dusk.holder:
  derive:
    dusk.out: '=list(addDiceModifier(1d10["Slashing"], lookup(dusk.will, "2": 1, 0)))'
    dusk.pick:
      kind: literal
      value: { kind: dice, count: 1, faces: 6, modifier: 2 }
`;
  const doc = compileModule(mage, yaml.replace("value dusk.pick:\n  valueType: integer", "value dusk.pick:\n  valueType: dice"));
  const outYaml = stringifyRolemodel(doc, "yaml");
  assert(outYaml.includes('list(addDiceModifier(1d10["Slashing"], lookup(dusk.will, "2": 1, 0)))'), outYaml);
  assert(outYaml.includes("modifier: 2"), outYaml);
  assert.deepEqual(parseRolemodel(outYaml, "yaml"), doc);
  const outJson = stringifyRolemodel(doc, "json");
  assert(outJson.includes('1d10[\\"Slashing\\"]'), outJson);
  assert(outJson.includes('"modifier": 2'), outJson);
  assert.deepEqual(parseRolemodel(outJson, "json"), doc);
});

test("Resource authoring shorthand synthesizes nested Current/Maximum, resetsOn, and validates conflicts", () => {
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
event dusk.ev.turn: { name: Turn }
event dusk.ev.rest: { name: Rest }
value dusk.faces: { valueType: integer, default: 6 }
value dusk.minDie: { valueType: integer, default: 1 }
protocol dusk.atk: { appliesTo: capability }
feature dusk.trick:
  grants: [Uses]
  contributions:
    - id: bonus
      protocolRef: dusk.atk
      stage: afterOutcome
      participation: automatic
      costs:
        $owner.Uses.Current: 1
      condition: =$owner.Uses.Current > 0
      bonus: 2
  definitions:
    resource Uses:
      name: Trick uses
      initial: maximum
      maximum: 1
      display: inline
      resetsOn: [dusk.ev.turn, dusk.ev.rest]
resource dusk.uncapped:
  name: Uncapped
  initial: empty
resource dusk.tags:
  name: Tags
  valueType: set
  initial: empty
resource dusk.cappedElsewhere:
  name: Capped Elsewhere
  initial: empty
  maximum: true
resource dusk.dicePool:
  name: Fury
  initial: empty
  maximum: true
  display: primary
  dice: { facesRef: dusk.faces, minimumRef: dusk.minDie }
  definitions:
    value Current:
      name: Held Fury Dice
      valueType: list
      presentation: { hidden: true }
`;
  const doc = compileModule(mage, yaml);
  const trick = doc.rules.definitions["dusk.trick"];
  const uses = trick.definitions["dusk.trick.Uses"];
  assert.equal(uses.resource.currentValueRef, "dusk.trick.Uses.Current");
  assert.equal(uses.resource.maximumValueRef, "dusk.trick.Uses.Maximum");
  assert.equal(uses.definitions["dusk.trick.Uses.Current"].valueType, "integer");
  assert.equal(uses.definitions["dusk.trick.Uses.Maximum"].name, "Maximum Trick uses");
  assert.deepEqual(uses.mechanics, [
    { kind: "derive", valueRef: "dusk.trick.Uses.Maximum", expression: { kind: "literal", value: 1 } },
  ]);
  assert.deepEqual(uses.on, [
    { eventRef: "dusk.ev.turn", resourceRef: "dusk.trick.Uses" },
    { eventRef: "dusk.ev.rest", resourceRef: "dusk.trick.Uses" },
  ]);
  assert.equal(
    trick.contributions[0].costs["rolemodel.context.owner.dusk.trick.Uses.Current"].value,
    1,
  );
  assert.equal(doc.rules.definitions["dusk.uncapped"].resource.maximumValueRef, undefined);
  assert.equal(
    doc.rules.definitions["dusk.tags"].definitions["dusk.tags.Current"].valueType,
    "set",
  );
  assert.equal(
    doc.rules.definitions["dusk.cappedElsewhere"].resource.maximumValueRef,
    "dusk.cappedElsewhere.Maximum",
  );
  assert.equal(doc.rules.definitions["dusk.cappedElsewhere"].mechanics, undefined);
  const pool = doc.rules.definitions["dusk.dicePool"];
  assert.equal(pool.definitions["dusk.dicePool.Current"].name, "Held Fury Dice");
  assert.deepEqual(pool.resource.dice, { facesRef: "dusk.faces", minimumRef: "dusk.minDie" });

  // Extending an existing resource with resetsOn preserves its existing resource block.
  const extended = compileModule(
    doc,
    `sourceRef: dusk.source\nevent dusk.ev.dawn: { name: Dawn }\nresource dusk.uncapped:\n  resetsOn: [dusk.ev.dawn]\n`,
  );
  assert.equal(extended.rules.definitions["dusk.uncapped"].resource.currentValueRef, "dusk.uncapped.Current");
  assert.deepEqual(extended.rules.definitions["dusk.uncapped"].on, [
    { eventRef: "dusk.ev.dawn", resourceRef: "dusk.uncapped" },
  ]);

  // Conflict and validation checks.
  for (const bad of [
    "resource dusk.bad:\n  initial: empty\n  resource: { currentValueRef: dusk.slots, initial: empty }\n",
    "resource dusk.bad:\n  maximum: 1\n",
    "resource dusk.bad:\n  initial: empty\n  valueType: set\n  currentValueRef: dusk.slots\n",
    "resource dusk.bad:\n  initial: maximum\n  maximum: false\n",
    "feature dusk.bad:\n  resetsOn: [dusk.rest]\n",
  ]) {
    assert.throws(() => compileModule(mage, "sourceRef: dusk.source\n" + bad), bad);
  }
});
