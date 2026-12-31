import test from "node:test";
import assert from "node:assert/strict";
import { resolve, applyProposal } from "../src/resolver.mjs";
import { proposeUse } from "../src/events.mjs";
import { validate } from "../src/library.mjs";
import { addInstance, chooseTrack, describe, newId } from "../src/model.mjs";
import example from "../examples/valid/throwing.rolemodel.json" with { type: "json" };

const key = "ada.hammer";
const actor = (doc) => resolve(validate(doc)).instances[key];
const ref = (valueRef) => ({ kind: "reference", valueRef });
const lit = (value) => ({ kind: "literal", value });

function setup() {
  const doc = structuredClone(example);
  const defs = doc.rules.definitions["demo.core"].definitions;
  function define(id, kind, body) {
    defs[id] = { id, name: id, kind, automation: { coverage: "complete" }, ...body };
  }
  define("demo.attunedTo", "relationship", { relationship: {} });
  define("demo.charge", "value", { valueType: "integer" });
  define("demo.limit", "value", { valueType: "integer", default: 2 });
  define("demo.reserve", "resource", {
    resource: { currentValueRef: "demo.charge", maximumValueRef: "demo.limit", initial: "maximum" },
  });
  define("demo.attuned", "event", {});
  define("demo.awake", "effect", {});
  define("demo.attune", "capability", {
    capability: {
      activation: "demo.actions",
      relationshipChange: { operation: "link", relationshipRef: "demo.attunedTo" },
      costs: { "demo.charge": lit(1) },
      emits: ["demo.attuned"],
    },
  });
  const hammer = defs["demo.hammer"];
  hammer.mechanics = ["demo.reserve", "demo.attune"].map((definitionRef) => ({
    kind: "grant",
    definitionRef,
  }));
  hammer.on = [
    {
      eventRef: "demo.attuned",
      condition: ref("rolemodel.context.linked.demo.attunedTo"),
      startRef: "demo.awake",
    },
  ];
  return { doc, defs, define };
}

test("Track changes preserve personal gear and only auto-link simple starting gear", () => {
  const { doc, defs, define } = setup();
  define("demo.smith", "progression", { track: { instances: ["demo.hammer"] } });
  define("demo.other", "progression", { track: {} });
  defs["demo.attune"].presentation = { placement: "source" };
  doc.character.build.advancement = { steps: [], selections: [], attainedLevel: 0 };
  const model = describe(doc);
  const personal = structuredClone(doc.character.build.instances[key]);
  chooseTrack(doc, model, "demo.smith");
  const instances = doc.character.build.instances;
  const starter = Object.keys(instances).find((id) => id !== key);
  assert.deepEqual(instances[starter].links, { "demo.wieldedBy": doc.document.id });
  chooseTrack(doc, model, "demo.other");
  assert.deepEqual(instances, { [key]: personal });
});

test("Track auto-linking skips unavailable capabilities when capacity is full", () => {
  const { doc, defs, define } = setup();
  define("demo.hands", "value", { valueType: "integer", default: 1 });
  define("demo.handsUsed", "value", { valueType: "integer", default: 1 });
  defs["demo.wieldedBy"].relationship.capacityRef = "demo.hands";
  defs["demo.wieldedBy"].relationship.unitsRef = "demo.handsUsed";
  defs["demo.hammer"].mechanics.push({ kind: "grant", definitionRef: "demo.handsUsed" });
  define("demo.dual", "progression", {
    track: { instances: ["demo.hammer", "demo.hammer"] },
    mechanics: [{ kind: "grant", definitionRef: "demo.hands" }],
  });
  doc.character.build.advancement = { steps: [], selections: [], attainedLevel: 0 };
  delete doc.character.build.instances[key];
  const model = describe(doc);
  chooseTrack(doc, model, "demo.dual");
  const linked = Object.values(doc.character.build.instances).filter(
    (item) => item.links?.["demo.wieldedBy"] === doc.document.id,
  );
  assert.equal(linked.length, 1);
});

test("Character and equipment IDs work when only getRandomValues is available", (t) => {
  const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
  t.after(() => {
    if (original) Object.defineProperty(crypto, "randomUUID", original);
    else delete crypto.randomUUID;
  });
  Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
  const { doc } = setup();
  assert.match(newId(), /^hero\.[\da-f-]{36}$/);
  assert.match(addInstance(doc, "demo.hammer"), /^instance\.[\da-f-]{36}$/);
});

test("An independent link, its cost and event form one proposal and only the selected link is removed", () => {
  const { doc } = setup();
  const snapshot = structuredClone(doc);
  const initial = actor(doc);
  const proposal = proposeUse(doc, initial, "demo.attune");
  assert.deepEqual(doc, snapshot);
  assert.equal(proposal.changes["demo.charge"], 1);
  assert.deepEqual(proposal.effects, { "demo.awake": 0 });
  const attuned = applyProposal(doc, initial, proposal);
  const next = actor(attuned);
  assert.equal(next.capabilities["demo.attune"].available, false);
  assert(next.capabilities["demo.throw"]);
  const carried = applyProposal(attuned, next, proposeUse(attuned, next, "demo.unequip"));
  assert.deepEqual(carried.character.build.instances[key].links, { "demo.attunedTo": "demo.ada" });
  const final = actor(carried);
  assert.equal(final.context["rolemodel.context.attached"], false);
  assert.equal(final.context["rolemodel.context.linked.demo.attunedTo"], true);
  assert.equal(final.resources["demo.charge"].current, 1);
  assert(!final.capabilities["demo.throw"]);
  assert(final.capabilities["demo.equip"].available);
});

test("A failed event rolls back the link and its cost", () => {
  const { doc, defs } = setup();
  defs["demo.hammer"].on = [{ eventRef: "demo.attuned", emitRef: "demo.attuned" }];
  const before = structuredClone(doc);
  const initial = actor(doc);
  assert.throws(() => proposeUse(doc, initial, "demo.attune"), /Circular event/);
  assert.deepEqual(doc, before);
});

test("A protocol requirement blocks new links and permits removal of an existing link", () => {
  const { doc, defs } = setup();
  defs["demo.wieldedBy"].relationship.targetProtocolRef = "demo.melee";
  const root = resolve(validate(doc));
  assert(root.diagnostics.some((d) => d.code === "relationship.invalid"));
  const item = root.instances[key];
  const next = applyProposal(doc, item, proposeUse(doc, item, "demo.unequip"));
  assert.deepEqual(actor(next).capabilities["demo.equip"].reasons, ["Requires Melee weapon"]);
});

test("Unknown relationship definitions, dangling targets and cross-instance proposals are rejected", () => {
  const { doc, defs } = setup();
  const item = actor(doc);
  const proposal = proposeUse(doc, item, "demo.unequip");
  assert.throws(() => applyProposal(doc, resolve(doc), proposal), /Wrong relationship/);
  doc.character.build.instances[key].links["demo.attunedTo"] = "demo.missing";
  assert.throws(() => validate(doc), /invalid relationship target/);
  delete doc.character.build.instances[key].links["demo.attunedTo"];
  defs["demo.attune"].capability.relationshipChange.relationshipRef = "demo.limit";
  assert.throws(() => validate(doc), /requires relationship/);
});

test("Changing track preserves replacement and legacy equipment regardless of its identifier", () => {
  const { doc, defs, define } = setup();
  define("demo.smith", "progression", { track: { instances: ["demo.hammer"] } });
  define("demo.other", "progression", { track: {} });
  delete defs["demo.equip"].presentation;
  doc.character.build.advancement = { steps: [], selections: [], attainedLevel: 0 };
  const model = describe(doc);
  const items = doc.character.build.instances;
  delete items[key];
  chooseTrack(doc, model, "demo.smith");
  const [starter] = Object.keys(items);
  assert.equal(items[starter].links["demo.wieldedBy"], doc.document.id);
  assert.equal(items[starter].extensions["org.openrolemodel.starting-track"], "demo.smith");
  delete items[starter];
  const personal = addInstance(doc, "demo.hammer");
  const swapped = structuredClone(doc);
  chooseTrack(swapped, model, "demo.other");
  assert(swapped.character.build.instances[personal]);
  items["instance.starting.personal"] = { definitionRef: "demo.hammer", links: { "demo.wieldedBy": doc.document.id } };
  chooseTrack(doc, model, "demo.other");
  assert.deepEqual(Object.keys(items), [personal, "instance.starting.personal"]);
});
