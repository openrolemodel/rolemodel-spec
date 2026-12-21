import { proposeUse } from "../src/events.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { start, describe, initializeState, selectOptions } from "../prototype/model.mjs";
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

test("The loaded system defines supported mechanics, labels and group order", async () => {
  const { sheetView } = await import("../prototype/views.mjs");
  const file = structuredClone(rules);
  const defs = file.rules.definitions;
  const types = (defs["voyage.system"].mechanicTypes = [
    { id: "voyage.eva", name: "Excursions", kind: "capability" },
    { id: "voyage.supply", name: "Supplies", kind: "resource" },
    { id: "voyage.signal", name: "Signals", kind: "capability" },
  ]);
  defs["voyage.oxygen"].mechanicTypeRef = "voyage.supply";
  const walk = defs["voyage.walk"];
  assert.throws(() => validate(file), /requires a declared capability/);
  walk.capability.activation = "voyage.eva";
  defs["voyage.ping"] = {
    ...walk,
    id: "voyage.ping",
    name: "Ping",
    capability: { activation: "voyage.signal", trigger: "On contact" },
  };
  (defs["voyage.scout"].mechanics ??= []).push({ kind: "grant", definitionRef: "voyage.ping" });
  const doc = start(validate(file));
  doc.character.identity.displayName = "Explorer";
  selectOptions(doc.character.build.advancement.selections, "voyage.job", ["voyage.scout"]);
  const result = resolve(initializeState(doc));
  assert.deepEqual(result.grantedBy["voyage.ping"], ["voyage.scout"]);
  const render = () => sheetView(doc, describe(doc), result, false);
  assert.match(render(), /Excursions.*Signals.*On contact.*Supplies/s);
  assert.doesNotMatch(render(), /data-do="use"/);
  doc.rules.definitions["voyage.system"].mechanicTypes.reverse();
  assert.match(render(), /Signals.*Excursions/s);
  walk.capability.activation = "voyage.supply";
  assert.throws(() => validate(file), /requires a declared capability/);
  types.push(types[0]);
  assert.throws(() => validate(file), /Repeated mechanical type/);
});
