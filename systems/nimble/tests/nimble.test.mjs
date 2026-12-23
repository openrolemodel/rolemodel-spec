import { rolemodel } from "../rolemodel.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { catalog } from "../scripts/nimble-catalog.mjs";
import { compileSystem, maxHp, skillId } from "../scripts/nimble.mjs";
const { start, describe, chooseTrack, setStep, initializeState, nextRank, inventory } =
  await rolemodel("prototype/model.mjs");

const { validateSchema } = await rolemodel("src/schema.mjs");
const { semanticValidate } = await rolemodel("src/semantic.mjs");
const { resolve, matches } = await rolemodel("src/resolver.mjs");
const { proposeUse, proposeChange, proposeEvent } = await rolemodel("src/events.mjs");
const { applyProposal } = await rolemodel("src/resolver.mjs");
const { roll, rollable } = await rolemodel("prototype/rolls.mjs");
const { startOperation } = await rolemodel("src/operations.mjs");
const { resourceForm, proposeOverride } = await rolemodel("src/resource-actions.mjs");
const books = catalog();
const system = compileSystem(books);
const model = describe(system);
const { defs } = model;
function create(id, name = "Berserker") {
  const doc = start(system, id);
  doc.character.identity.displayName = "Traveller";
  doc.character.baseValues["nimble.training.Finesse"] = 4;
  chooseTrack(
    doc,
    model,
    model.tracks.find((k) => defs[k].name === name),
  );
  return initializeState(doc);
}
function add(doc, level, name = "Berserker", hp, skill, path, notes) {
  const plan = doc.character.build.advancement;
  const progressionRef = model.tracks.find((k) => defs[k].name === name);
  const progressionLevel = nextRank(plan, progressionRef, level);
  const step = { level, progressionRef, progressionLevel, inputs: {}, selections: [] };
  if (hp) step.inputs["nimble.hp"] = hp;
  if (skill) step.inputs["nimble.skill"] = skillId(skill);
  if (notes) step.recordedValues = { "rolemodel.level.notes": notes };
  const row = defs[progressionRef].milestones.find((m) => m.level === progressionLevel);
  const previous = plan.steps.flatMap((s) => s.selections ?? []);
  for (const id of row.choiceRefs ?? []) {
    const { optionFilter, distinctGroup } = defs[id].choice;
    const used = [...previous, ...step.selections]
      .filter((x) => distinctGroup && defs[x.choiceRef].choice.distinctGroup === distinctGroup)
      .flatMap((x) => x.optionRefs);
    const pick = model.ordered.find(
      (o) =>
        matches(o, optionFilter, defs) &&
        !used.includes(o.id) &&
        (o.kind !== "progression" || !path || path === o.name),
    );
    step.selections.push({ choiceRef: id, optionRefs: [pick.id] });
  }
  setStep(doc, step);
}

for (const hero of books.classes)
  test("Portable level plan • " + hero.name, () => {
    const heroDoc = create("hero.example", hero.name);
    for (let level = 2; level <= 20; level++) add(heroDoc, level, hero.name, 5, level % 2 ? "Lore" : "Might");
    const doc = JSON.parse(JSON.stringify(heroDoc));
    assert(validateSchema(doc), JSON.stringify(validateSchema.errors?.slice(0, 2)));
    assert.deepEqual(semanticValidate(doc).errors, []);
    for (let level = 1; level <= 20; level++) {
      const result = resolve(doc, { level });
      assert.deepEqual(
        result.diagnostics.filter((d) => d.severity === "error"),
        [],
      );
      assert.equal(result.values[maxHp], hero.startingHp + (level - 1) * 5);
      if (level === 2)
        assert.equal(result.values[skillId("Might")], doc.character.baseValues["nimble.stat.STR"] + 2);
      assert.equal(doc.character.build.advancement.attainedLevel, 1);
    }
  });

test("Unassigned future levels are legal, gaps in earned levels and duplicate steps are not", () => {
  const doc = create("hero.gap");
  add(doc, 3);
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
  assert.deepEqual(resolve(doc).gaps, []);
  assert.deepEqual(resolve(doc, { level: 2 }).gaps, [[2, 2]]);
  assert.deepEqual(resolve(doc, { level: 3 }).gaps, [[2, 2]]);
  const plan = doc.character.build.advancement;
  plan.attainedLevel = 2;
  assert(semanticValidate(doc).errors.some((e) => e.code === "advancement.nonContiguous"));
  plan.attainedLevel = 1;
  plan.steps.push(plan.steps.at(-1));
  assert(semanticValidate(doc).errors.some((e) => e.code === "advancement.order"));
});

if (!books.sample)
  test("Berserker 3 can reserve Commander 1 at level 5, preview, fill the gap or preserve a conflict", () => {
    const first = create("hero.scout");
    first.character.build.advancement.attainedLevel = 3;
    add(first, 2, "Berserker", 8, "Lore");
    add(first, 3, "Berserker", 9, "Lore", "Mountainheart");
    add(first, 5, "Commander", undefined, undefined, undefined, "Old plan");
    const id = "nimble.hero.commander";
    const doc = JSON.parse(JSON.stringify(first));
    assert(validateSchema(doc));
    assert.deepEqual(semanticValidate(doc).errors, []);
    assert.deepEqual(
      doc.character.build.advancement.steps.map((s) => s.level),
      [1, 2, 3, 5],
    );
    assert.equal(resolve(doc).progressionLevels[id], 0);
    const preview = resolve(doc, { level: 5 });
    assert.equal(preview.progressionLevels[id], 1);
    assert.equal(preview.progressionLevels["nimble.hero.berserker.mountainheart"], 3);
    assert.equal(preview.values[maxHp], 37);
    assert(preview.active.includes(id + ".level1.coordinatedStrike"));
    assert.deepEqual(preview.gaps, [[4, 4]]);
    assert.deepEqual(doc, first);
    const clash = structuredClone(first);
    add(clash, 4, "Commander", 6, "Lore");
    assert(validateSchema(clash));
    assert.deepEqual(semanticValidate(clash).errors, []);
    assert(semanticValidate(clash).warnings.some((w) => w.code === "advancement.rankConflict"));
    const warned = resolve(clash, { level: 5 });
    assert(warned.diagnostics.some((w) => w.code === "advancement.rankConflict" && w.severity === "warning"));
    assert.equal(warned.progressionLevels[id], 1);
    assert(!warned.active.includes(id + ".level2.commandersOrders"));
    assert.equal(clash.character.build.advancement.steps.at(-1).progressionLevel, 1);
    const fixed = structuredClone(clash);
    add(fixed, 4, "Mage", 6, "Lore");
    assert.deepEqual(semanticValidate(fixed).warnings, []);
    assert.deepEqual(resolve(fixed, { level: 5 }).gaps, []);
    assert.equal(resolve(fixed, { level: 5 }).values[maxHp], 43);
    assert.deepEqual(resolve(fixed).values, resolve(doc).values);
    assert.equal(
      fixed.character.build.advancement.steps.at(-1).recordedValues["rolemodel.level.notes"],
      "Old plan",
    );
  });

if (!books.sample)
  test("Subclass grants follow class level, not character level", () => {
    const doc = create("hero.wanderer");
    add(doc, 2, "Mage");
    add(doc, 3, "Mage");
    add(doc, 5, "Mage", undefined, undefined, "Chaos");
    assert(validateSchema(doc));
    assert.deepEqual(semanticValidate(doc).errors, []);
    const choice = "nimble.hero.mage.level3.path.choose";
    assert.equal(resolve(doc, { level: 3 }).selectionStatuses[choice], "future");
    assert.equal(resolve(doc, { level: 5 }).selectionStatuses[choice], "active");
    assert.equal(resolve(doc, { level: 5 }).progressionLevels["nimble.hero.mage"], 3);
    assert.equal(resolve(doc, { level: 5 }).progressionLevels["nimble.hero.berserker"], 1);
  });

if (!books.sample)
  test("Two casting tracks unlock their own mana at class level 2", () => {
    const doc = create("hero.caster", "Mage");
    add(doc, 2, "Mage");
    add(doc, 3, "Shepherd");
    add(doc, 4, "Shepherd");
    assert(validateSchema(doc));
    assert.deepEqual(semanticValidate(doc).errors, []);
    const first = resolve(doc, { level: 3 });
    assert.equal(first.resources["nimble.hero.mage.mana.current"].maximum, 9);
    assert(!first.resources["nimble.hero.shepherd.mana.current"]);
    const later = resolve(doc, { level: 4 });
    assert.equal(later.resources["nimble.hero.mage.mana.current"].maximum, 10);
    assert.equal(later.resources["nimble.hero.shepherd.mana.current"].maximum, 10);
    assert.deepEqual(
      later.diagnostics.filter((x) => x.severity === "error"),
      [],
    );
  });

test("Rank conflicts keep each choice and only grant the accepted step's inputs", () => {
  const doc = create("hero.pins");
  add(doc, 2, "Berserker", 4, "Lore");
  add(doc, 4, "Berserker", 9, "Lore", "Mountainheart");
  const plan = doc.character.build.advancement;
  const pin = structuredClone(plan.steps.at(-1));
  add(doc, 3, "Berserker", 5, "Lore", "Mountainheart");
  assert.deepEqual(semanticValidate(doc).errors, []);
  assert.equal(resolve(doc, { level: 4 }).values[maxHp], 29);
  assert.deepEqual(plan.steps.at(-1), pin);
  plan.steps.splice(2, 1);
  assert.equal(resolve(doc, { level: 4 }).values[maxHp], 33);
  plan.steps.at(-1).inputs["nimble.hp"] = 13;
  assert(semanticValidate(doc).errors.some((e) => e.code === "advancement.input"));
});

test("Rage is granted by its feature and tracks uses independently of Fury Dice", async () => {
  const doc = create("hero.rage");
  const before = resolve(doc);
  const key = "nimble.hero.berserker.rage";
  const [source] = before.grantedBy[key];
  assert.equal(defs[source].kind, "feature");
  assert.equal(defs[source].name, "Rage");
  const current = key + ".uses.current";
  assert.equal(before.resources[current].current, 1);
  const next = applyProposal(
    doc,
    before,
    proposeUse(doc, before, key, () => [{ id: "die.test", result: 3 }]),
  );
  const spent = resolve(next);
  assert.equal(spent.resources[current].current, 0);
  assert.equal(spent.capabilities[key].available, false);
  const reset = applyProposal(next, spent, proposeEvent(next, spent, "nimble.event.turn"));
  assert.equal(resolve(reset).resources[current].current, 1);
  assert.equal(resolve(doc).resources[current].current, 1);
});
if (!books.sample)
  test("A free reaction gets its limit from the character's Will", () => {
    const doc = create("hero.bard", "Songweaver");
    const result = resolve(doc);
    const key = Object.keys(result.capabilities).find((id) => defs[id].name === "Songweaver's Inspiration");
    assert.equal(defs[key].capability.activation, "nimble.activation.freeReaction");
    assert.equal(result.resources[key + ".uses.current"].maximum, 2 * result.values["nimble.stat.WIL"]);
    assert(
      result.responses.some((r) => r.resourceRef === key + ".uses" && r.eventRef === "nimble.event.safeRest"),
    );
  });

function withOrigins(ancestry, background) {
  const doc = create("hero.origins");
  for (const entry of doc.character.build.origins) {
    const name = entry.slot === "nimble.ancestry" ? ancestry : background;
    if (name) entry.definitionRef = model.ordered.find((d) => d.kind === "type" && d.name === name).id;
  }
  doc.character.state.values = {};
  return doc;
}

test("Stout stacks with background modifiers, scales with level and checks effective INT", () => {
  const doc = withOrigins("Dwarf");
  doc.character.baseValues["nimble.stat.INT"] = -1;
  const low = resolve(doc);
  assert.equal(low.resources["nimble.hitDice.current"].maximum, 3);
  assert.equal(low.resources["nimble.wounds.current"].maximum, books.sample ? 7 : 6);
  assert.equal(low.values["nimble.speed"], 5);
  assert(low.active.includes("nimble.language.common"));
  assert(!low.active.includes("nimble.language.dwarvish"));
  doc.character.baseValues["nimble.stat.INT"] = 0;
  const current = resolve(doc);
  assert.deepEqual(current.grantedBy["nimble.language.dwarvish"], ["nimble.ancestry.dwarf.trait"]);
  add(doc, 2, "Berserker", 5, "Might");
  assert.equal(resolve(doc, { level: 2 }).resources["nimble.hitDice.current"].maximum, 4);
  assert.equal(resolve(doc).resources["nimble.hitDice.current"].maximum, 3);
});

test("Language selections respect INT, granted languages and other selections", () => {
  const doc = withOrigins("Dwarf");
  const first = "nimble.language.elective.1",
    second = "nimble.language.elective.2";
  const opt = "nimble.language.elvish.learn";
  doc.character.baseValues["nimble.stat.INT"] = 2;
  doc.character.build.advancement.selections.push({ choiceRef: first, optionRefs: [opt] });
  const result = resolve(doc);
  assert.deepEqual(semanticValidate(doc).errors, []);
  assert(!result.decisions[first].eligibleRefs.includes("nimble.language.dwarvish.learn"));
  assert(!result.decisions[second].eligibleRefs.includes(opt));
  assert(result.active.includes("nimble.language.elvish"));
  doc.character.baseValues["nimble.stat.INT"] = 0;
  assert.equal(resolve(doc).selectionStatuses[first], "inapplicable");
  assert(!resolve(doc).active.includes("nimble.language.elvish"));
});

test("Safe Rest restores Hit Dice and HP and heals one Wound without mutating the original", async () => {
  const doc = withOrigins("Dwarf");
  const wounds = "nimble.wounds.current",
    dice = "nimble.hitDice.current";
  for (const n of [0, 1, 3]) {
    doc.character.state.values = { [wounds]: n, [dice]: 0, "nimble.hp.current": 1 };
    const { changes } = proposeEvent(doc, resolve(doc), "nimble.event.safeRest");
    assert.equal(changes[wounds], Math.max(0, n - 1));
    assert.equal(changes[dice], 3);
    assert.equal(changes["nimble.hp.current"], 20);
    assert.equal(doc.character.state.values[wounds], n);
  }
});

if (!books.sample)
  test("Other origins grant fixed bonuses, languages and limited abilities without applying situational effects", () => {
    const elf = resolve(withOrigins("Elf", "Survivalist"));
    assert.equal(elf.values["nimble.speed"], 7);
    assert.equal(elf.values["nimble.initiative.advantage"], true);
    assert.equal(elf.resources["nimble.hitDice.current"].maximum, 2);
    const giant = resolve(initializeState(withOrigins("Half-Giant", "Fearless")));
    assert.equal(giant.values["nimble.initiative"], giant.values["nimble.stat.DEX"] + 1);
    assert.equal(giant.values[skillId("Might")], giant.values["nimble.stat.STR"] + 2);
    assert.equal(giant.resources["nimble.ancestry.halfgiant.trait.use.uses.current"].current, 1);
    const rat = resolve(withOrigins("Ratfolk", "Devoted Protector"));
    assert.equal(rat.values["nimble.armor.adjustment"], 0);
    assert.equal(rat.resources["nimble.wounds.current"].maximum, 6);
    const orc = withOrigins("Orc", "Raised by Goblins");
    orc.character.baseValues["nimble.stat.INT"] = -1;
    assert.deepEqual(resolve(orc).grantedBy["nimble.language.goblin"], [
      "nimble.background.raisedbygoblins.trait",
    ]);
  });

test("Encounter boundaries start and end an effect without changing the original character", () => {
  const doc = create("hero.combat");
  const start = proposeEvent(doc, resolve(doc), "nimble.event.encounter");
  assert.deepEqual(start.effects, { "nimble.effect.combat": 0 });
  const active = applyProposal(doc, resolve(doc), start);
  assert(resolve(active).active.includes("nimble.effect.combat"));
  assert(!resolve(doc).active.includes("nimble.effect.combat"));
  const end = proposeEvent(active, resolve(active), "nimble.event.encounterEnd");
  assert.deepEqual(end.effects, {});
});

if (!books.sample) {
  test("Optimistic and Draconic Heritage recharge on actual transitions", () => {
    for (const [ancestry, key, after, event] of [
      ["Gnome", "nimble.hp.current", 20, "fullHP"],
      ["Dragonborn", "nimble.wounds.current", 1, "wound"],
    ]) {
      const doc = initializeState(withOrigins(ancestry, "Wild One"));
      if (ancestry === "Gnome") doc.character.state.values[key] = 18;
      const use = "nimble.ancestry." + ancestry.toLowerCase() + ".trait.use";
      const r = resolve(doc);
      const spent = applyProposal(doc, r, proposeUse(doc, r, use));
      const current = resolve(spent);
      assert(!current.capabilities[use].available);
      const proposal = proposeChange(spent, current, { changes: { [key]: after } });
      assert.deepEqual(proposal.events, ["nimble.event." + event]);
      assert.equal(proposal.changes[use + ".uses.current"], 1);
      assert.equal(proposeEvent(spent, current, "nimble.event.safeRest").changes[use + ".uses.current"], 1);
    }
  });

  test("A later Vanguard feature replenishes the original reserve independently of the round cost", () => {
    const doc = create("hero.command", "Commander");
    for (let level = 2; level <= 11; level++) add(doc, level, "Commander", 4, "Lore", "Vanguard");
    const id = "nimble.hero.commander.order.strike";
    const reserve = id + ".reserve.current";
    assert(!resolve(doc, { level: 10 }).events.includes("nimble.event.initiative"));
    doc.character.build.advancement.attainedLevel = 11;
    const r = resolve(initializeState(doc));
    assert(r.events.includes("nimble.event.initiative"));
    const next = applyProposal(doc, r, proposeUse(doc, r, id));
    const after = resolve(next);
    assert.equal(after.values[reserve], r.values[reserve] - 1);
    assert.equal(after.values[id + ".uses.current"], 0);
    const initiative = proposeEvent(next, after, "nimble.event.initiative");
    assert.equal(initiative.changes[reserve], r.values[reserve]);
    assert.equal(initiative.changes[id + ".uses.current"], undefined);
    assert.equal(defs[initiative.log[0].owner].name, "Survey the Battlefield");
    const round = proposeEvent(next, after, "nimble.event.round");
    assert.equal(round.changes[id + ".uses.current"], 1);
    assert.equal(round.changes[reserve], undefined);
  });
}

test("Weapon actions follow the attached instance, owner and preview", () => {
  let doc = create("hero.weapon");
  const axe = inventory(doc, model, resolve(doc)).find((row) => row.name === "Battleaxe").id;
  const action = "nimble.weapon.attack";
  const dagger = "instance.dagger";
  doc.character.build.instances[dagger] = { definitionRef: "nimble.weapon.dagger" };
  const equip = "nimble.action.equip",
    unequip = "nimble.action.unequip";
  const use = (subject, id) => {
    const actor = resolve(doc, { subject });
    return applyProposal(doc, actor, proposeUse(doc, actor, id));
  };
  const actors = resolve(doc).instances;
  assert.deepEqual(Object.keys(actors[axe].capabilities), ["nimble.action.carry", equip]);
  const mundane = Object.keys(actors).find((id) => id !== axe && id !== dagger);
  assert.throws(() => use(mundane, equip), /Unavailable/);
  const pending = proposeUse(doc, actors[dagger], equip);
  doc = use(axe, equip);
  assert.throws(() => applyProposal(doc, actors[dagger], pending), /no longer available/);
  assert.deepEqual(resolve(doc).instances[dagger].capabilities[equip].reasons, ["Insufficient Hands"]);
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
  const attack = () => resolve(doc).instances[axe].capabilities[action];
  assert.equal(attack().available, true);
  assert.equal(attack().properties.distance.value, 1);
  assert.equal(attack().properties.actionCost.value, 1);
  doc.character.baseValues["nimble.stat.STR"] = -1;
  const damage = attack().properties.damage.value;
  assert.deepEqual(damage, [{ kind: "dice", faces: 10, count: 1, modifier: -1, label: "Slashing" }]);
  assert.deepEqual(
    roll(damage, () => 0.99).map(({ dice, filters, group, size, faces, ...summary }) => summary),
    [{ rolls: [10], total: 9, modifier: -1, label: "Slashing" }],
  );
  assert(!rollable({ ...damage[0], count: 1001 }));
  assert.deepEqual(proposeUse(doc, resolve(doc).instances[axe], action).changes, {});
  const preview = resolve(doc, { level: 0 }).instances[axe];
  assert.throws(() => applyProposal(doc, preview, { changes: {} }), /projected/);
  doc = use(axe, unequip);
  assert.deepEqual(Object.keys(resolve(doc).instances[axe].capabilities), ["nimble.action.carry", equip]);
  doc = use(dagger, equip);
  assert.equal(
    resolve(doc).instances[dagger].capabilities["nimble.weapon.throw"].properties.distance.value,
    4,
  );
});

test("Source selectors and local enchantments compose without leaking between copies", () => {
  const doc = create("hero.dual");
  const root = doc.document.id;
  const d = doc.rules.definitions;
  d["demo.axe"] = {
    id: "demo.axe",
    kind: "protocol",
    name: "Axe",
    sourceRef: "nimble.book.core",
    automation: { coverage: "complete" },
  };
  d["nimble.weapon.handaxe"].conformsTo.push("demo.axe");
  d["nimble.hero"].mechanics = [
    ...d["nimble.hero"].mechanics,
    {
      kind: "modify",
      protocolRef: "nimble.protocol.attack",
      sourceProtocolRef: "demo.axe",
      attached: true,
      property: "bonus",
      phase: "add",
      operation: "add",
      priority: 1,
      value: { kind: "literal", value: 2 },
    },
  ];
  const fire = { kind: "dice", count: 1, faces: 6, label: "Fire" };
  d["demo.enchantment"] = {
    id: "demo.enchantment",
    kind: "type",
    name: "Flaming",
    sourceRef: "nimble.book.core",
    automation: { coverage: "complete" },
    mechanics: [
      {
        kind: "modify",
        protocolRef: "nimble.protocol.dealsDamage",
        property: "damage",
        phase: "collection",
        operation: "append",
        priority: 1,
        value: { kind: "literal", value: fire },
      },
    ],
  };
  doc.character.build.instances = {
    "item.first": {
      definitionRef: "nimble.weapon.handaxe",
      links: { "nimble.heldBy": root },
      typeRefs: ["demo.enchantment"],
    },
    "item.second": { definitionRef: "nimble.weapon.handaxe", links: { "nimble.heldBy": root } },
  };
  assert(validateSchema(doc), JSON.stringify(validateSchema.errors?.slice(0, 2)));
  assert.deepEqual(semanticValidate(doc).errors, []);
  const result = resolve(doc);
  const damage = (actor) => actor.capabilities["nimble.weapon.attack"].properties.damage.value;
  const first = damage(result.instances["item.first"]);
  assert.equal(first[0].modifier, result.values["nimble.stat.STR"] + 2);
  assert.deepEqual(first[1], fire);
  assert.deepEqual(damage(result.instances["item.second"]), first.slice(0, 1));
  doc.character.build.instances["item.second"].definitionRef = "nimble.weapon.dagger";
  assert.equal(
    damage(resolve(doc).instances["item.second"])[0].modifier,
    result.values["nimble.stat.DEX"],
  );
  delete d["nimble.weapon.attack"].propertyRefs.damage;
  assert(semanticValidate(doc).errors.some((e) => e.code === "protocol.property"));
});

test("Attack stat is selected per use from the active rules and drives damage", () => {
  const doc = create("hero.flexible");
  const axe = Object.keys(doc.character.build.instances).find(
    (k) => doc.character.build.instances[k].definitionRef === "nimble.weapon.battleaxe",
  );
  const item = doc.character.build.instances[axe];
  item.links = { "nimble.heldBy": doc.document.id };
  doc.character.baseValues["nimble.stat.STR"] = 3;
  doc.character.baseValues["nimble.stat.DEX"] = -1;
  const attack = "nimble.weapon.attack";
  const action = (context = {}) => resolve(doc, { subject: axe, context }).capabilities[attack];
  const normal = action().properties;
  assert.deepEqual(normal.attackStat.options, ["STR"]);
  assert.equal(normal.damage.value[0].modifier, 3);
  const dex = { [normal.attackStat.inputRef]: "DEX" };
  assert.equal(action(dex).available, null);
  const effect = {
    id: "demo.finesse",
    kind: "effect",
    name: "Finesse",
    sourceRef: "nimble.book.core",
    automation: { coverage: "complete" },
    mechanics: [
      {
        kind: "modify",
        attached: true,
        protocolRef: "nimble.protocol.attack",
        sourceProtocolRef: "nimble.protocol.twoHanded",
        property: "allowedAttackStats",
        phase: "collection",
        operation: "append",
        priority: 1,
        value: { kind: "literal", value: "DEX" },
      },
    ],
  };
  doc.rules.definitions[effect.id] = effect;
  doc.character.state.effects = { [effect.id]: 0 };
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
  const both = action().properties;
  assert.deepEqual(both.attackStat.options, ["STR", "DEX"]);
  assert.equal(both.attackStat.value, "STR");
  const selected = action(dex).properties;
  assert.equal(selected.attackStat.value, "DEX");
  assert.equal(selected.damage.value[0].modifier, -1);
  assert.equal(action().properties.damage.value[0].modifier, 3);
  doc.character.baseValues["nimble.stat.DEX"] = 2;
  assert.equal(action(dex).properties.damage.value[0].modifier, 2);
  Object.assign(effect.mechanics[0], {
    phase: "replace",
    operation: "set",
    value: { kind: "literal", value: ["DEX"] },
  });
  assert.equal(action().properties.attackStat.value, "DEX");
  assert.equal(action().properties.damage.value[0].modifier, 2);
  delete doc.character.state.effects[effect.id];
  assert.equal(action(dex).available, null);
  assert.equal(action().properties.attackStat.value, "STR");
});

test("Held rolls survive attacks and export, follow the selected stat, and spend independently", () => {
  let doc = create("hero.held");
  const key = "nimble.hero.berserker.furyDice.current",
    attack = "nimble.weapon.attack";
  const axe = Object.keys(doc.character.build.instances).find(
    (k) => doc.character.build.instances[k].definitionRef === "nimble.weapon.battleaxe",
  );
  doc.character.build.instances[axe].links = { "nimble.heldBy": doc.document.id };
  doc.rules.definitions["nimble.hero"].mechanics = [
    ...doc.rules.definitions["nimble.hero"].mechanics,
    {
      kind: "modify",
      attached: true,
      protocolRef: "nimble.protocol.attack",
      property: "allowedAttackStats",
      phase: "collection",
      operation: "append",
      priority: 1,
      value: { kind: "literal", value: "DEX" },
    },
  ];
  const held = () => resolve(doc).resources[key].dice;
  const use = (id, decide) => {
    const before = resolve(doc);
    doc = applyProposal(doc, before, proposeUse(doc, before, id, decide));
  };
  const event = (id, decide) => {
    const before = resolve(doc);
    doc = applyProposal(doc, before, proposeEvent(doc, before, id, decide));
  };
  const rage = "nimble.hero.berserker.rage",
    turn = "nimble.event.turn";
  assert.throws(() => use(rage, () => [{ id: "roll.bad", result: 5 }]), /Invalid die/);
  use(rage, () => [{ id: "roll.one", result: 3 }]);
  event("nimble.event.turnEnd");
  event(turn);
  use(rage, () => [{ id: "roll.two", result: 3 }]);
  assert.deepEqual(
    held().map((d) => d.result),
    [3, 3],
  );
  event("nimble.event.turnEnd");
  event(turn);
  use(rage, (q) => (q.operation === "roll" ? [{ id: "roll.three", result: 4 }] : ["roll.two", "roll.three"]));
  doc = JSON.parse(JSON.stringify(doc));
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
  const actor = resolve(doc).instances[axe];
  const { damage, attackStat } = actor.capabilities[attack].properties;
  assert.deepEqual(damage.value.slice(1), held());
  assert.deepEqual(
    roll(damage.value, () => 0).map((p) => p.total),
    [3, 3, 4],
  );
  const dex = resolve(doc, { subject: axe, context: { [attackStat.inputRef]: "DEX" } });
  assert.equal(dex.capabilities[attack].properties.damage.value.length, 1);
  assert.deepEqual(proposeUse(doc, actor, attack).changes, {});
  const spend = resourceForm(doc, resolve(doc), "nimble.hero.berserker.spendFuryDice");
  for (const selection of [[], ["roll.one"], ["roll.two", "roll.two"]])
    assert.throws(() => spend.preview({ spend: selection }), /Choose Fury Dice/);
  const both = spend.preview({ spend: ["roll.two", "roll.three"] });
  assert.equal(
    both.outputs.damageReduction,
    2 * resolve(doc).values["nimble.hero.berserker.furyDice.reduction"],
  );
  assert.deepEqual(both.after.values[key], []);
  assert.equal(both.after.capabilities["nimble.hero.berserker.spendFuryDice"].available, false);
  assert.equal(held().length, 2);
  doc = applyProposal(doc, resolve(doc), spend.preview({ spend: ["roll.three"] }).proposal);
  assert.deepEqual(
    held().map((d) => d.id),
    ["roll.two"],
  );
  event("nimble.event.encounterEnd");
  assert.deepEqual(held(), []);
  assert(!resolve(doc).effects["nimble.effect.raging"]);
});

test("Raging grants a turn die at level two and hitting zero clears the pool", () => {
  let doc = create("hero.turn");
  add(doc, 2, "Berserker", 5, "Might");
  doc.character.build.advancement.attainedLevel = 2;
  let before = resolve(doc);
  doc = applyProposal(
    doc,
    before,
    proposeUse(doc, before, "nimble.hero.berserker.rage", () => [{ id: "die.first", result: 1 }]),
  );
  before = resolve(doc);
  doc = applyProposal(
    doc,
    before,
    proposeEvent(doc, before, "nimble.event.turn", () => [{ id: "die.second", result: 4 }]),
  );
  before = resolve(doc);
  assert.deepEqual(
    before.resources["nimble.hero.berserker.furyDice.current"].dice.map((d) => d.result),
    [1, 4],
  );
  doc = applyProposal(doc, before, proposeChange(doc, before, { changes: { "nimble.hp.current": 0 } }));
  assert.deepEqual(resolve(doc).resources["nimble.hero.berserker.furyDice.current"].dice, []);
});

test("Grapple uses a per-attempt stat and relative size, spending an action even if the target saves", () => {
  let doc = create("hero.grapple");
  doc.character.baseValues["nimble.stat.DEX"] = -1;
  const id = "nimble.action.grapple";
  const actor = resolve(doc);
  const props = actor.capabilities[id].properties;
  assert.deepEqual(props.grappleStat.options, ["STR", "DEX"]);
  assert.equal(props.saveDC.value, 10 + actor.values["nimble.stat.STR"]);
  assert.equal(props.saveAdvantage.value, 0);
  assert.equal(props.failure.value, "Target is Grappled");
  assert.equal(props.movement.value, "Half speed");
  const attempt = (size) =>
    resolve(doc, {
      context: {
        [props.grappleStat.inputRef]: "DEX",
        [props.targetSize.inputRef]: size,
      },
    });
  const smaller = attempt("Smaller").capabilities[id].properties;
  assert.equal(smaller.failure.value, "Target is Grappled");
  assert.equal(smaller.movement.value, "Normal speed");
  const larger = attempt("Larger");
  assert.equal(larger.capabilities[id].properties.saveDC.value, 9);
  assert.equal(larger.capabilities[id].properties.failure.value, "You gain Riding");
  assert.equal(larger.capabilities[id].properties.movement.value, "With the target");
  doc = applyProposal(doc, larger, proposeUse(doc, larger, id));
  const next = resolve(doc);
  assert.equal(next.values["nimble.actions.current"], 2);
  assert.equal(next.capabilities[id].properties.saveAdvantage.value, 1);
  assert.equal(next.capabilities[id].properties.grappleStat.value, "STR");
});

test("Rushed attacks span methods and weapons. Reactions share actions but have separate limits", () => {
  let doc = create("hero.rushed");
  for (const name of ["dagger", "handaxe"])
    doc.character.build.instances["item." + name] = {
      definitionRef: "nimble.weapon." + name,
      links: { "nimble.heldBy": doc.document.id },
    };
  const actions = "nimble.actions.current",
    count = "nimble.attacks.current";
  const state = () => resolve(doc);
  function use(mode, weapon) {
    const actor = weapon ? state().instances["item." + weapon] : state();
    const id = weapon
      ? "nimble.weapon." +
        { attack: "attack", throw: "throw", opportunityattack: "opportunityAttack" }[mode]
      : "nimble.action." + mode;
    const p = proposeUse(doc, actor, id);
    doc = applyProposal(doc, actor, p);
  }
  const event = (key) => {
    const r = state();
    doc = applyProposal(doc, r, proposeEvent(doc, r, "nimble.event." + key));
  };
  const next = () =>
    state().instances["item.handaxe"].capabilities["nimble.weapon.attack"].properties.netAdvantage
      .value;
  assert.equal(next(), 0);
  use("attack", "dagger");
  assert.equal(next(), -1);
  use("throw", "dagger");
  assert.equal(next(), -2);
  assert.equal(state().capabilities["nimble.action.grapple"].properties.saveAdvantage.value, 2);
  use("attack", "handaxe");
  assert.equal(state().values[actions], 0);
  assert.throws(() => use("attack", "handaxe"), /Unavailable/);
  assert.throws(() => use("defend"), /Unavailable/);
  event("turnEnd");
  assert.equal(state().values[actions], 3);
  assert.equal(state().values[count], 0);
  assert.throws(() => use("attack", "handaxe"), /Unavailable/);
  assert.throws(() => use("opportunityattack", "dagger"), /Unavailable/);
  const thrown = state().instances["item.dagger"];
  const recover = resourceForm(doc, thrown, "nimble.weapon.thrown.supply.recover");
  doc = applyProposal(doc, thrown, recover.preview().proposal);
  use("opportunityattack", "dagger");
  assert.throws(() => use("opportunityattack", "handaxe"), /Unavailable/);
  assert.equal(state().values[count], 0);
  use("defend");
  if (state().events.includes("nimble.event.round")) event("round");
  assert.throws(() => use("defend"), /Unavailable/);
  assert.equal(state().capabilities["nimble.action.help"].available, true);
  event("turn");
  assert.equal(state().values[actions], 1);
  assert.throws(() => use("help"), /Unavailable/);
  assert.equal(next(), 0);
  use("attack", "handaxe");
  event("turnEnd");
  use("defend");
  use("help");
  assert.equal(state().values[actions], 1);
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
});

function fighting(name = "Berserker", weapon = "battleaxe") {
  const doc = create("hero.fight", name);
  const subject = "weapon.test";
  doc.character.build.instances[subject] = {
    definitionRef: "nimble.weapon." + weapon,
    links: { "nimble.heldBy": doc.document.id },
  };
  const actor = resolve(doc, { subject });
  const op = startOperation(
    doc,
    actor,
    ["javelins", "sling", "shortbow"].includes(weapon)
      ? "nimble.weapon.rangedAttack"
      : "nimble.weapon.attack",
  );
  return { doc, actor, op };
}

test("Attack resolution uses the kept die, preserves held dice and spends even on a miss", () => {
  let { doc, actor } = fighting();
  const root = resolve(doc);
  doc = applyProposal(
    doc,
    root,
    proposeUse(doc, root, "nimble.hero.berserker.rage", () => [{ id: "held.four", result: 4 }]),
  );
  actor = resolve(doc, { subject: actor.subject });
  const id = "nimble.weapon.attack";
  const op = startOperation(doc, actor, id);
  assert.equal(op.preview().adjustment, 0);
  const help = op.choices.find((c) => c.id === "help").key;
  const selected = { [help]: true };
  assert.equal(op.preview(selected).adjustment, 1);
  assert.equal(op.preview().adjustment, 0);
  const rolls = [0, 0.95, 0.97, 0.51];
  const random = () => rolls.shift();
  const crit = op.advance(selected, random).advance({}, random).advance();
  assert.equal(crit.outcome.id, "critical");
  assert.deepEqual(crit.parts[0].discarded, [1]);
  assert.deepEqual(
    crit.parts.slice(-2).flatMap((p) => p.rolls),
    [10, 6],
  );
  assert.equal(crit.total, 32);
  assert.deepEqual(crit.preview().propose().ownerProposal.events, [
    "nimble.event.hit",
    "nimble.event.critical",
  ]);
  assert.throws(() => op.advance({}, () => 0.99).advance({}, () => 0.99), /limit/);
  const miss = op
    .advance({}, () => 0)
    .advance()
    .advance();
  assert.equal(miss.outcome.id, "miss");
  assert.equal(miss.total, 0);
  const pending = miss.preview().propose();
  assert.equal(resolve(doc).values["nimble.actions.current"], 2);
  const next = resolve(applyProposal(doc, actor, pending));
  assert.equal(next.values["nimble.actions.current"], 1);
  assert.equal(next.values["nimble.attacks.current"], 1);
  assert.equal(next.resources["nimble.hero.berserker.furyDice.current"].dice[0].result, 4);
  const rushed = next.instances[actor.subject];
  const again = startOperation(applyProposal(doc, actor, pending), rushed, id);
  const samples = [0.95, 0];
  assert.equal(again.advance({}, () => samples.shift()).advance().outcome.id, "miss");
});

if (!books.sample) {
  test("Hunter chooses at most one Mark contribution for the current attack", () => {
    const { op } = fighting("Hunter", "shortbow");
    const [advantage, damage] = op.choices.filter((c) => c.group === "nimble.huntersMark");
    assert.equal(op.preview().entries.length, 0);
    assert.equal(op.preview({ [damage.key]: true }).bonus, 1);
    assert.equal(op.preview({ [advantage.key]: true }).adjustment, 1);
    assert.throws(() => op.advance({ [damage.key]: true, [advantage.key]: true }), /only one/);
  });
  test("Vicious Opportunist is opt-in after a melee hit and a changed critical activates Sneak Attack", () => {
    const { doc, actor, op } = fighting("The Cheat", "dagger");
    assert.equal(op.advance({}, () => 0).choices.length, 0);
    const stage = op.advance({}, () => 0.4);
    const key = stage.choices.find((c) => c.id === "opportunist").key;
    const plain = stage.advance().advance();
    assert.equal(plain.outcome.id, "hit");
    assert.equal(plain.preview().entries.length, 0);
    assert.throws(() => stage.advance({ [key]: 5 }), /valid die/);
    const changed = stage.advance({ [key]: 4 }, () => 0).advance({}, () => 0.5);
    assert.equal(changed.outcome.id, "critical");
    assert.equal(changed.parts.at(-1).total, 4);
    const next = resolve(applyProposal(doc, actor, changed.preview().propose()));
    for (const name of ["sneakAttack", "viciousOpportunist"])
      assert.equal(next.values["nimble.hero.thecheat.level1." + name + ".uses.current"], 0);
    assert.equal(next.values["nimble.actions.current"], 2);
  });
}

const woundsKey = "nimble.wounds.current",
  furyKey = "nimble.hero.berserker.furyDice.current",
  tempKey = "nimble.temporary.current";
const health = (doc, action = "damage") => resourceForm(doc, resolve(doc), "nimble.action." + action);
const incoming = (amount, critical = false) => ({ components: [{ amount, type: "Slashing" }], critical });
const modifyState = (doc, key, value) => {
  const actor = resolve(doc);
  return applyProposal(doc, actor, proposeOverride(doc, actor, key, value));
};
function ragingHero() {
  const doc = create("hero.tough"),
    actor = resolve(doc);
  return applyProposal(
    doc,
    actor,
    proposeUse(doc, actor, "nimble.hero.berserker.rage", () => [{ id: "die.test", result: 4 }]),
  );
}

test("One mixed hit can be mitigated before HP loss, Wounds and Rage consequences", () => {
  const doc = modifyState(ragingHero(), "nimble.hp.current", 5);
  const form = health(doc);
  const hit = incoming(3);
  hit.components.push({ type: "Fire", amount: 4 });
  const plain = form.preview(hit);
  assert(plain.after.active.includes("nimble.dying"));
  assert.equal(plain.after.resources["nimble.actions.current"].maximum, 1);
  assert.equal(plain.after.values[woundsKey], 1);
  assert.equal(plain.after.values[furyKey].length, 0);
  assert(!plain.after.active.includes("nimble.effect.raging"));
  const key = form.contributions.find((c) => c.useRef === "nimble.hero.berserker.spendFuryDice").key;
  const defended = form.preview(hit, { [key]: { spend: ["die.test"] } });
  assert.equal(defended.after.values["nimble.hp.current"], 2);
  assert.equal(defended.after.values[woundsKey], 0);
  assert(defended.after.active.includes("nimble.effect.raging"));
  assert(!defended.after.active.includes("nimble.dying"));
  assert.equal(defended.after.values[furyKey].length, 0);
  assert.throws(() => form.preview(hit, { [key]: { spend: ["die.test", "die.test"] } }));
  assert.equal(resolve(doc).resources[furyKey].current, 1);
  assert.equal(resolve(doc).values["nimble.hp.current"], 5);
});
test("Damage at zero is a single incident, healing removes Dying and corrections skip game events", () => {
  const doc = modifyState(ragingHero(), "nimble.hp.current", 0),
    actor = resolve(doc);
  assert(actor.active.includes("nimble.dying"));
  assert(actor.active.includes("nimble.effect.raging"));
  assert.equal(actor.values[woundsKey], 0);
  const hit = incoming(3, true);
  hit.components.push({ type: "Poison", amount: 7 });
  assert.equal(health(doc).preview(hit).after.values[woundsKey], 3);
  assert.equal(health(doc).preview(incoming(1)).after.values[woundsKey], 2);
  const temp = modifyState(doc, tempKey, 10);
  const absorbed = health(temp).preview(hit);
  assert.equal(absorbed.after.values[tempKey], 0);
  assert.equal(absorbed.after.values[woundsKey], 0);
  const hurt = applyProposal(doc, actor, health(doc).preview(hit).proposal);
  const healed = health(hurt, "heal").preview({ amount: 8 }).after;
  assert.equal(healed.values[woundsKey], 3);
  assert(!healed.active.includes("nimble.dying"));
  assert.equal(healed.resources["nimble.actions.current"].maximum, 3);
  for (const n of [-1, 1.5, 999]) assert.throws(() => modifyState(doc, "nimble.hp.current", n));
  assert.throws(() => modifyState(doc, "nimble.hp.maximum", 9));
  const die = actor.values[furyKey][0];
  assert.throws(() => modifyState(doc, furyKey, [{ ...die, result: 5 }]));
  assert.throws(() => modifyState(doc, furyKey, [die, die]));
  assert.throws(() => modifyState(doc, furyKey, [{ ...die, faces: 6 }]));
});
test("Defend consumes its own reaction and one action, only if selected", () => {
  let doc = create("hero.defender");
  const r = resolve(doc);
  doc = applyProposal(doc, r, proposeEvent(doc, r, "nimble.event.turnEnd"));
  const form = health(doc);
  const key = form.contributions.find((c) => c.name === "Defend").key;
  const p = form.preview(incoming(6), { [key]: 4 });
  assert.equal(p.total, 2);
  assert.equal(p.after.resources["nimble.actions.current"].current, 2);
  assert.equal(p.after.capabilities["nimble.action.defend"].available, false);
  assert.equal(form.preview(incoming(6)).after.resources["nimble.actions.current"].current, 3);
});
if (!books.sample)
  test("Stormborn reduces only Lightning and reports each component", () => {
    const doc = create("hero.storm", "Stormshifter");
    for (let i = 2; i <= 8; i++) add(doc, i, "Stormshifter", 5, "Lore");
    doc.character.build.advancement.attainedLevel = 8;
    const p = health(doc).preview({
      components: [
        { amount: 6, type: "Lightning" },
        { amount: 7, type: "Fire" },
      ],
      critical: false,
    });
    assert.deepEqual(
      p.rows.map((row) => row.amount),
      [3, 7],
    );
    assert.equal(p.total, 10);
  });
test("Manual rolls request extra dice and critical follow-ups without rerolling held dice", () => {
  const { op } = fighting();
  const calls = [];
  const provider = {
    request: (request) => {
      calls.push(request);
      return request.purpose === "draw" ? [3] : [1, 10];
    },
  };
  const rolled = op
    .advance({ [op.choices.find((c) => c.id === "help").key]: true }, provider)
    .advance({}, provider)
    .advance();
  assert.equal(rolled.total, 15);
  assert.deepEqual(
    calls.map((c) => [c.purpose, c.count, c.faces]),
    [
      ["roll", 2, 10],
      ["draw", 1, 10],
    ],
  );
  for (const faces of [[0], [11], [2, 3], [], [1.5]])
    assert.throws(() => op.advance({}, { request: () => faces }), /results/);
});

test("A Dying weapon attack rolls a separate STR save, Enduring Rage removes that check", () => {
  let { doc, actor } = fighting();
  const id = "nimble.weapon.attack";
  doc = modifyState(doc, "nimble.hp.current", 0);
  actor = resolve(doc, { subject: actor.subject });
  const op = startOperation(doc, actor, id);
  const calls = [];
  const result = op
    .advance(
      {},
      {
        request: (q) => {
          calls.push(q.faces);
          return q.faces === 20 ? [1, 3] : [7];
        },
      },
    )
    .advance()
    .advance();
  assert.deepEqual(calls, [20, 10]);
  assert.equal(result.total, 9);
  assert.equal(resolve(applyProposal(doc, actor, result.preview().propose())).values[woundsKey], 1);

  // Natural 1 fails even with high STR; natural 20 passes even with low STR.
  const strongDoc = structuredClone(doc);
  strongDoc.character.baseValues["nimble.stat.STR"] = 100;
  const strongRes = startOperation(strongDoc, resolve(strongDoc, { subject: actor.subject }), id)
    .advance({}, { request: (q) => (q.faces === 20 ? [1, 1] : [5]) })
    .advance()
    .advance();
  assert.equal(strongRes.preview().entries.find((e) => e.check).test.outcome.id, "failure");
  assert(strongRes.preview().base.owner.events.includes("nimble.event.failedDyingSave"));

  const weakDoc = structuredClone(doc);
  weakDoc.character.baseValues["nimble.stat.STR"] = -100;
  const weakRes = startOperation(weakDoc, resolve(weakDoc, { subject: actor.subject }), id)
    .advance({}, { request: (q) => (q.faces === 20 ? [20, 20] : [5]) })
    .advance()
    .advance();
  assert.equal(weakRes.preview().entries.find((e) => e.check).test.outcome.id, "success");
  assert(!weakRes.preview().base.owner?.events?.includes("nimble.event.failedDyingSave"));

  for (let n = 2; n <= 4; n++) add(doc, n, "Berserker", 5, "Might", "Mountainheart");
  doc.character.build.advancement.attainedLevel = 4;
  const next = resolve(doc);
  assert.equal(next.resources["nimble.actions.current"].maximum, 2);
  assert(!startOperation(doc, next.instances[actor.subject], id).choices.some((c) => c.check));
});
test("Hit Dice are bounded and healing uses Strength and respects maximum HP", () => {
  const doc = modifyState(create("hero.rest"), "nimble.hp.current", 8);
  const use = health(doc, "spendHitDice");
  assert.equal(use.inputs[0].faces, 12);
  assert.throws(() => use.preview({ amount: 13 }));
  const p = use.preview({ amount: 4 });
  assert.equal(p.after.values["nimble.hp.current"], 14);
  assert.equal(p.after.values["nimble.hitDice.current"], 0);
  assert.equal(health(doc, "camp").preview().after.values["nimble.hp.current"], 20);
});

test("Rapier drops the leftmost tied low die, then uses the first survivor and keeps bonus dice separate", () => {
  const { op } = fighting("Berserker", "rapier");
  const key = op.choices.find((c) => c.id === "help").key;
  assert.equal(op.preview({ [key]: true }).firstGroup.size, 3);
  const run = (faces) => op.advance({ [key]: true }, { request: () => faces });
  const first = run([2, 4, 2]);
  assert.deepEqual(
    first.parts[0].dice.map((d) => [d.kept, d.selections.map((s) => s.name)]),
    [
      [false, []],
      [true, ["Primary"]],
      [true, []],
    ],
  );
  const extra = [4, 3];
  const crit = first.advance({}, { request: () => [extra.shift()] });
  assert.equal(crit.outcome.id, "critical");
  assert.equal(crit.total, first.total + 7);
  assert.equal(new Set(crit.parts.flatMap((p) => p.dice.map((d) => d.id))).size, 5);
  assert.equal(run([1, 2, 4]).advance().outcome.id, "hit");
  assert.equal(run([1, 1, 4]).advance().outcome.id, "miss");
});

test("A situational change stacks with Help for this attack only", () => {
  const { doc, actor, op } = fighting("Berserker", "rapier");
  const id = "nimble.weapon.attack";
  const adjust = (situational) => startOperation(doc, actor, id, { situational });
  const help = { [op.choices.find((c) => c.id === "help").key]: true };
  assert.equal(adjust(-1).preview(help).firstGroup.size, 2);
  const roll = adjust(-2).advance(help, { request: () => [2, 4, 3] });
  assert.deepEqual(roll.parts[0].rolls, [2, 3]);
  const settled = roll.advance().advance().preview();
  assert.equal(settled.adjustment, -1);
  assert.equal(settled.situational, -2);
  assert.equal(op.preview().adjustment, 0);
  assert.throws(() => adjust(0.25));
  assert.throws(() => adjust(1000).preview(), /limit/);
});

test("Take Damage invokes the granted resource action once and commits its costs with the hit", () => {
  const id = "nimble.hero.berserker.spendFuryDice";
  const doc = modifyState(
    ragingHero(),
    furyKey,
    [2, 4].map((result) => ({ kind: "rolledDie", faces: 4, id: "die.d" + result, result })),
  );
  const form = health(doc),
    trigger = form.contributions.find((c) => c.useRef === id);
  const values = { spend: ["die.d4", "die.d2"] };
  const standalone = resourceForm(doc, resolve(doc), "nimble.hero.berserker.spendFuryDice").preview(values);
  const hit = incoming(8);
  hit.components.push({ type: "Fire", amount: 4 });
  const combined = form.preview(hit, { [trigger.key]: values });
  assert.equal(combined.total, 12 - standalone.outputs.damageReduction);
  assert.equal(combined.trace.filter((t) => t.name === trigger.name).length, 1);
  assert.equal(resolve(doc).values[furyKey].length, 2);
  const next = applyProposal(doc, resolve(doc), combined.proposal);
  assert.deepEqual(resolve(next).values[furyKey], []);
  assert.equal(
    resolve(next).values["nimble.hp.current"],
    resolve(doc).values["nimble.hp.current"] - combined.total,
  );
  assert(!health(next).contributions.some((c) => c.useRef === id));
  assert.throws(() => health(next).preview(hit, { [trigger.key]: values }), /Unknown contribution/);
});

test("A read-only selection can reuse the selected face in both entry points without spending it", () => {
  const doc = ragingHero(),
    id = "nimble.hero.berserker.spendFuryDice";
  const d = describe(doc).defs[id];
  d.name = "Borrow a face";
  const action = d.capability.resourceAction;
  action.changes = [];
  action.outputs.damageReduction = {
    kind: "operator",
    operator: "sum",
    args: [{ kind: "reference", valueRef: "rolemodel.context.operation.spend.results" }],
  };
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
  const values = { spend: ["die.test"] };
  const standalone = resourceForm(doc, resolve(doc), "nimble.hero.berserker.spendFuryDice").preview(values);
  assert.equal(standalone.outputs.damageReduction, 4);
  assert.equal(standalone.after.values[furyKey].length, 1);
  const form = health(doc),
    choice = form.contributions.find((c) => c.name === d.name);
  const next = form.preview(incoming(6), { [choice.key]: values });
  assert.equal(next.total, 2);
  assert.equal(next.after.values[furyKey].length, 1);
  action.changes = [{ operation: "remove", resourceRef: "nimble.hp", inputId: "spend" }];
  d.contributions[0].stage = "missing";
  delete action.outputs.damageReduction;
  const codes = semanticValidate(doc).errors.map((e) => e.code);
  for (const code of ["action.remove", "contribution.stage", "contribution.output"]) assert(codes.includes(code));
});

test("Ammunition is local to each weapon and spent once per committed shot, including misses", () => {
  for (const [weapon, max] of [
    ["javelins", 4],
    ["sling", 20],
    ["shortbow", 20],
  ]) {
    const { doc, actor, op } = fighting("Berserker", weapon);
    const id = "nimble.weapon." + weapon,
      key = "nimble.weapon.ammo.current";
    const second = "weapon.second";
    doc.character.build.instances[second] = { definitionRef: id };
    const pending = op
      .advance({}, () => 0)
      .advance()
      .advance()
      .preview()
      .propose();
    assert.equal(resolve(doc, { subject: actor.subject }).values[key], max);
    const updated = JSON.parse(JSON.stringify(applyProposal(doc, actor, pending)));
    assert(validateSchema(updated));
    assert.deepEqual(semanticValidate(updated).errors, []);
    const shot = resolve(updated);
    assert.equal(shot.instances[actor.subject].values[key], max - 1);
    assert.equal(shot.instances[second].values[key], max);
    assert.equal(shot.values["nimble.actions.current"], 2);
    const item = shot.instances[actor.subject];
    const empty = applyProposal(updated, item, proposeOverride(updated, item, key, 0));
    const dry = resolve(empty, { subject: item.subject });
    assert.equal(dry.capabilities["nimble.weapon.rangedAttack"].available, false);
    const reload = resourceForm(empty, dry, "nimble.weapon.ammo.restock");
    const next = resolve(applyProposal(empty, dry, reload.preview({ amount: 2 }).proposal));
    assert.equal(next.instances[item.subject].values[key], 2);
    assert.equal(next.instances[item.subject].capabilities["nimble.weapon.rangedAttack"].available, true);
    assert.equal(next.values["nimble.actions.current"], 2);
  }
});

function eventFor(doc, name) {
  const actor = resolve(doc);
  return applyProposal(doc, actor, proposeEvent(doc, actor, "nimble.event." + name));
}
function rollAction(doc, actor, name, face, faces = 20) {
  const result = startOperation(doc, actor, "nimble.action." + name)
    .advance({}, () => (face - 0.5) / faces)
    .advance()
    .advance();
  return { result, commit: () => applyProposal(doc, actor, result.preview().propose()) };
}
test("Assess checks the chosen skill, spends attempts on failure and restores them by encounter", () => {
  let doc = create("hero.assess");
  const properties = (actor) => actor.capabilities["nimble.action.assess"].properties;
  const props = properties(resolve(doc));
  const actor = resolve(doc, {
    context: { [props.skill.inputRef]: "Finesse", [props.intent.inputRef]: "Anticipate Danger" },
  });
  assert.match(properties(actor).effect.value, /against you/);
  const required = 12 - actor.values["nimble.skill.Finesse"];
  assert.equal(rollAction(doc, actor, "assess", required).result.outcome.id, "success");
  const failed = rollAction(doc, actor, "assess", required - 1);
  assert.equal(failed.result.outcome.name, "Failure");
  doc = failed.commit();
  assert.equal(resolve(doc).values["nimble.actions.current"], 2);
  assert.deepEqual(resolve(doc).values["nimble.assess.used.current"], ["Finesse"]);
  assert(!properties(resolve(doc)).skill.options.includes("Finesse"));
  doc = eventFor(eventFor(doc, "turnEnd"), "turn");
  assert(!properties(resolve(doc)).skill.options.includes("Finesse"));
  for (const resetEvent of ["encounter", "encounterEnd", "safeRest"]) {
    let spent = doc;
    for (const s of properties(resolve(spent)).skill.options) {
      spent = eventFor(eventFor(spent, "turnEnd"), "turn");
      const current = resolve(spent, { context: { [props.skill.inputRef]: s } });
      spent = rollAction(spent, current, "assess", 1).commit();
    }
    const exhausted = resolve(spent);
    assert.equal(exhausted.capabilities["nimble.action.assess"].available, false);
    assert.deepEqual(
      exhausted.diagnostics.filter((d) => d.severity === "error"),
      [],
    );
    const restored = eventFor(spent, resetEvent);
    assert.deepEqual(resolve(restored).values["nimble.assess.used.current"], []);
    assert.deepEqual(properties(resolve(restored)).skill.options, props.skill.options);
  }
  doc = eventFor(doc, "encounter");
  assert.deepEqual(properties(resolve(doc)).skill.options, props.skill.options);
});

test("Cover, Full Cover and Hidden grant advantage on just the first attack", () => {
  let doc = create("hero.hide");
  const hero = resolve(doc);
  assert.equal(hero.capabilities["nimble.action.hide"].properties.dc.value, 15);
  const hidden = "nimble.effect.hidden";
  assert(!Object.hasOwn(resolve(rollAction(doc, hero, "hide", 1).commit()).effects, hidden));
  const full = applyProposal(doc, hero, proposeUse(doc, hero, "nimble.action.hideFull"));
  assert(Object.hasOwn(resolve(full).effects, hidden));
  assert.equal(resolve(full).values["nimble.actions.current"], 2);
  doc = rollAction(doc, hero, "hide", 20).commit();
  const actor = resolve(doc);
  assert.equal(startOperation(doc, actor, "nimble.action.unarmed").preview().adjustment, 1);
  doc = rollAction(doc, actor, "unarmed", 2, 4).commit();
  assert(!Object.hasOwn(resolve(doc).effects, hidden));
  assert.equal(startOperation(doc, resolve(doc), "nimble.action.unarmed").preview().adjustment, -1);
  const revealed = resolve(doc);
  doc = applyProposal(doc, revealed, proposeUse(doc, revealed, "nimble.action.remainHidden"));
  assert(Object.hasOwn(resolve(doc).effects, hidden));
  assert(!resolve(doc).capabilities["nimble.action.remainHidden"]);
  doc = rollAction(doc, resolve(doc), "unarmed", 1, 4).commit();
  assert(!Object.hasOwn(resolve(doc).effects, hidden));
  assert(!resolve(doc).capabilities["nimble.action.remainHidden"]);
});

test("Free Action has its own use and Interpose can combine with Defend", () => {
  let doc = create("hero.reactions");
  const use = (name) => {
    const actor = resolve(doc);
    doc = applyProposal(doc, actor, proposeUse(doc, actor, "nimble.action." + name));
  };
  use("free");
  assert.throws(() => use("free"), /Unavailable/);
  assert.equal(resolve(doc).values["nimble.actions.current"], 3);
  doc = eventFor(doc, "turnEnd");
  const caps = resolve(doc).capabilities;
  assert.equal(caps["nimble.action.interpose"].properties.distance.value, 2);
  assert.equal(caps["nimble.action.defend"].properties.armor.value, resolve(doc).values["nimble.stat.DEX"]);
  use("interpose");
  assert.throws(() => use("interpose"), /Unavailable/);
  use("defend");
  use("help");
  assert.equal(resolve(doc).values["nimble.actions.current"], 0);
  doc = eventFor(doc, "turn");
  use("free");
});

test("Unarmed strikes check a d4, deal fixed base damage and share opportunity uses with weapons", () => {
  let { doc } = fighting();
  const hero = resolve(doc);
  assert.equal(rollAction(doc, hero, "unarmed", 1, 4).result.total, 0);
  for (const face of [2, 3, 4])
    assert.equal(rollAction(doc, hero, "unarmed", face, 4).result.total, 1 + hero.values["nimble.stat.STR"]);
  const raging = applyProposal(
    doc,
    hero,
    proposeUse(doc, hero, "nimble.hero.berserker.rage", () => [{ id: "die.four", result: 4 }]),
  );
  assert.equal(
    rollAction(raging, resolve(raging), "unarmed", 3, 4).result.total,
    5 + hero.values["nimble.stat.STR"],
  );
  doc = eventFor(doc, "turnEnd");
  const actor = resolve(doc);
  assert.equal(startOperation(doc, actor, "nimble.action.unarmedOpportunity").preview().adjustment, -1);
  doc = rollAction(doc, actor, "unarmedOpportunity", 2, 4).commit();
  const next = resolve(doc);
  assert.equal(
    next.instances["weapon.test"].capabilities["nimble.weapon.opportunityAttack"].available,
    false,
  );
  assert.equal(next.values["nimble.attacks.current"], 0);
  assert.equal(next.values["nimble.actions.current"], 2);
});

test("Inline YAML selection and formula work both standalone and inside Take Damage", async () => {
  const { compileModule } = await rolemodel("src/authoring.mjs");
  const source = `
capability SpendFuryDice:
  name: Spend Fury Dice

  contributions:
    - id: reduceDamage
      actionRef: TakeDamage
      stage: reduction
      participation: optional
      useRef: self
      value: =incomingDamage - $use.outputs.damageReduction

  inputs:
    spend:
      type: selection
      resourceRef: FuryDice
      minimum: 1

  changes:
    - operation: remove
      resourceRef: FuryDice
      inputId: spend

  outputs:
    damageReduction: =count(spend) * max(0, STR + DEX)
`;
  const doc = compileModule(ragingHero(), source, {
    activation: "nimble.activation.triggered",
    aliases: {
      SpendFuryDice: "nimble.hero.berserker.spendFuryDice",
      TakeDamage: "nimble.action.damage",
      incomingDamage: "rolemodel.context.operation.value",
      FuryDice: "nimble.hero.berserker.furyDice",
      STR: "nimble.stat.STR",
      DEX: "nimble.stat.DEX",
    },
  });
  const actor = resolve(doc);
  const expected = Math.max(0, actor.values["nimble.stat.STR"] + actor.values["nimble.stat.DEX"]);
  const fields = { spend: ["die.test"] };
  const spend = resourceForm(doc, resolve(doc), "nimble.hero.berserker.spendFuryDice");
  assert.equal(spend.inputs[0].name, "Fury Dice");
  assert.equal(spend.preview(fields).outputs.damageReduction, expected);
  const damage = health(doc);
  const trigger = damage.contributions.find((c) => c.useRef === "nimble.hero.berserker.spendFuryDice");
  const result = damage.preview(incoming(8), { [trigger.key]: fields });
  assert.equal(result.total, 8 - expected);
  assert.equal(result.after.values[furyKey].length, 0);
  assert.equal(actor.values[furyKey].length, 1);
});

test("Hero grants belong to the type, not the system or standard monsters", () => {
  const doc = create("hero.grants");
  for (const stat of ["STR", "DEX", "INT", "WIL"]) assert.equal(doc.aliases[stat], "nimble.stat." + stat);
  const hero = resolve(doc);
  for (const key of [
    "grapple",
    "hide",
    "assess",
    "move",
    "unarmed",
    "help",
    "defend",
    "interpose",
    "unarmedOpportunity",
  ]) {
    assert.deepEqual(hero.grantedBy["nimble.action." + key], ["nimble.hero"]);
  }
  assert(!hero.capabilities["nimble.monster.move"]);
  doc.character = {
    identity: { displayName: "Scout" },
    baseValues: {},
    state: { values: {} },
    build: { typeRefs: [], origins: [], instances: {} },
  };
  assert.deepEqual(resolve(doc).capabilities, {});
  doc.character.build.typeRefs.push("nimble.monster");
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
  const monster = resolve(doc);
  assert.deepEqual(monster.diagnostics, []);
  assert.deepEqual(
    Object.keys(monster.capabilities).sort(),
    ["move", "moveAgain", "retryAttack", "retryMove"].map((k) => "nimble.monster." + k),
  );
  assert.deepEqual(Object.keys(monster.resources).sort(), [
    "nimble.monster.attack.current",
    "nimble.monster.movement.current",
  ]);
  assert.equal(monster.capabilities["nimble.monster.move"].properties.distance.value, 6);
  assert(!monster.active.includes("nimble.language.common"));
  assert(!monster.events.includes("nimble.event.safeRest"));
  const moved = applyProposal(doc, monster, proposeUse(doc, monster, "nimble.monster.move"));
  const before = resolve(moved);
  assert(!before.capabilities["nimble.monster.retryMove"].available);
  const roll = startOperation(moved, before, "nimble.monster.retryAttack");
  assert.equal(roll.preview().firstGroup.faces, 20);
  const done = roll
    .advance({}, () => 0.5)
    .advance()
    .advance();
  assert.equal(done.total, 11);
  const spent = applyProposal(moved, before, done.preview().propose());
  assert(!resolve(spent).capabilities["nimble.monster.moveAgain"].available);
  const next = resolve(eventFor(spent, "turn"));
  assert(next.capabilities["nimble.monster.move"].available);
  assert(next.capabilities["nimble.monster.moveAgain"].available);
});

test("Stat-block attacks and movement alternatives share only their own monster's allowance", async () => {
  const { compileModule } = await rolemodel("src/authoring.mjs");
  let doc = compileModule(
    create("hero.host"),
    `
sourceRef: nimble.book.gmg
type test.scout:
  grants: [test.stab]
capability test.stab:
  activation: nimble.activation.monster
  conformsTo: [nimble.protocol.spendsMonsterAttack]
`,
  );
  for (const key of ["test.first", "test.second"])
    doc.character.build.instances[key] = { definitionRef: "test.scout", typeRefs: ["nimble.monster"] };
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
  function use(subject, key) {
    const actor = resolve(doc, { subject });
    doc = applyProposal(doc, actor, proposeUse(doc, actor, key));
  }
  use("test.first", "test.stab");
  assert.throws(() => use("test.first", "nimble.monster.moveAgain"), /Unavailable/);
  use("test.first", "nimble.monster.move");
  use("test.second", "nimble.monster.move");
  use("test.second", "nimble.monster.moveAgain");
  assert.throws(() => use("test.second", "test.stab"), /Unavailable/);
  const root = resolve(doc);
  assert.equal(root.values["nimble.actions.current"], 3);
  assert.equal(root.values["nimble.attacks.current"], 0);
  assert(!root.capabilities["test.stab"]);
});

test("A chest can carry a weapon without activating it and a monster can wield without carrying", async () => {
  const { compileModule } = await rolemodel("src/authoring.mjs");
  let doc = compileModule(
    create("test.owner"),
    `
sourceRef: nimble.book.core
type test.chest:
  conformsTo: [nimble.protocol.inventoryHolder]
  derive:
    nimble.inventory.slots: 2
type test.warrior:
  conformsTo: [nimble.protocol.equipmentUser]
  derive:
    nimble.hands: 2
`,
  );
  doc.character = {
    identity: { displayName: "Chest" },
    state: { values: {} },
    baseValues: {},
    build: {
      origins: [],
      typeRefs: ["test.chest"],
      instances: {
        "test.axe": { definitionRef: "nimble.weapon.battleaxe" },
        "test.dagger": { definitionRef: "nimble.weapon.dagger" },
      },
    },
  };
  const use = (key, id) => {
    const item = resolve(doc, { subject: "test." + key });
    doc = applyProposal(doc, item, proposeUse(doc, item, "nimble.action." + id));
  };
  const axe = () => resolve(doc).instances["test.axe"];
  assert.deepEqual(axe().capabilities["nimble.action.equip"].reasons, ["Requires Equipment user"]);
  use("axe", "carry");
  assert.equal(axe().context["rolemodel.context.attached"], false);
  assert.equal(resolve(doc).capacityUsage["nimble.inventory.slots"], 2);
  assert(!axe().capabilities["nimble.weapon.attack"]);
  assert.throws(() => use("dagger", "carry"), /Unavailable/);
  use("axe", "stopCarrying");
  assert.equal(resolve(doc).capacityUsage["nimble.inventory.slots"], 0);
  doc.character.build.typeRefs = ["nimble.monster", "test.warrior"];
  assert.deepEqual(axe().capabilities["nimble.action.carry"].reasons, ["Requires Inventory holder"]);
  use("axe", "equip");
  assert(axe().context["rolemodel.context.attached"]);
  assert.equal(resolve(doc).capacityUsage["nimble.hands"], 2);
  assert.throws(() => use("dagger", "equip"), /Unavailable/);
  assert(!axe().capabilities["nimble.weapon.attack"]);
  assert(!axe().capabilities["nimble.weapon.opportunityAttack"]);
  assert.deepEqual(
    axe().diagnostics.filter((d) => d.severity === "error"),
    [],
  );
  assert(validateSchema(doc));
  assert.deepEqual(semanticValidate(doc).errors, []);
});

test("Hands-free gear attaches at full capacity or without hands, independent of storage", async () => {
  const { compileModule } = await rolemodel("src/authoring.mjs");
  let doc = compileModule(
    create("test.wearer"),
    `
sourceRef: nimble.book.core
type test.wearer:
  conformsTo: [nimble.protocol.equipmentUser]
equipment test.ring:
  conformsTo: [nimble.protocol.equippable, nimble.protocol.portable]
  onAttach: [test.glow]
feature test.glow: {}
`,
  );
  const build = doc.character.build;
  build.instances = {
    "test.item": { definitionRef: "test.ring" },
    "test.axe": { definitionRef: "nimble.weapon.battleaxe" },
  };
  const use = (key, id) => {
    const item = resolve(doc, { subject: "test." + key });
    doc = applyProposal(doc, item, proposeUse(doc, item, "nimble.action." + id));
  };
  use("axe", "carry");
  use("axe", "equip");
  use("item", "carry");
  assert(!resolve(doc).active.includes("test.glow"));
  use("item", "equipHandsFree");
  assert(resolve(doc).active.includes("test.glow"));
  assert.deepEqual(resolve(doc).capacityUsage, { "nimble.hands": 2, "nimble.inventory.slots": 3 });
  use("item", "unequipHandsFree");
  use("axe", "unequip");
  assert(!resolve(doc).active.includes("test.glow"));
  assert.deepEqual(resolve(doc).capacityUsage, { "nimble.hands": 0, "nimble.inventory.slots": 3 });
  doc.character = {
    identity: { displayName: "Wearer" },
    state: { values: {} },
    baseValues: {},
    build: {
      origins: [],
      typeRefs: ["test.wearer"],
      instances: { "test.item": { definitionRef: "test.ring" } },
    },
  };
  use("item", "equipHandsFree");
  assert(resolve(doc).active.includes("test.glow"));
  assert.deepEqual(resolve(doc).capacityUsage, {});
  assert.deepEqual(resolve(doc).diagnostics, []);
});

test("Portable YAML preserves the whole ruleset and a character with a stored Fury die", async () => {
  const { parseRolemodel, stringifyRolemodel } = await rolemodel("src/documents.mjs");
  for (const doc of [system, ragingHero()]) {
    const original = JSON.parse(JSON.stringify(doc));
    const yaml = stringifyRolemodel(original, "yaml");
    assert.deepEqual(parseRolemodel(yaml, "yaml"), original);
    assert(yaml.includes("useRef: self"));
    assert(yaml.includes("=incomingDamage - $use.outputs.damageReduction"));
    assert(yaml.includes("=abs($roll.adjustment)"));
    assert(yaml.includes("=$roll.primary.result == 1"));
    assert(yaml.includes("=$property.onHit - $roll.primary.result"));
    assert(yaml.includes("=$owner.STR"));
    assert(yaml.includes("$owner.nimble.actions.current: =$property.actionCost"));
    assert(yaml.includes("=$operation.value - amount"));
    assert(yaml.includes("=1d20"));
    assert(yaml.includes('1d10["Slashing"]'));
    assert(yaml.includes("=list(addDiceModifier(1d20, nimble.skill.Stealth))"));
    assert(yaml.includes("lookup("));
    assert(yaml.includes("resourceRef: self"));
    assert(yaml.includes("resource Uses:"));
    assert(yaml.includes("value Current:"));
    assert(yaml.includes("value Maximum:"));
  }
});

test("Berserker owns its scoped Fury and subclass definitions", async () => {
  const hero = system.rules.definitions["nimble.hero"];
  const berserker = hero.definitions["nimble.hero.berserker"];
  const dice = berserker.definitions["nimble.hero.berserker.furyDice"];
  assert.equal(dice.definitions["nimble.hero.berserker.furyDice.current"].valueType, "list");
  const mountain = berserker.definitions["nimble.hero.berserker.mountainheart"];
  assert.equal(mountain.kind, "progression");
  assert.equal(mountain.propertyRefs.subclassOf, berserker.id);
  assert.equal(mountain.progressionRef, undefined);
  assert(!model.tracks.includes(mountain.id));
  assert.equal(system.aliases.FuryDice, undefined);
  const { stringifyRolemodel } = await rolemodel("src/documents.mjs");
  const yaml = stringifyRolemodel(system, "yaml");
  for (const name of [
    "progression Berserker",
    "resource FuryDice",
    "capability SpendFuryDice",
    "progression Mountainheart",
  ])
    assert(yaml.includes(name + ":"));
  assert(yaml.includes("resourceRef: FuryDice"));
});

test("A minimal YAML homebrew weapon automatically gains Carry, Equip, Attack, Throw and Rushed Attacks", async () => {
  const { compileModule } = await rolemodel("src/authoring.mjs");
  let doc = compileModule(
    create("hero.homebrewWeapon"),
    `
sourceRef: nimble.book.core
equipment homebrew.knife:
  name: Throwing Knife
  mechanicTypeRef: nimble.equipment
  conformsTo: [nimble.protocol.portable, nimble.protocol.handheld, nimble.protocol.meleeWeapon, nimble.protocol.thrown]
  propertyRefs: { handsRequired: nimble.handsRequired, slotsRequired: nimble.inventory.slotsRequired }
  derive:
    nimble.weapon.die: '=1d4["Piercing"]'
    nimble.weapon.defaultStats: '=list("DEX")'
    nimble.weapon.thrownRange: 4
`,
  );
  doc.character.build.instances["item.knife"] = { definitionRef: "homebrew.knife" };
  let knife = resolve(doc, { subject: "item.knife" });
  assert(knife.capabilities["nimble.action.carry"]);
  assert(knife.capabilities["nimble.action.equip"]);
  assert(!knife.capabilities["nimble.weapon.attack"]);
  doc = applyProposal(doc, knife, proposeUse(doc, knife, "nimble.action.equip"));
  knife = resolve(doc, { subject: "item.knife" });
  assert(knife.capabilities["nimble.weapon.attack"]);
  assert(knife.capabilities["nimble.weapon.opportunityAttack"]);
  assert.equal(knife.capabilities["nimble.weapon.throw"].properties.distance.value, 4);
  doc = applyProposal(doc, knife, proposeUse(doc, knife, "nimble.weapon.attack"));
  knife = resolve(doc, { subject: "item.knife" });
  assert.equal(knife.capabilities["nimble.weapon.attack"].properties.netAdvantage.value, -1);
  assert.equal(knife.capabilities["nimble.weapon.throw"].properties.netAdvantage.value, -1);
  assert.deepEqual(
    knife.diagnostics.filter((d) => d.severity === "error"),
    [],
  );
});

test("A separate homebrew progression joins the class choice and derives its rank", async () => {
  const { compileModule } = await rolemodel("src/authoring.mjs");
  const { parseRolemodel, stringifyRolemodel } = await rolemodel("src/documents.mjs");
  const source = `
sourceRef: nimble.book.core
aliases:
  Berserker: nimble.hero.berserker
  Stormheart: homebrew.stormheart
  Thunder: homebrew.thunder
progression Stormheart:
  conformsTo: [Subclass]
  subclassOf: Berserker
  rank: =floor(subclassOf.rank / 2)
  milestones:
    - level: 2
      grants: [Thunder]
feature Thunder: {}
`;
  const base = create("hero.storm");
  for (let n = 2; n <= 4; n++) add(base, n, "Berserker", 5, "Might", "Mountainheart");
  const doc = compileModule(base, source);
  const storm = "homebrew.stormheart";
  const pick = doc.character.build.advancement.steps[2].selections.find((s) =>
    s.optionRefs.includes("nimble.hero.berserker.mountainheart"),
  );
  pick.optionRefs = [storm];
  assert(!describe(doc).tracks.includes(storm));
  assert.deepEqual(semanticValidate(doc).errors, []);
  assert.equal(resolve(doc).progressionLevels[storm], undefined);
  const third = resolve(doc, { level: 3 });
  assert(third.decisions[pick.choiceRef].eligibleRefs.includes(storm));
  assert.equal(third.progressionLevels[storm], 1);
  assert(!third.active.includes("homebrew.thunder"));
  for (const format of ["json", "yaml"]) {
    const text = stringifyRolemodel(doc, format);
    assert.match(text, /subclassOf["]?:\s*["]?Berserker/);
    const fourth = resolve(parseRolemodel(text, format), { level: 4 });
    assert.equal(fourth.progressionLevels[storm], 2);
    assert(fourth.active.includes("homebrew.thunder"));
  }
  assert.throws(
    () => compileModule(base, source.replace("subclassOf: Berserker", "subclassOf: Thunder")),
    /requires nimble.protocol.class/,
  );
  assert.throws(
    () => compileModule(base, source.replace("subclassOf: Berserker", "")),
    /must supply subclassOf/,
  );
  assert.throws(
    () => compileModule(base, "sourceRef: nimble.book.core\ntype homebrew.badAxe: { conformsTo: [nimble.protocol.meleeAttack] }"),
    /applies only to capability/,
  );
  assert.throws(
    () => compileModule(base, "sourceRef: nimble.book.core\nfeature homebrew.badSub: { conformsTo: [Subclass] }"),
    /applies only to progression/,
  );
  assert.throws(
    () => compileModule(base, "sourceRef: nimble.book.core\ntype homebrew.badAct: { conformsTo: [nimble.protocol.action] }"),
    /applies only to capability/,
  );
});
