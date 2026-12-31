import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "../src/resolver.mjs";
import { validate } from "../src/library.mjs";
import { semanticValidate } from "../src/semantic.mjs";
import { compileModule } from "../src/authoring.mjs";
import { parseRolemodel, stringifyRolemodel } from "../src/documents.mjs";
import { startOperation } from "../src/operations.mjs";
import { proposeUse } from "../src/events.mjs";
import { sections } from "../src/model.mjs";
import example from "../examples/valid/throwing.rolemodel.json" with { type: "json" };
import mage from "../examples/valid/spellcaster.rolemodel.json" with { type: "json" };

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
  define("demo.ranged", "protocol", { properties: { reach: { type: "value", valueType: "integer" } } });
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
  assert.deepEqual(conflict.protocols, ["demo.actions", "demo.equipment", "demo.melee"]);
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

test("A temporary protocol cannot use an incorrectly typed binding from the target", () => {
  const { define, grant, defs, actor } = setup();
  define("demo.label", "value", { valueType: "string", default: "nearby" });
  delete grant.propertyRefs;
  defs["demo.hammer"].propertyRefs = { range: "demo.label" };
  const result = actor();
  assert(
    result.diagnostics.some(
      (d) => d.code === "conformance.type" && d.message.includes("range requires integer"),
    ),
  );
  assert(!result.capabilities["demo.throw"]);
  assert(result.protocols.includes("demo.melee"));
});

test("Protocol kind constraints intersect across parents and apply to extension targets", () => {
  const { doc, define, defs } = setup();
  define("demo.portable", "protocol", { appliesTo: ["type", "feature"] });
  define("demo.physical", "protocol", { appliesTo: ["type", "effect"] });
  const combined = define("demo.gear", "protocol", { conformsTo: ["demo.portable", "demo.physical"] });
  const child = define("demo.tool", "protocol", { conformsTo: [combined.id] });
  const extension = define("demo.extra", "extension", { extendsRef: "demo.hammer", conformsTo: [child.id] });
  validate(doc);
  extension.extendsRef = "demo.improvise";
  assert.throws(() => validate(doc), /demo.improvise is a feature.*demo.tool applies only to type/);
  extension.extendsRef = "demo.hammer";
  combined.appliesTo = "capability";
  assert.throws(() => validate(doc), /demo.gear has no allowed kind/);
  delete combined.appliesTo;
  defs["demo.physical"].appliesTo = "effect";
  assert.throws(() => validate(doc), /demo.gear has no allowed kind/);
});

test("Kind constraints reject both targeted and filtered grants at compile time", () => {
  const { doc, defs, grant } = setup();
  defs["demo.throwable"].appliesTo = "capability";
  assert.throws(() => validate(doc), /demo.throwable applies only to capability/);
  delete grant.targetKind;
  grant.targetRef = "demo.hammer";
  assert.throws(() => validate(doc), /demo.hammer is a type.*demo.throwable applies only to capability/);
  defs["demo.throwable"].appliesTo = "type";
  validate(doc);
  defs["demo.hammer"].appliesTo = "feature";
  assert.throws(() => validate(doc), /must be a protocol to declare appliesTo/);
});

test("An attached effect keeps its own protocol without conferring it on an incompatible item", () => {
  const { actor, define, hammer } = setup();
  define("demo.temporary", "protocol", { appliesTo: "effect" });
  define("demo.glow", "effect", { conformsTo: ["demo.temporary"] });
  hammer.effects = { "demo.glow": 0 };
  const result = actor();
  assert(result.conformances["demo.glow"]["demo.temporary"]);
  assert(!result.conformances["demo.hammer"]["demo.temporary"]);
  assert(result.diagnostics.some((d) => d.code === "conformance.kind"));
  assert(result.capabilities["demo.throw"]);
});

test("Protocol appliesTo rejects meta kinds and incompatible rank or onUse contracts", () => {
  const { doc, define, defs } = setup();
  for (const kind of ["protocol", "extension"]) {
    defs["demo.throwable"].appliesTo = kind;
    assert.throws(() => validate(doc), /Invalid Rolemodel/);
  }
  delete defs["demo.throwable"].appliesTo;

  define("demo.ranked", "protocol", {
    appliesTo: "type",
    rank: { kind: "reference", valueRef: "rolemodel.context.owner.level" },
  });
  assert.throws(
    () => validate(doc),
    (err) => err.diagnostics.some((d) => d.code === "protocol.incompatible" && /rank/.test(d.message)),
  );
  delete defs["demo.ranked"];

  define("demo.usable", "protocol", {
    appliesTo: "type",
    onUse: { availability: { kind: "literal", value: true } },
  });
  assert.throws(
    () => validate(doc),
    (err) => err.diagnostics.some((d) => d.code === "protocol.incompatible" && /onUse/.test(d.message)),
  );
  delete defs["demo.usable"].appliesTo;
  define("demo.childUsable", "protocol", {
    appliesTo: "type",
    conformsTo: ["demo.usable"],
  });
  assert.throws(
    () => validate(doc),
    (err) => err.diagnostics.some((d) => d.code === "protocol.incompatible" && /onUse/.test(d.message)),
  );
});

test("Protocol properties are scoped by declaring protocol: clashes require disambiguation even with identical types", () => {
  const baseYaml = `
sourceRef: dusk.source
activation: dusk.invoke
aliases:
  Attack: dusk.proto.attack
  MeleeAttack: dusk.proto.meleeAttack
  WeaponAttack: dusk.proto.weaponAttack
  Blink: dusk.proto.blink
value dusk.reach: { valueType: integer, default: 2 }
value dusk.blinkDist: { valueType: integer, default: 6 }
value dusk.die: { valueType: dice, default: { kind: dice, count: 1, faces: 6 } }
protocol Attack:
  appliesTo: capability
  properties:
    distance: { type: value, valueType: integer }
  roll:
    outcomes:
      - { id: hit, name: Hit }
  contributions:
    - id: attackBonus
      protocolRef: Attack
      stage: afterOutcome
      participation: automatic
      bonus: =$property.distance
protocol MeleeAttack:
  conformsTo: [Attack]
protocol WeaponAttack:
  conformsTo: [Attack]
protocol Blink:
  appliesTo: capability
  properties:
    distance: { type: value, valueType: integer }
  contributions:
    - id: blinkBonus
      protocolRef: Blink
      stage: afterOutcome
      participation: automatic
      bonus: =$property.distance
capability dusk.swordStrike:
  conformsTo: [MeleeAttack, WeaponAttack]
  propertyRefs:
    distance: dusk.reach
  roll:
    property: dusk.die
    outcomes: [{ id: hit, name: Hit }]
feature dusk.blinkMod:
  modify:
    - { protocolRef: Blink, property: distance, phase: add, operation: add, priority: 1, value: 3 }
type dusk.mage:
  grants: [dusk.swordStrike, dusk.blinkMod]
`;
  // Wait: roll.property must name a published property; bind die properly.
  const fixedYaml = baseYaml
    .replace("  roll:\n    property: dusk.die", "  propertyRefs:\n    distance: dusk.reach\n    die: dusk.die\n  roll:\n    property: die")
    .replace("  propertyRefs:\n    distance: dusk.reach\n  propertyRefs:", "  propertyRefs:");

  // Diamond inheritance (MeleeAttack -> Attack, WeaponAttack -> Attack) keeps bare distance valid.
  const diamondDoc = compileModule(mage, fixedYaml);
  assert.deepEqual(semanticValidate(diamondDoc).errors, []);

  // Same-type clash: conforming to both Attack and Blink with bare distance fails with property.conflict.
  assert.throws(
    () =>
      compileModule(
        mage,
        fixedYaml.replace(
          "conformsTo: [MeleeAttack, WeaponAttack]",
          "conformsTo: [Attack, Blink]",
        ),
      ),
    (err) => err.diagnostics.some((d) => d.code === "property.conflict"),
  );

  // Missing qualified slots fail with protocol.property.
  assert.throws(
    () =>
      compileModule(
        mage,
        fixedYaml
          .replace("conformsTo: [MeleeAttack, WeaponAttack]", "conformsTo: [Attack, Blink]")
          .replace("    distance: dusk.reach\n", ""),
      ),
    (err) => err.diagnostics.filter((d) => d.code === "protocol.property").length >= 2,
  );

  // Disambiguating both slots succeeds, isolates modify/contributions, and round-trips through YAML/JSON.
  const disambiguatedYaml = fixedYaml
    .replace("conformsTo: [MeleeAttack, WeaponAttack]", "conformsTo: [Attack, Blink]")
    .replace(
      "    distance: dusk.reach\n",
      "    Attack.distance: dusk.reach\n    Blink.distance: dusk.blinkDist\n",
    )
    .replace(
      "  roll:\n    property: die",
      "  availability: =$property.Attack.distance < $property.Blink.distance\n  roll:\n    property: die",
    )
    .replace(
      "    - { protocolRef: Blink, property: distance, phase: add, operation: add, priority: 1, value: 3 }",
      "    - { protocolRef: Blink, property: Blink.distance, phase: add, operation: add, priority: 1, value: 3 }",
    );
  const doc = compileModule(mage, disambiguatedYaml);
  const actor = resolve(validate(doc));
  assert.equal(actor.values["dusk.reach"], 2);
  assert.equal(actor.values["dusk.blinkDist"], 9);
  const op = startOperation(doc, actor, "dusk.swordStrike").advance({}, () => 0).advance().advance();
  // Attack.distance (2) + Blink.distance (9) = 11 bonus on top of d6 result (1).
  assert.equal(op.total, 12);

  // Bare $property.distance on the clashing capability itself fails with property.conflict.
  assert.throws(
    () =>
      compileModule(
        mage,
        disambiguatedYaml.replace(
          "$property.Attack.distance < $property.Blink.distance",
          "$property.distance > 0",
        ),
      ),
    (err) => err.diagnostics.some((d) => d.code === "property.conflict"),
  );

  // Binding both Attack.distance and derived MeleeAttack.distance fails with property.duplicate.
  assert.throws(
    () =>
      compileModule(
        mage,
        fixedYaml.replace(
          "    distance: dusk.reach\n",
          "    Attack.distance: dusk.reach\n    MeleeAttack.distance: dusk.reach\n",
        ),
      ),
    (err) => err.diagnostics.some((d) => d.code === "property.duplicate"),
  );

  // YAML and JSON round-trip qualified keys losslessly using protocol aliases.
  for (const format of ["json", "yaml"]) {
    const text = stringifyRolemodel(doc, format);
    assert.match(text, /Attack\.distance/);
    assert.match(text, /Blink\.distance/);
    assert.match(text, /\$property\.Attack\.distance/);
    assert.deepEqual(parseRolemodel(text, format), doc);
  }

  // Binding both clashing slots explicitly to the same value ID is permitted.
  const shared = compileModule(
    mage,
    disambiguatedYaml.replace("Blink.distance: dusk.blinkDist", "Blink.distance: dusk.reach"),
  );
  assert.deepEqual(semanticValidate(shared).errors, []);
});

test("Different-type clash disambiguates cleanly and runtime confer isolates clashing protocols", () => {
  const yaml = `
sourceRef: dusk.source
activation: dusk.invoke
aliases:
  Attack: dusk.proto.attack
  Blink: dusk.proto.blink
value dusk.reach: { valueType: integer, default: 2 }
value dusk.blinkDist: { valueType: string, default: far }
protocol Attack:
  appliesTo: capability
  properties:
    distance: { type: value, valueType: integer }
protocol Blink:
  appliesTo: capability
  properties:
    distance: { type: value, valueType: string }
capability dusk.strike:
  conformsTo: [Attack]
  propertyRefs:
    distance: dusk.reach
feature dusk.grantBlink:
  confer:
    - targetRef: dusk.strike
      protocolRef: Blink
      propertyRefs:
        distance: dusk.blinkDist
type dusk.mage:
  grants: [dusk.strike, dusk.grantBlink]
`;
  const doc = compileModule(mage, yaml);
  const actor = resolve(validate(doc));
  assert.deepEqual(
    actor.diagnostics.filter((d) => d.severity === "error"),
    [],
  );
  assert.equal(actor.propertyRefs["dusk.strike"]["dusk.proto.attack.distance"], "dusk.reach");
  assert.equal(actor.propertyRefs["dusk.strike"]["dusk.proto.blink.distance"], "dusk.blinkDist");
  assert.equal(actor.propertyRefs["dusk.strike"].distance, undefined);

  // Direct conformance to both with different types also succeeds when qualified.
  const direct = compileModule(
    mage,
    yaml
      .replace("conformsTo: [Attack]", "conformsTo: [Attack, Blink]")
      .replace(
        "    distance: dusk.reach",
        "    Attack.distance: dusk.reach\n    Blink.distance: dusk.blinkDist",
      )
      .replace("grants: [dusk.strike, dusk.grantBlink]", "grants: [dusk.strike]"),
  );
  assert.deepEqual(semanticValidate(direct).errors, []);
});

test("Activation protocols apply onUse and mechanics implicitly and allow homebrew extensions", () => {
  const yaml = `
sourceRef: dusk.source
namespace: dusk.brew
protocol Ritual:
  name: Rituals
  appliesTo: capability
  presentation: { section: true, order: 25 }
  onUse:
    costs:
      dusk.slots: 1
protocol CampTrait:
  name: Camp Traits
  appliesTo: feature
  presentation: { section: true, order: 15 }
capability Circle:
  name: Protective Circle
  activation: Ritual
capability DuplicateRitual:
  name: Double Check
  activation: Ritual
  conformsTo: [Ritual]
feature Watchful:
  name: Watchful
  conformsTo: [CampTrait]
query ActiveRituals:
  conformsTo: Ritual
query ExactRituals:
  activation: Ritual
type dusk.mage:
  grants: [Circle, DuplicateRitual, Watchful]
`;
  const doc = compileModule(mage, yaml);
  const result = resolve(validate(doc));

  // Activation protocol is applied as an implicit conformance and enforces onUse costs once.
  assert(result.conformances["dusk.brew.Circle"]["dusk.brew.Ritual"]);
  assert(result.conformances["dusk.brew.DuplicateRitual"]["dusk.brew.Ritual"]);
  assert.equal(proposeUse(doc, result, "dusk.brew.Circle").changes["dusk.slots"], 1);
  assert.equal(proposeUse(doc, result, "dusk.brew.DuplicateRitual").changes["dusk.slots"], 1);

  // Queries match via both activation and conformsTo.
  assert.deepEqual(result.queries["dusk.brew.ActiveRituals"], [
    "dusk.brew.Circle",
    "dusk.brew.DuplicateRitual",
  ]);
  assert.deepEqual(result.queries["dusk.brew.ExactRituals"], [
    "dusk.brew.Circle",
    "dusk.brew.DuplicateRitual",
  ]);

  // Ordered sections include base system protocols and homebrew protocols without editing system.
  assert.deepEqual(
    sections(doc, "capability").map((s) => s.id),
    ["dusk.cast", "dusk.invoke", "dusk.brew.Ritual"],
  );
  assert.deepEqual(
    sections(doc, "feature").map((s) => s.id),
    ["dusk.brew.CampTrait"],
  );

  // Query activation filter rejects a feature-only protocol.
  assert.throws(
    () =>
      compileModule(
        doc,
        `
sourceRef: dusk.source
query dusk.brew.Bad:
  activation: dusk.brew.CampTrait
`,
      ),
    (err) => err.diagnostics?.some((e) => e.code === "protocol.kind"),
  );
});

test("system.activationProtocolRef validates transitive activations and rejects non-activation protocols", () => {
  const base = structuredClone(mage);
  const sys = base.rules.definitions["dusk.system"];
  sys.activationProtocolRef = "dusk.activation";
  sys.definitions["dusk.activation"] = {
    id: "dusk.activation",
    kind: "protocol",
    name: "Activation",
    appliesTo: "capability",
    automation: { coverage: "complete" },
  };
  sys.definitions["dusk.cast"].conformsTo = ["dusk.activation"];
  sys.definitions["dusk.invoke"].conformsTo = ["dusk.activation"];

  const yaml = `
sourceRef: dusk.source
namespace: dusk.act
protocol Action:
  appliesTo: capability
  conformsTo: [dusk.activation]
  presentation: { section: true, order: 10 }
protocol OneAction:
  appliesTo: capability
  conformsTo: [Action]
protocol Attack:
  appliesTo: capability
protocol OnTurn:
  appliesTo: capability
capability Strike:
  activation: OneAction
  conformsTo: [Attack]
query ActionCaps:
  scope: defined
  activation: Action
`;
  const doc = compileModule(base, yaml);
  const result = resolve(validate(doc));
  // Transitive child activation (OneAction -> Action -> dusk.activation) is valid and matches query activation: Action.
  assert.deepEqual(result.queries["dusk.act.ActionCaps"], ["dusk.act.Strike"]);

  // Non-activation capability protocol (Attack / OnTurn) is rejected as capability.activation.
  for (const bad of ["dusk.act.Attack", "dusk.act.OnTurn"]) {
    assert.throws(
      () =>
        compileModule(
          doc,
          `
sourceRef: dusk.source
capability dusk.act.BadCap:
  activation: ${bad}
`,
        ),
      (err) => err.diagnostics?.some((e) => e.code === "activation.protocol"),
    );
  }

  // Non-activation capability protocol is also rejected in query.activation.
  assert.throws(
    () =>
      compileModule(
        doc,
        `
sourceRef: dusk.source
query dusk.act.BadQuery:
  activation: dusk.act.Attack
`,
      ),
    (err) => err.diagnostics?.some((e) => e.code === "activation.protocol"),
  );

  // activationProtocolRef is rejected on non-system definitions.
  const badOwner = structuredClone(doc);
  badOwner.rules.definitions["dusk.act.Attack"].activationProtocolRef = "dusk.activation";
  assert.throws(
    () => validate(badOwner),
    (err) => err.diagnostics?.some((e) => e.code === "activationProtocol.owner"),
  );
});

test("Multi-activation uses OR semantics for execution, supports explicit activation selection, and matches ancestry in discovery", () => {
  const base = structuredClone(mage);
  const sys = base.rules.definitions["dusk.system"];
  sys.activationProtocolRef = "dusk.activation";
  sys.definitions["dusk.activation"] = {
    id: "dusk.activation",
    kind: "protocol",
    name: "Activation",
    appliesTo: "capability",
    automation: { coverage: "complete" },
  };
  sys.definitions["dusk.cast"].conformsTo = ["dusk.activation"];
  sys.definitions["dusk.invoke"].conformsTo = ["dusk.activation"];

  const yaml = `
sourceRef: dusk.source
namespace: dusk.multi
value OnTurn:
  valueType: boolean
  default: true
value Die:
  valueType: dice
  default: { kind: dice, count: 1, faces: 6 }
resource AP:
  initial: maximum
  maximum: 3
resource RX:
  initial: maximum
  maximum: 1
resource Mana:
  initial: maximum
  maximum: 4
protocol Action:
  name: Actions
  appliesTo: capability
  conformsTo: [dusk.activation]
  presentation: { section: true, order: 10 }
protocol OneAction:
  name: One Action
  appliesTo: capability
  conformsTo: [Action]
  onUse:
    availability: =OnTurn
    reason: Must be on your turn
    costs:
      AP.Current: 1
protocol Reaction:
  name: Reactions
  appliesTo: capability
  conformsTo: [dusk.activation]
  presentation: { section: true, order: 20 }
  onUse:
    availability: =!OnTurn
    reason: Must be off your turn
    costs:
      RX.Current: 1
protocol Ritual:
  name: Rituals
  appliesTo: capability
  conformsTo: [dusk.activation]
  presentation: { section: true, order: 30 }
  onUse:
    costs:
      Mana.Current: 2
protocol RollProto:
  appliesTo: capability
  properties:
    die: { type: value, valueType: dice }
  roll:
    property: die
    groups: [base]
    bindings:
      - { id: primary, where: { group: base, kept: true }, orderBy: position, count: 1 }
capability Counterstrike:
  name: Counterstrike
  activation: [OneAction, Reaction]
capability FlexibleSpell:
  name: Flexible Spell
  activation: [OneAction, Ritual]
  conformsTo: [RollProto]
  die: Die
query ActionMatch:
  activation: Action
query ReactionMatch:
  activation: Reaction
type dusk.mage:
  grants: [AP, RX, Mana, Counterstrike, FlexibleSpell]
`;
  const doc = compileModule(base, yaml);
  doc.character.state.values["dusk.multi.AP.Current"] = 3;
  doc.character.state.values["dusk.multi.RX.Current"] = 1;
  doc.character.state.values["dusk.multi.Mana.Current"] = 4;

  // On turn: Counterstrike is available ONLY via OneAction (does NOT AND OnTurn && !OnTurn or double-charge).
  const onTurn = resolve(validate(doc));
  assert.deepEqual(onTurn.queries["dusk.multi.ActionMatch"], [
    "dusk.multi.Counterstrike",
    "dusk.multi.FlexibleSpell",
  ]);
  assert.deepEqual(onTurn.queries["dusk.multi.ReactionMatch"], ["dusk.multi.Counterstrike"]);
  const csOn = onTurn.capabilities["dusk.multi.Counterstrike"];
  assert.equal(csOn.available, true);
  assert.equal(csOn.activation, "dusk.multi.OneAction");
  assert.deepEqual(csOn.availableActivations, ["dusk.multi.OneAction"]);
  assert.equal(csOn.activations["dusk.multi.Reaction"].available, false);
  assert(!onTurn.conformances["dusk.multi.Counterstrike"]?.["dusk.multi.OneAction"]);
  assert(!onTurn.conformances["dusk.multi.Counterstrike"]?.["dusk.multi.Reaction"]);
  const useOn = proposeUse(doc, onTurn, "dusk.multi.Counterstrike");
  assert.equal(useOn.changes["dusk.multi.AP.Current"], 2);
  assert.equal(useOn.changes["dusk.multi.RX.Current"], undefined);

  // Off turn: Counterstrike switches seamlessly to Reaction and spends ONLY RX.
  const offDoc = structuredClone(doc);
  offDoc.character.baseValues["dusk.multi.OnTurn"] = false;
  const offTurn = resolve(validate(offDoc));
  const csOff = offTurn.capabilities["dusk.multi.Counterstrike"];
  assert.equal(csOff.available, true);
  assert.equal(csOff.activation, "dusk.multi.Reaction");
  assert.deepEqual(csOff.availableActivations, ["dusk.multi.Reaction"]);
  const useOff = proposeUse(offDoc, offTurn, "dusk.multi.Counterstrike");
  assert.equal(useOff.changes["dusk.multi.RX.Current"], 0);
  assert.equal(useOff.changes["dusk.multi.AP.Current"], undefined);

  // Neither available: reports per-branch unavailability reasons.
  offDoc.character.state.values["dusk.multi.RX.Current"] = 0;
  const noneAvail = resolve(validate(offDoc));
  const csNone = noneAvail.capabilities["dusk.multi.Counterstrike"];
  assert.equal(csNone.available, false);
  assert.deepEqual(csNone.availableActivations, []);
  assert.equal(csNone.activation, "dusk.multi.OneAction");
  assert(csNone.reasons.some((r) => r.includes("One Action: Must be on your turn")));
  assert(csNone.reasons.some((r) => r.includes("Reactions: Insufficient")));

  // Simultaneous dual-available activations ([OneAction, Ritual]):
  // default picks first available (OneAction), explicit { activation } picks Ritual.
  const flex = onTurn.capabilities["dusk.multi.FlexibleSpell"];
  assert.equal(flex.available, true);
  assert.deepEqual(flex.availableActivations, ["dusk.multi.OneAction", "dusk.multi.Ritual"]);
  assert.equal(flex.activation, "dusk.multi.OneAction");

  const defaultUse = proposeUse(doc, onTurn, "dusk.multi.FlexibleSpell");
  assert.equal(defaultUse.changes["dusk.multi.AP.Current"], 2);
  assert.equal(defaultUse.changes["dusk.multi.Mana.Current"], undefined);

  const ritualUse = proposeUse(doc, onTurn, "dusk.multi.FlexibleSpell", {
    activation: "dusk.multi.Ritual",
  });
  assert.equal(ritualUse.changes["dusk.multi.Mana.Current"], 2);
  assert.equal(ritualUse.changes["dusk.multi.AP.Current"], undefined);

  // startOperation respects { activation } and commits only that branch's costs.
  const op = startOperation(doc, onTurn, "dusk.multi.FlexibleSpell", {
    activation: "dusk.multi.Ritual",
  })
    .advance({}, () => 0)
    .advance()
    .advance();
  const opProposal = op.preview().propose();
  assert.equal(opProposal.changes["dusk.multi.Mana.Current"], 2);
  assert.equal(opProposal.changes["dusk.multi.AP.Current"], undefined);

  // Invalid activation option is rejected in both proposeUse and startOperation.
  assert.throws(
    () => proposeUse(doc, onTurn, "dusk.multi.FlexibleSpell", { activation: "dusk.multi.Reaction" }),
    /Invalid activation/,
  );
  assert.throws(
    () => startOperation(doc, onTurn, "dusk.multi.FlexibleSpell", { activation: "dusk.multi.Reaction" }),
    /Invalid activation/,
  );

  // Dynamic activationRef supports a list of protocol IDs and validates against activationProtocolRef.
  const dynDoc = structuredClone(doc);
  dynDoc.rules.definitions["dusk.multi.DynAct"] = {
    id: "dusk.multi.DynAct",
    kind: "value",
    name: "Dynamic Activations",
    sourceRef: "dusk.source",
    valueType: "list",
    default: ["dusk.multi.OneAction", "dusk.multi.Ritual"],
    automation: { coverage: "complete" },
  };
  dynDoc.rules.definitions["dusk.multi.Counterstrike"].capability.activationRef = "dusk.multi.DynAct";
  const dynRes = resolve(validate(dynDoc));
  assert.deepEqual(dynRes.capabilities["dusk.multi.Counterstrike"].availableActivations, [
    "dusk.multi.OneAction",
    "dusk.multi.Ritual",
  ]);
  dynDoc.character.baseValues["dusk.multi.DynAct"] = ["dusk.multi.RollProto"];
  const badDyn = resolve(validate(dynDoc));
  assert.equal(badDyn.capabilities["dusk.multi.Counterstrike"].available, null);
  assert(
    badDyn.capabilities["dusk.multi.Counterstrike"].reasons.some((r) => /Invalid activation protocol/.test(r)),
  );
});

test("Roll contributions read activity on the item and its owner", () => {
  const { doc, defs, actor, define } = setup();
  define("demo.die", "value", { valueType: "dice", default: { kind: "dice", count: 1, faces: 6 } });
  defs["demo.throw"].propertyRefs.die = "demo.die";
  defs["demo.throw"].capability.roll = { property: "die" };
  defs["demo.hammer"].contributions = [
    ["self", "active.demo.hammer"],
    ["training", "owner.active.demo.improvise"],
    ["inactive", "owner.active.demo.hammer"],
  ].map(([id, path]) => ({
    id, stage: "beforeRoll", participation: "optional", actionRef: "demo.throw",
    condition: { kind: "reference", valueRef: "rolemodel.context." + path },
    bonus: { kind: "literal", value: 1 },
  }));
  const stage = startOperation(doc, actor(), "demo.throw");
  assert.deepEqual(stage.choices.map((c) => c.id).sort(), ["self", "training"]);
});
