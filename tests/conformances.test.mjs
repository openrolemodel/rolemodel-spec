import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "../src/resolver.mjs";
import { validate } from "../src/library.mjs";
import example from "../examples/valid/throwing.rolemodel.json" with { type: "json" };

function setup() {
  const doc = structuredClone(example);
  const defs = doc.rules.definitions["demo.core"].definitions;
  const build = doc.character.build;
  const hammer = build.instances["ada.hammer"];
  const [grant] = defs["demo.improvise"].mechanics;
  function define(id, kind, body = {}) {
    return (defs[id] = { id, kind, name: id, automation: { coverage: "complete" }, ...body });
  }
  const actor = () => resolve(validate(doc), { subject: "ada.hammer" });
  return { doc, defs, build, hammer, grant, define, actor };
}
const bonus = (protocolRef, property) => ({
  kind: "modify",
  protocolRef,
  property,
  operation: "add",
  phase: "add",
  priority: 1,
  value: { kind: "literal", value: 2 },
});

test("Owned grants follow training, preserve the type and remain independent of equipping", () => {
  const { doc, defs, build, hammer, actor } = setup();
  const original = structuredClone(defs);
  assert.deepEqual(actor().conformances["demo.hammer"]["demo.throwable"], ["demo.improvise"]);
  assert.deepEqual(actor().grantedBy["demo.throw"], ["demo.throwable"]);
  delete hammer.links;
  assert(!actor().capabilities["demo.throw"]);
  assert(actor().protocols.includes("demo.throwable"));
  assert(!resolve(doc).protocols.includes("demo.throwable"));
  build.typeRefs = [];
  assert(!actor().protocols.includes("demo.throwable"));
  assert.deepEqual(defs, original);
});

test("Matching capabilities gain properties and modifiers from chained grants, independent of order", () => {
  const { defs, define, grant, actor, hammer } = setup();
  define("demo.ranged", "protocol", { requiredProperties: ["reach"] });
  define("demo.aimed", "protocol", {});
  const rows = defs["demo.improvise"].mechanics;
  rows.push(
    {
      kind: "confer",
      scope: "attached",
      targetKind: "capability",
      matchProtocolRef: "demo.ranged",
      protocolRef: "demo.aimed",
    },
    {
      kind: "confer",
      scope: "attached",
      targetRef: "demo.throw",
      sourceProtocolRef: "demo.throwable",
      protocolRef: "demo.ranged",
      propertyRefs: { reach: "demo.range" },
    },
    { ...bonus("demo.aimed", "reach"), attached: true, sourceProtocolRef: "demo.throwable" },
  );
  for (const order of [rows, rows.slice().reverse()]) {
    defs["demo.improvise"].mechanics = order;
    const result = actor();
    assert.equal(result.capabilities["demo.throw"].properties.reach.value, 6);
    assert.deepEqual(result.conformances["demo.throw"]["demo.aimed"], ["demo.improvise"]);
    assert.deepEqual(result.diagnostics, []);
  }
  grant.scope = "attached";
  delete hammer.links;
  assert(!actor().protocols.includes("demo.throwable"));
});

test("Independent providers activate defaults once and withdraw only their own grant", () => {
  const { define, build, grant, actor } = setup();
  define("demo.other", "feature", { mechanics: [structuredClone(grant)] });
  build.typeRefs.push("demo.other");
  const both = actor();
  assert.deepEqual(both.conformances["demo.hammer"]["demo.throwable"], ["demo.improvise", "demo.other"]);
  assert.deepEqual(Object.keys(both.capabilities), ["demo.throw", "demo.unequip"]);
  build.typeRefs.shift();
  assert.deepEqual(actor().conformances["demo.hammer"]["demo.throwable"], ["demo.other"]);
  build.typeRefs = [];
  assert(!actor().protocols.includes("demo.throwable"));
});

test("Missing or conflicting properties withhold only the affected protocol", () => {
  const { define, build, grant, actor } = setup();
  delete grant.propertyRefs;
  const missing = actor();
  assert(missing.diagnostics.some((d) => d.code === "conformance.missing"));
  assert(!missing.capabilities["demo.throw"]);
  grant.propertyRefs = { range: "demo.range" };
  define("demo.far", "value", { valueType: "integer", default: 12 });
  define("demo.conflict", "feature", { mechanics: [{ ...grant, propertyRefs: { range: "demo.far" } }] });
  build.typeRefs.push("demo.conflict");
  const conflict = actor();
  assert(conflict.diagnostics.some((d) => d.code === "conformance.conflict"));
  assert(!conflict.capabilities["demo.throw"]);
  assert.deepEqual(conflict.protocols, ["demo.melee"]);
  grant.condition = { kind: "literal", value: false };
  assert.deepEqual(actor().propertyRefs["demo.hammer"], { range: "demo.far" });
});

test("A local attachment can add controls to one copy, and extensions match every owned copy", () => {
  const { define, defs, doc, build, hammer } = setup();
  delete hammer.links;
  build.instances["ada.second"] = structuredClone(hammer);
  delete defs["demo.hammer"].conformsTo;
  define("demo.socket", "effect", { onAttach: ["demo.upgrade"] });
  define("demo.upgrade", "feature", {
    mechanics: [{ kind: "confer", targetRef: "demo.hammer", protocolRef: "demo.melee" }],
  });
  build.instances["ada.socket"] = { definitionRef: "demo.socket", links: { "demo.wieldedBy": "ada.hammer" } };
  const result = resolve(validate(doc));
  assert(result.instances["ada.hammer"].capabilities["demo.equip"].available);
  assert(!result.instances["ada.second"].capabilities["demo.equip"]);
  delete build.instances["ada.socket"].links;
  assert(!resolve(doc).instances["ada.hammer"].capabilities["demo.equip"]);
  define("demo.extension", "extension", { extendsRef: "demo.hammer", conformsTo: ["demo.melee"] });
  build.typeRefs.push("demo.extension");
  const updated = resolve(validate(doc));
  for (const id of ["ada.hammer", "ada.second"]) {
    assert(updated.instances[id].capabilities["demo.equip"].available);
    assert.deepEqual(updated.instances[id].conformances["demo.hammer"]["demo.throwable"], ["demo.improvise"]);
  }
});

test("Invalid conformance contracts fail validation", () => {
  const { doc, grant } = setup();
  grant.protocolRef = "demo.range";
  assert.throws(() => validate(doc), /protocol/);
  grant.protocolRef = "demo.throwable";
  grant.targetRef = "demo.hammer";
  assert.throws(() => validate(doc), /Invalid Rolemodel/);
});

test("Direct property modifiers use the grant binding and unresolved grants do not enable defaults", () => {
  const { defs, actor, grant, define } = setup();
  const modifier = bonus("demo.throwable", "range");
  delete modifier.protocolRef;
  defs["demo.improvise"].mechanics.push({ ...modifier, definitionRef: "demo.hammer", attached: true });
  assert.equal(actor().capabilities["demo.throw"].properties.range.value, 6);
  define("demo.unset", "value", { valueType: "integer" });
  grant.propertyRefs.range = "demo.unset";
  const unresolved = actor();
  assert(!unresolved.protocols.includes("demo.throwable"));
  assert(unresolved.diagnostics.some((d) => d.code === "conformance.unresolved"));
});

test("Conditions, protocol prerequisites and temporary effects withdraw grants on re-resolution", () => {
  const { doc, defs, build, define, grant, actor } = setup();
  build.typeRefs = [];
  define("demo.permission", "value", { valueType: "boolean" });
  grant.condition = { kind: "reference", valueRef: "demo.permission" };
  define("demo.temporary", "effect", { mechanics: [grant] });
  define("demo.online", "feature", { requiresRefs: ["demo.throwable"] });
  defs["demo.hammer"].mechanics = [{ kind: "grant", definitionRef: "demo.online" }];
  doc.character.state.effects = { "demo.temporary": 0 };
  doc.character.baseValues["demo.permission"] = false;
  assert(!actor().active.includes("demo.online"));
  doc.character.baseValues["demo.permission"] = true;
  assert(actor().active.includes("demo.online"));
  doc.character.state.effects = {};
  assert(!actor().active.includes("demo.online"));
});
