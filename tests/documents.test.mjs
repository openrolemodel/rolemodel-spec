import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import { compileModule } from "../src/authoring.mjs";
import { parseExpression } from "../src/author-expression.mjs";
import minimal from "../examples/valid/minimal.rolemodel.json" with { type: "json" };
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };

test("Modules can be applied before or after converting a complete document", () => {
  const module = readFileSync("examples/yaml/channel.yaml", "utf8");
  const original = compileModule(mage, module);
  const yaml = stringifyRolemodel(original, "yaml");
  assert.match(yaml, /capability dusk\.Channel:/);
  assert.doesNotMatch(yaml, /^(using|aliases):/m);
  assert.match(yaml, /availability: =dusk.slots < dusk.capacity/);
  assert.match(yaml, /inputs:\s+amount:/);
  const restored = parseRolemodel(yaml, "yaml");
  assert.deepEqual(restored, original);
  assert.deepEqual(compileModule(parseRolemodel(stringifyRolemodel(mage, "yaml"), "yaml"), module), restored);
  assert.deepEqual(parseRolemodel(JSON.stringify(original), "yaml"), original);
});

test("Preserve arbitrary extension data, ambiguous text, grouping and explicit fallback", () => {
  const doc = structuredClone(minimal);
  doc.character.identity.displayName = "true";
  doc.extensions = {
    "example.data": {
      "character demo.id": ["001", "a\r\nb", "null", "!expr a * b", false, null, 2.5],
      expression: parseExpression("a.x * (b.x + c.x) - (d.x - e.x)", (name) => name),
      explicit: { kind: "reference", valueRef: "demo.with-hyphen" },
      extra: { kind: "reference", valueRef: "example.core", more: true },
    },
  };
  const copy = structuredClone(doc);
  const yaml = stringifyRolemodel(doc, "yaml");
  assert.doesNotMatch(yaml, /expression: =/);
  assert.match(yaml, /valueRef: demo.with-hyphen/);
  assert.deepEqual(parseRolemodel(yaml, "yaml"), copy);
  assert.deepEqual(doc, copy);
});

test("Reject ambiguous, nonportable and invalid YAML before opening a character", () => {
  const yaml = stringifyRolemodel(minimal, "yaml");
  for (const value of [".nan", ".inf", "!unknown foo", "!expr abc(", "!!set {a: null}", "[&a foo, *a]"])
    assert.throws(() => parseRolemodel(yaml + "extensions:\n  example.data: " + value + "\n", "yaml"), value);
  assert.throws(() => parseRolemodel(yaml + "document: {}\n", "yaml"), /Duplicate document/);
  assert.throws(() => parseRolemodel(yaml + "rolemodelVersion: 0.2.0\n", "yaml"), /unique/);
  assert.throws(() => parseRolemodel(yaml + "    example.system.core: {}\n", "yaml"), /Duplicate definition/);
  assert.throws(
    () => parseRolemodel(yaml.replace("attainedLevel: 0", "attainedLevel: -1"), "yaml"),
    /Invalid Rolemodel/,
  );
});

test("JSON and YAML share formulas, escaped literal strings and conditional expressions", () => {
  const doc = structuredClone(mage);
  doc.character.identity.displayName = "=Bob";
  doc.extensions = { "test.free": { value: "=bad(", condition: "==leave", expression: "=dusk.will" } };
  const cap = doc.rules.definitions["dusk.system"].definitions["dusk.flare"].capability;
  const formula = '=if(dusk.will > 0, "Heavy", "Light")';
  for (const [node, expected] of [
    [parseExpression(formula.slice(1), (name) => name), formula],
    [{ kind: "literal", value: "Slashing" }, "Slashing"],
    [{ kind: "literal", value: "=Slashing" }, "==Slashing"],
    [{ kind: "literal", value: "==foo" }, "===foo"],
    [{ kind: "literal", value: 4 }, 4],
    [{ kind: "literal", value: false }, false],
    [parseExpression("dusk.will * (2 + 3) - (1 - 2)", (name) => name), "=dusk.will * (2 + 3) - (1 - 2)"],
  ]) {
    cap.availability = node;
    const json = stringifyRolemodel(doc, "json");
    assert.deepEqual(
      JSON.parse(json).rules.definitions["dusk.system"].definitions["dusk.flare"].capability.availability,
      expected,
    );
    assert.deepEqual(parseRolemodel(json, "json"), doc);
    assert.deepEqual(parseRolemodel(stringifyRolemodel(doc, "yaml"), "yaml"), doc);
  }
});

test("Formulas can appear inside explicit lookup trees and errors identify the field", () => {
  const doc = structuredClone(mage);
  const cap = doc.rules.definitions["dusk.system"].definitions["dusk.flare"].capability;
  cap.availability = { kind: "lookup", input: "=dusk.will", cases: { "=text": "==literal" }, default: false };
  const parsed = parseRolemodel(JSON.stringify(doc), "json");
  assert.deepEqual(
    parsed.rules.definitions["dusk.system"].definitions["dusk.flare"].capability.availability,
    {
      kind: "lookup",
      input: { kind: "reference", valueRef: "dusk.will" },
      cases: { "=text": { kind: "literal", value: "=literal" } },
      default: { kind: "literal", value: false },
    },
  );
  const json = stringifyRolemodel(parsed, "json");
  assert(json.includes('=lookup(dusk.will, \\"=text\\": \\"=literal\\", false)'), json);
  assert.deepEqual(parseRolemodel(json, "json"), parsed);
  const yaml = stringifyRolemodel(parsed, "yaml");
  assert(yaml.includes('=lookup(dusk.will, "=text": "=literal", false)'), yaml);
  assert.deepEqual(parseRolemodel(yaml, "yaml"), parsed);
  cap.availability = "=max(";
  assert.throws(() => parseRolemodel(JSON.stringify(doc), "json"), /dusk.flare.capability.availability/);
});

test("Document aliases and nested definition aliases shadow without leaking to siblings or plain data", () => {
  const doc = structuredClone(mage);
  doc.aliases = { Stat: "dusk.will", Core: "dusk.system", Mage: "dusk.mage", Slots: "dusk.slots" };
  const core = doc.rules.definitions["dusk.system"];
  core.aliases = { Stat: "dusk.capacity", Pool: "dusk.magic" };
  core.definitions["dusk.mage"].aliases = { Stat: "dusk.will" };
  doc.character.identity.displayName = "Stat";
  doc.extensions = { "test.raw": { valueRef: "Stat", Stat: "=Stat" } };
  const data = JSON.parse(stringifyRolemodel(doc, "json"));
  assert.equal(data.character.baseValues.Stat, 2);
  assert.equal(data.character.identity.displayName, "Stat");
  assert.deepEqual(data.extensions, doc.extensions);
  assert.equal(data.rules.definitions.Core.definitions.Stat.id, "Stat");
  const mechanics = data.rules.definitions.Core.definitions.Mage.mechanics;
  assert.equal(mechanics.find((m) => m.kind === "derive").expression, "=Stat");
  assert.equal(mechanics.find((m) => m.kind === "derive").valueRef, "dusk.capacity");
  assert(mechanics.some((m) => m.definitionRef === "Pool"));
  for (const format of ["json", "yaml"])
    assert.deepEqual(parseRolemodel(stringifyRolemodel(doc, format), format), doc);
  const yaml = stringifyRolemodel(doc, "yaml");
  assert(yaml.includes("\nusing:\n") && yaml.indexOf("\nusing:\n") < yaml.indexOf("\ncharacter:\n"));
  const json = stringifyRolemodel(doc, "json");
  assert(json.includes('"using"') && json.indexOf('"using"') < json.indexOf('"character"'));
});

test("Named inputs shadow aliases only inside operation formulas", () => {
  const doc = compileModule(mage, readFileSync("examples/yaml/channel.yaml", "utf8"));
  doc.aliases = { Channel: "dusk.Channel", Will: "dusk.will", amount: "dusk.slots" };
  const json = stringifyRolemodel(doc, "json");
  const cap = JSON.parse(json).rules.definitions.Channel.capability;
  assert.equal(cap.availability, "=amount < dusk.capacity");
  assert.equal(cap.resourceAction.changes[0].value, "=min(amount, Will)");
  assert.deepEqual(parseRolemodel(json, "json"), doc);
  assert.deepEqual(parseRolemodel(stringifyRolemodel(doc, "yaml"), "yaml"), doc);
});

test("Reject alias chains, invalid bindings and duplicate expanded keys", () => {
  const doc = structuredClone(mage);
  for (const aliases of [
    { Will: "Other", Other: "dusk.will" },
    { true: "dusk.will" },
    { "dusk.will": "dusk.capacity" },
  ])
    assert.throws(() => parseRolemodel(JSON.stringify({ ...doc, aliases }), "json"), /Invalid alias/);
  doc.aliases = { Will: "dusk.will" };
  doc.character.baseValues.Will = 3;
  assert.throws(() => parseRolemodel(JSON.stringify(doc), "json"), /Duplicate reference/);
  assert.throws(
    () => compileModule(doc, "aliases: {Will: dusk.capacity}\ntype dusk.mage: {}"),
    /Conflicting alias/,
  );
});

test("JSON and YAML losslessly round-trip contributions with useRef self, $use.outputs, $item.* and $total", () => {
  const source = `
sourceRef: dusk.source
activation: dusk.invoke
capability dusk.take:
  inputs:
    incoming:
      type: components
      options: [Physical, Lightning]
  stages:
    - {id: perType, scope: each}
    - {id: reduce, scope: total}
  changes:
    - {resourceRef: dusk.magic, operation: subtract, value: =$total}
capability dusk.ward:
  resourceRef: dusk.magic
  changes:
    - {resourceRef: dusk.magic, operation: subtract, value: =1}
  outputs:
    damageReduction: =1
  contributions:
    - id: ward
      actionRef: dusk.take
      stage: reduce
      participation: optional
      useRef: self
      when: =$item.type == "Lightning"
      value: =dusk.will - $use.outputs.damageReduction
`;
  const doc = compileModule(mage, source);
  const canonical = doc.rules.definitions["dusk.ward"].contributions[0];
  assert.equal(canonical.useRef, "dusk.ward");
  assert.equal(canonical.when.args[0].valueRef, "rolemodel.context.item.type");
  assert.equal(canonical.value.args[1].valueRef, "rolemodel.context.use.outputs.damageReduction");
  assert.equal(
    doc.rules.definitions["dusk.take"].capability.resourceAction.changes[0].value.valueRef,
    "rolemodel.context.operation.total",
  );

  const json = stringifyRolemodel(doc, "json");
  const jsonWard = JSON.parse(json).rules.definitions["dusk.ward"].contributions[0];
  assert.equal(jsonWard.useRef, "self");
  assert.equal(jsonWard.when, '=$item.type == "Lightning"');
  assert.equal(jsonWard.value, "=dusk.will - $use.outputs.damageReduction");
  assert.equal(
    JSON.parse(json).rules.definitions["dusk.take"].capability.resourceAction.changes[0].value,
    "=$total",
  );
  assert.deepEqual(parseRolemodel(json, "json"), doc);

  const yaml = stringifyRolemodel(doc, "yaml");
  assert.match(yaml, /useRef: self/);
  assert.match(yaml, /\$item\.type == "Lightning"/);
  assert.match(yaml, /\$use\.outputs\.damageReduction/);
  assert.match(yaml, /value: =\$total/);
  assert.deepEqual(parseRolemodel(yaml, "yaml"), doc);
});

test("JSON and YAML losslessly round-trip on[].resourceRef self without altering external refs", () => {
  const doc = structuredClone(mage);
  const pool = doc.rules.definitions["dusk.system"].definitions["dusk.magic"];
  pool.on = [
    { eventRef: "dusk.rest", resourceRef: "dusk.magic" },
    { eventRef: "dusk.rest", resourceRef: "dusk.flare.uses" },
  ];
  const json = stringifyRolemodel(doc, "json");
  const jsonPool = JSON.parse(json).rules.definitions["dusk.system"].definitions["dusk.magic"];
  assert.deepEqual(jsonPool.on, [
    { eventRef: "dusk.rest", resourceRef: "self" },
    { eventRef: "dusk.rest", resourceRef: "dusk.flare.uses" },
  ]);
  assert.deepEqual(parseRolemodel(json, "json"), doc);

  const yaml = stringifyRolemodel(doc, "yaml");
  assert.match(yaml, /resourceRef: self/);
  assert.match(yaml, /resourceRef: dusk\.flare\.uses/);
  assert.deepEqual(parseRolemodel(yaml, "yaml"), doc);
});
