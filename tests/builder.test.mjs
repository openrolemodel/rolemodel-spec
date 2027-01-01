import { proposeUse } from "../src/events.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, describe, sections, sectionOf, initializeState, selectOptions } from "../src/model.mjs";
import { validate } from "../src/library.mjs";
import { resolve, applyProposal } from "../src/resolver.mjs";
import rules from "./fixtures/starfarers.rolemodel.json" with { type: "json" };

test("A standalone system drives a level-free builder and reusable protocol", () => {
  const doc = start(validate(rules));
  const { character } = doc;
  character.identity.displayName = "Mara";
  assert.equal(describe(doc).limit, 0);
  const result = resolve(doc);
  assert.deepEqual(result.decisions["voyage.job"].eligibleRefs, ["voyage.scout", "voyage.pilot"]);
  selectOptions(character.build.advancement.selections, "voyage.job", ["voyage.scout"]);
  character.baseValues["voyage.certified"] = true;
  initializeState(doc);
  const active = resolve(validate(doc));
  assert.equal(active.resources["voyage.air"].maximum, 6);
  const next = applyProposal(doc, active, proposeUse(doc, active, "voyage.walk"));
  assert.equal(initializeState(next).character.state.values["voyage.air"], 5);
  assert.equal(character.state.values["voyage.air"], 6);
  assert.deepEqual(doc.rules, rules.rules);
  assert.deepEqual(start(rules).character.baseValues, {});
});

test("Missing profile fields and invalid reference kinds are rejected before rendering", () => {
  const file = structuredClone(rules);
  const fields = file.rules.definitions["voyage.system"].creation.steps[0].fields;
  fields[1].refs = ["voyage.walk"];
  assert.throws(() => validate(file), /requires value/);
  fields[1] = { kind: "array", refs: ["voyage.experience"], arrays: { Basic: [1, 2] } };
  assert.throws(() => validate(file), /Incomplete/);
  fields[1] = { kind: "allocation", refs: ["voyage.station"], points: 2 };
  assert.throws(() => validate(file), /integer value/);
});

test("Without presentation or steps, fields are inferred and calculated values stay read-only", () => {
  const file = structuredClone(rules);
  for (const d of Object.values(file.rules.definitions)) delete d.presentation;
  delete file.rules.definitions["voyage.system"].creation;
  const { fields } = describe(validate(file));
  assert.deepEqual(
    fields.map((f) => f.kind),
    ["types", "values", "identity"],
  );
  assert(!fields.find((f) => f.kind === "values").refs.includes("voyage.air"));
});

test("Protocols define activations, sheet sections, labels, order, and instance classification", () => {
  const file = structuredClone(rules);
  const defs = file.rules.definitions;
  delete defs["voyage.action"];
  defs["voyage.eva"] = {
    id: "voyage.eva",
    kind: "protocol",
    name: "Excursions",
    sourceRef: "voyage.source",
    appliesTo: "capability",
    presentation: { section: true, order: 10 },
    automation: { coverage: "complete" },
  };
  defs["voyage.supply"] = {
    id: "voyage.supply",
    kind: "protocol",
    name: "Supplies",
    sourceRef: "voyage.source",
    appliesTo: "resource",
    presentation: { section: true, order: 20 },
    automation: { coverage: "complete" },
  };
  defs["voyage.signal"] = {
    id: "voyage.signal",
    kind: "protocol",
    name: "Signals",
    sourceRef: "voyage.source",
    appliesTo: "capability",
    presentation: { section: true, order: 30 },
    automation: { coverage: "complete" },
  };
  defs["voyage.evaDeep"] = {
    id: "voyage.evaDeep",
    kind: "protocol",
    name: "Deep Excursions",
    sourceRef: "voyage.source",
    appliesTo: "capability",
    conformsTo: ["voyage.eva"],
    automation: { coverage: "complete" },
  };
  defs["voyage.ancestry"] = {
    id: "voyage.ancestry",
    kind: "protocol",
    name: "Ancestry",
    sourceRef: "voyage.source",
    appliesTo: "type",
    presentation: { section: true, order: 5 },
    automation: { coverage: "complete" },
  };
  defs["voyage.spacer"] = {
    id: "voyage.spacer",
    kind: "type",
    name: "Spacer",
    sourceRef: "voyage.source",
    conformsTo: ["voyage.ancestry"],
    automation: { coverage: "complete" },
  };
  defs["voyage.attachedTo"] = {
    id: "voyage.attachedTo",
    kind: "relationship",
    name: "Attached to",
    sourceRef: "voyage.source",
    relationship: { attachment: true },
    automation: { coverage: "complete" },
  };
  defs["voyage.attachGear"] = {
    id: "voyage.attachGear",
    kind: "capability",
    name: "Attach",
    sourceRef: "voyage.source",
    capability: {
      activation: "voyage.eva",
      relationshipChange: { operation: "link", relationshipRef: "voyage.attachedTo" },
    },
    automation: { coverage: "complete" },
  };
  defs["voyage.gear"] = {
    id: "voyage.gear",
    kind: "protocol",
    name: "Gear",
    sourceRef: "voyage.source",
    appliesTo: "type",
    presentation: { section: true, order: 10 },
    mechanics: [{ kind: "grant", definitionRef: "voyage.attachGear" }],
    automation: { coverage: "complete" },
  };
  defs["voyage.tether"] = {
    id: "voyage.tether",
    kind: "type",
    name: "Safety Tether",
    sourceRef: "voyage.source",
    conformsTo: ["voyage.gear"],
    automation: { coverage: "complete" },
  };
  defs["voyage.oxygen"].conformsTo = ["voyage.supply"];
  const walk = defs["voyage.walk"];
  assert.throws(() => validate(file), /missing definition voyage\.action/);
  walk.capability.activation = "voyage.evaDeep";
  defs["voyage.ping"] = {
    ...walk,
    id: "voyage.ping",
    name: "Ping",
    capability: { activation: "voyage.signal", trigger: "On contact" },
  };
  (defs["voyage.scout"].mechanics ??= []).push({ kind: "grant", definitionRef: "voyage.ping" });
  const doc = start(validate(file));
  assert.deepEqual(
    sections(doc, "capability").map((s) => s.id),
    ["voyage.eva", "voyage.signal"],
  );
  assert.deepEqual(
    sections(doc, "resource").map((s) => s.id),
    ["voyage.supply"],
  );
  // sectionOf resolves transitive ancestor sections deterministically.
  assert.equal(sectionOf(defs["voyage.evaDeep"], doc)?.id, "voyage.eva");
  assert.equal(sectionOf(defs["voyage.walk"], doc)?.id, "voyage.eva");
  assert.equal(sectionOf(defs["voyage.oxygen"], doc)?.id, "voyage.supply");
  assert.equal(sectionOf(defs["voyage.crew"], doc), null);

  // Non-attachable type section conformers (voyage.spacer) stay in roots;
  // attachable types granting relationshipChange (voyage.tether) go to instances.
  const inferredFile = structuredClone(file);
  delete inferredFile.rules.definitions["voyage.system"].creation;
  const inferred = describe(validate(inferredFile));
  assert.deepEqual(inferred.fields.find((f) => f.kind === "types").refs, ["voyage.crew", "voyage.spacer"]);
  assert.deepEqual(inferred.fields.find((f) => f.kind === "instances").refs, ["voyage.tether"]);

  // presentation.section is rejected on non-protocols.
  const badSection = structuredClone(file);
  badSection.rules.definitions["voyage.oxygen"].presentation = { section: true };
  assert.throws(() => validate(badSection), /must be a protocol to set presentation\.section/);

  doc.character.identity.displayName = "Explorer";
  selectOptions(doc.character.build.advancement.selections, "voyage.job", ["voyage.scout"]);
  const result = resolve(initializeState(doc));
  assert.deepEqual(result.grantedBy["voyage.ping"], ["voyage.scout"]);
  assert.deepEqual(result.grantedBy["voyage.scout"], ["voyage.job"]);
  assert(result.conformances["voyage.ping"]["voyage.signal"]);

  // Reordering presentation.order updates section order without changing system.
  defs["voyage.signal"].presentation.order = 5;
  assert.deepEqual(
    sections(file, "capability").map((s) => s.id),
    ["voyage.signal", "voyage.eva"],
  );
  // Activation pointing to a resource-only protocol fails validation.
  walk.capability.activation = "voyage.supply";
  assert.throws(() => validate(file), /applies only to resource/);
  // Removed mechanicTypes / mechanicTypeRef fields are rejected by schema.
  walk.capability.activation = "voyage.eva";
  defs["voyage.system"].mechanicTypes = [{ id: "voyage.eva", name: "Excursions", kind: "capability" }];
  assert.throws(() => validate(file), /Unknown field "mechanicTypes"/);
  delete defs["voyage.system"].mechanicTypes;
  defs["voyage.oxygen"].mechanicTypeRef = "voyage.supply";
  assert.throws(() => validate(file), /Unknown field "mechanicTypeRef"/);
});

test("Origin creation fields can resolve options via optionFilter and protocols", () => {
  const file = structuredClone(rules);
  const defs = file.rules.definitions;
  defs["voyage.protocol.Origin"] = {
    id: "voyage.protocol.Origin",
    kind: "protocol",
    name: "Origin",
    sourceRef: "voyage.source",
    automation: { coverage: "complete" },
    appliesTo: "type",
  };
  defs["voyage.origin.Earther"] = {
    id: "voyage.origin.Earther",
    kind: "type",
    name: "Earther",
    sourceRef: "voyage.source",
    automation: { coverage: "complete" },
    conformsTo: ["voyage.protocol.Origin"],
  };
  defs["voyage.origin.Martian"] = {
    id: "voyage.origin.Martian",
    kind: "type",
    name: "Martian",
    sourceRef: "voyage.source",
    automation: { coverage: "complete" },
    conformsTo: ["voyage.protocol.Origin"],
  };
  defs["voyage.system"].creation.steps[0].fields.push({
    kind: "origin",
    slot: "voyage.origin",
    label: "Homeworld",
    optionFilter: { kind: "type", conformsTo: "voyage.protocol.Origin" },
  });
  const doc = start(validate(file));
  const originField = describe(doc).fields.find((f) => f.kind === "origin");
  assert.deepEqual(originField.refs, ["voyage.origin.Earther", "voyage.origin.Martian"]);
  assert.deepEqual(doc.character.build.origins, [
    { slot: "voyage.origin", definitionRef: "voyage.origin.Earther" },
  ]);

  // Empty match set is rejected at validation time
  const bad = structuredClone(file);
  bad.rules.definitions["voyage.origin.Earther"].conformsTo = [];
  bad.rules.definitions["voyage.origin.Martian"].conformsTo = [];
  assert.throws(() => validate(bad), /Incomplete origin/);
});
