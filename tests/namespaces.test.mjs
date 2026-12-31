import { test } from "node:test";
import assert from "node:assert/strict";
import { parse } from "yaml";
import { compileDefinitions, compileModule } from "../src/authoring.mjs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import { resolve } from "../src/resolver.mjs";
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };

const moduleSource = `
namespace: addon.school
sourceRef: dusk.source
using:
  dusk: [will: Will, capacity: Limit, mage: Mage]
  dusk.event: Event
  test.stat: [STR, DEX]
namespace level1:
  feature Training:
    grants: [Focus, level2.Reward]
    derive:
      Score: =Will + Limit + STR + DEX
    on:
      - {eventRef: Event.TurnStart, emitRef: Event.End}
  value Score: {valueType: integer}
  resource Focus:
    initial: maximum
    maximum: =Score
namespace level2:
  feature Reward:
    grants: [level1.Focus]
feature Bonus:
  modify:
    - targetValueRef: level1.Focus.Maximum
      condition: '=$owner.STR > 0'
      value: =level1.Score
      phase: add
      operation: add
      priority: 1
`;

test("Namespace blocks, relative paths and grouped imports compile identically in JSON and YAML", () => {
  const defs = compileDefinitions(moduleSource);
  assert.deepEqual(compileDefinitions(JSON.stringify(parse(moduleSource))), defs);
  assert(!defs["addon.school.level1"]);
  const training = defs["addon.school.level1.Training"];
  assert.deepEqual(
    training.mechanics.slice(0, 2).map((m) => m.definitionRef),
    ["addon.school.level1.Focus", "addon.school.level2.Reward"],
  );
  assert.deepEqual(training.on, [{ eventRef: "dusk.event.TurnStart", emitRef: "dusk.event.End" }]);
  const derive = training.mechanics.at(-1);
  assert.equal(derive.valueRef, "addon.school.level1.Score");
  for (const id of ["dusk.will", "dusk.capacity", "test.stat.STR", "test.stat.DEX"])
    assert(JSON.stringify(derive.expression).includes(id));
  const mod = defs["addon.school.Bonus"].mechanics[0];
  assert.equal(mod.targetValueRef, "addon.school.level1.Focus.Maximum");
  assert.equal(mod.condition.args[0].valueRef, "rolemodel.context.owner.test.stat.STR");
  assert.equal(mod.value.valueRef, "addon.school.level1.Score");
  assert.deepEqual(
    defs["addon.school.level2.Reward"].mechanics[0].definitionRef,
    "addon.school.level1.Focus",
  );
});

test("Imports are lexical, including inside sibling blocks and scoped definition bodies", () => {
  const defs = compileDefinitions(`
namespace: demo
using:
  external: [Charge]
namespace red:
  using:
    special: [Charge]
  feature One: {grants: [Charge]}
  feature Two:
    using: {other: [Charge]}
    grants: [Charge]
namespace blue:
  feature One: {grants: [Charge]}
namespace green:
  feature Three: {grants: [red.One]}
`);
  const grant = (id) => defs[id].mechanics[0].definitionRef;
  assert.equal(grant("demo.red.One"), "special.Charge");
  assert.equal(grant("demo.red.Two"), "other.Charge");
  assert.equal(grant("demo.blue.One"), "external.Charge");
  assert.equal(grant("demo.green.Three"), "demo.red.One");
  const doc = compileModule(
    mage,
    "using: {dusk: [will: Will]}\nvalue addon.limit: {sourceRef: dusk.source, valueType: integer}",
  );
  assert.throws(
    () => compileModule(doc, "feature addon.extra: {sourceRef: dusk.source, requirements: '=Will > 0'}"),
    /Unknown reference Will/,
  );
});

test("Imports reject wildcards, conflicting names, malformed entries and duplicate declarations", () => {
  for (const row of ["demo: ['*']", "demo.*: Everything", "demo: []", "demo: [{X: A, Y: B}]", "demo: [true]"])
    assert.throws(() => compileDefinitions("using:\n  " + row + "\nfeature demo.test: {}"));
  assert.throws(
    () => compileDefinitions("using: {some: [Attack], other: [Attack]}\nfeature demo.test: {}"),
    /Duplicate import Attack/,
  );
  assert.throws(
    () => compileDefinitions("namespace: test\nfeature Two: {}\nfeature test.Two: {}"),
    /Duplicate declaration/,
  );
});

test("Complete documents expand namespaces without leaking syntax into the rules graph", () => {
  const raw = structuredClone(mage);
  raw.namespace = "addon";
  raw.using = { dusk: [{ will: "Will" }, { mage: "Wizard" }] };
  raw.character.baseValues = { Will: 2 };
  raw.character.build.typeRefs = ["Wizard", "Boost"];
  raw.rules.definitions.Boost = {
    kind: "type",
    name: "Boost",
    sourceRef: "dusk.source",
    automation: { coverage: "complete" },
    mechanics: [{ kind: "derive", valueRef: "Score", expression: "=Will + 2" }],
  };
  raw.rules.definitions.Score = {
    kind: "value",
    name: "Score",
    sourceRef: "dusk.source",
    valueType: "integer",
    automation: { coverage: "complete" },
  };
  const doc = parseRolemodel(JSON.stringify(raw), "json");
  assert.equal(resolve(doc).values["addon.Score"], 4);
  for (const format of ["yaml", "json"]) {
    const out = stringifyRolemodel(doc, format);
    assert(!Object.hasOwn(parse(out), "aliases"));
    assert.deepEqual(parse(out).using, raw.using);
    assert.deepEqual(parseRolemodel(out, format), doc);
  }
});

test("Qualified IDs take precedence over an imported prefix", () => {
  const defs = compileDefinitions(`
using: {other.event: Event}
event Event.Start: {}
feature demo.watch:
  on: [{eventRef: Event.Start, emitRef: Event.Stop}]
`);
  const next = compileDefinitions(
    "using: {other.event: Event}\nfeature demo.next: {on: [{eventRef: Event.Start, emitRef: Event.Stop}]}",
    { definitions: defs },
  );
  assert.deepEqual(next["demo.next"].on, defs["demo.watch"].on);
  assert.deepEqual(defs["demo.watch"].on, [{ eventRef: "Event.Start", emitRef: "other.event.Stop" }]);
});

test("Export preserves mixed-case paths that are also import prefixes", () => {
  for (const aliases of [
    { Skill: "dusk.Might", Bonus: "dusk.Might.Bonus" },
    { Bonus: "dusk.Might.Bonus", Skill: "dusk.Might" },
    { Skill: "dusk.Might", Power: "dusk.Might" },
  ]) {
    const doc = { ...mage, aliases };
    for (const format of ["json", "yaml"]) {
      const out = stringifyRolemodel(doc, format);
      if (aliases.Bonus)
        assert.deepEqual(parse(out).using, { dusk: [{ Might: "Skill" }], "dusk.Might": ["Bonus"] });
      assert.deepEqual(parseRolemodel(out, format), doc);
    }
  }
});

test("Inline children and lowercase namespaces share their owner's scope in either source format", () => {
  const source = `
namespace: example.hero
using: {base.event: event}
progression Warrior:
  milestones:
    - {level: 1, grants: [level1.Strike]}
  namespace level1:
    using: {extra.event: event}
    feature Strike:
      grants: [Warrior.Strike, Power]
      on: [{eventRef: event.Start, emitRef: event.End}]
  capability Strike:
    activation: base.action
    grants: [Uses]
    resource Uses: {initial: maximum, maximum: 1}
  value Power:
    valueType: integer
    on: [{eventRef: event.Start, emitRef: event.End}]
`;
  const defs = compileDefinitions(source);
  assert.deepEqual(compileDefinitions(JSON.stringify(parse(source))), defs);
  const warrior = defs["example.hero.Warrior"];
  const feature = warrior.definitions["example.hero.Warrior.level1.Strike"];
  assert.deepEqual(warrior.milestones[0].grantRefs, [feature.id]);
  assert.equal(feature.on[0].eventRef, "extra.event.Start");
  assert.equal(warrior.definitions["example.hero.Warrior.Power"].on[0].eventRef, "base.event.Start");
  assert.deepEqual(feature.mechanics.map(m => m.definitionRef), ["example.hero.Warrior.Strike", "example.hero.Warrior.Power"]);
  const strike = warrior.definitions["example.hero.Warrior.Strike"];
  assert.equal(strike.definitions["example.hero.Warrior.Strike.Uses"].kind, "resource");
  assert.throws(() => compileDefinitions(source + "  definitions: {}\n"), /inline declarations or a definitions table/);
});

test("Complete documents support inline children and preserve arbitrary nested data", () => {
  const doc = structuredClone(mage);
  doc.extensions = { "demo.data": { "feature Example": "literal" } };
  const yaml = stringifyRolemodel(doc, "yaml");
  assert.equal(yaml.match(/definitions:/g).length, 1);
  assert.deepEqual(parseRolemodel(yaml,"yaml"), doc);
  const json = JSON.parse(stringifyRolemodel(doc, "json"));
  const system = json.rules.definitions["dusk.system"];
  system["type dusk.mage"] = system.definitions["dusk.mage"];
  delete system.definitions["dusk.mage"];
  delete system["type dusk.mage"].id;
  delete system["type dusk.mage"].kind;
  const {definitions, ...fields} = system;
  json.rules.definitions["dusk.system"] = {...fields};
  for(const [key,{kind,id,...body}] of Object.entries(definitions))
    json.rules.definitions["dusk.system"][kind+" "+key] = body;
  assert.deepEqual(parseRolemodel(JSON.stringify(json),"json"),doc);
});

test("A public alias names a definition across files, formulas and portable exports", () => {
  const base = compileModule(mage, `
namespace: dusk.stat
sourceRef: dusk.source
alias STR: Strength
alias Power: STR
value Strength: {valueType: integer, default: 3}
resource Pool: {initial: maximum, maximum: 2}
alias Charges: Pool
`);
  const stat = "dusk.stat.Strength";
  assert.equal(base.rules.publicAliases["dusk.stat.STR"], stat);
  assert.equal(base.rules.publicAliases["dusk.stat.Power"], stat);
  assert(!base.rules.definitions["dusk.stat.STR"]);
  assert(!base.aliases?.STR);
  for (const format of ["yaml", "json"]) {
    const doc = parseRolemodel(stringifyRolemodel(base, format), format);
    const extension = compileModule(doc, `
namespace: addon
sourceRef: dusk.source
using:
  dusk.stat: [STR, Strength, Power, Charges]
value Total: {valueType: integer}
feature Bonus:
  grants: [Charges]
  derive:
    Total: =STR + Strength + Power + Charges.Maximum
`);
    const [grant,derive] = extension.rules.definitions["addon.Bonus"].mechanics;
    assert.equal(grant.definitionRef, "dusk.stat.Pool");
    assert.equal(JSON.stringify(derive).split(stat).length-1, 3);
    assert(JSON.stringify(derive).includes("dusk.stat.Pool.Maximum"));
    const named = compileModule(doc, "using: {dusk.stat: stat}\nsourceRef: dusk.source\nfeature addon.Buff: { requirements: '=stat.STR > 0' }");
    assert.equal(named.rules.definitions["addon.Buff"].requirements.args[0].valueRef, stat);
    const raw = structuredClone(doc);
    raw.using = { "dusk.stat": ["STR"] };
    raw.character.baseValues.STR = 4;
    const loaded = parseRolemodel(JSON.stringify(raw),"json");
    assert.equal(loaded.character.baseValues[stat],4);
    assert.deepEqual(parseRolemodel(stringifyRolemodel(loaded,format),format),loaded);
  }
});

test("Alias-only modules cannot create cycles, replace definitions or alias namespaces", () => {
  const doc = compileModule(mage, 'namespace: homebrew\nalias Mind: dusk.will');
  assert.equal(doc.rules.publicAliases["homebrew.Mind"],"dusk.will");
  for(const [source,issue] of [
    ['alias homebrew.Mind: dusk.capacity', /Duplicate declaration/],
    ['alias dusk.will: dusk.capacity', /Conflicting alias/],
    ['namespace: demo\nalias Foo: Bar\nalias Bar: Foo',/Circular alias/],
    ['alias demo.Stats: game.stat', /must target a definition/],
  ]) assert.throws(()=>compileModule(doc,source),issue);
});

test("Activity references expand aliases on both the current subject and the owner", () => {
  for (const prefix of ["active", "owner.active"]) {
    const defs = compileDefinitions(moduleSource.replace("$owner.STR > 0", "$" + prefix + ".Mage"));
    assert.equal(defs["addon.school.Bonus"].mechanics[0].condition.valueRef,
      "rolemodel.context." + prefix + ".dusk.mage");
  }
});
