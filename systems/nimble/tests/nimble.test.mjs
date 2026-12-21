import { rolemodel } from "../rolemodel.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { catalog } from "../scripts/nimble-catalog.mjs";
import { compileSystem, maxHp, skillId } from "../scripts/nimble.mjs";
const { validateSchema } = await rolemodel("src/schema.mjs");
const { semanticValidate } = await rolemodel("src/semantic.mjs");
const { start, describe, chooseTrack, setStep, initializeState, nextRank } =
  await rolemodel("prototype/model.mjs");
const { resolve, matches } = await rolemodel("src/resolver.mjs");

const { proposeUse, proposeChange, proposeEvent } = await rolemodel("src/events.mjs");
const { applyProposal } = await rolemodel("src/resolver.mjs");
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
        matches(o, optionFilter) && !used.includes(o.id) && (!o.progressionRef || !path || path === o.name),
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
    const id = "nimble.class.commander";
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
    assert.equal(preview.values[maxHp], 37);
    assert(preview.active.includes(id + ".level1.feature0"));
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
    assert(!warned.active.includes(id + ".level2.feature0"));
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
    const choice = "nimble.class.mage.level3.path.choose";
    assert.equal(resolve(doc, { level: 3 }).selectionStatuses[choice], "future");
    assert.equal(resolve(doc, { level: 5 }).selectionStatuses[choice], "active");
    assert.equal(resolve(doc, { level: 5 }).progressionLevels["nimble.class.mage"], 3);
    assert.equal(resolve(doc, { level: 5 }).progressionLevels["nimble.class.berserker"], 1);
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
    assert.equal(first.resources["nimble.class.mage.mana.current"].maximum, 9);
    assert(!first.resources["nimble.class.shepherd.mana.current"]);
    const later = resolve(doc, { level: 4 });
    assert.equal(later.resources["nimble.class.mage.mana.current"].maximum, 10);
    assert.equal(later.resources["nimble.class.shepherd.mana.current"].maximum, 10);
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
  const key = "nimble.action.rage";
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
    const id = "nimble.class.commander.order.strike";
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

const { inventory } = await rolemodel("prototype/model.mjs");
const { roll, rollable } = await rolemodel("prototype/rolls.mjs");

test("Weapon actions follow the attached instance, owner and preview", () => {
  let doc = create("hero.weapon");
  const axe = inventory(doc, model, resolve(doc)).find((row) => row.name === "Battleaxe").id;
  const action = "nimble.weapon.battleaxe.attack";
  const dagger = "instance.dagger";
  doc.character.build.instances[dagger] = { definitionRef: "nimble.weapon.dagger" };
  const equip = "nimble.action.equip",
    unequip = "nimble.action.unequip";
  const use = (subject, id) => {
    const actor = resolve(doc, { subject });
    return applyProposal(doc, actor, proposeUse(doc, actor, id));
  };
  const actors = resolve(doc).instances;
  assert.deepEqual(Object.keys(actors[axe].capabilities), [equip]);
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
    roll(damage, () => 0.99),
    [{ rolls: [10], total: 9, modifier: -1, label: "Slashing" }],
  );
  assert(!rollable({ ...damage[0], count: 1001 }));
  assert.deepEqual(proposeUse(doc, resolve(doc).instances[axe], action).changes, {});
  const preview = resolve(doc, { level: 0 }).instances[axe];
  assert.throws(() => applyProposal(doc, preview, { changes: {} }), /projected/);
  doc = use(axe, unequip);
  assert.deepEqual(Object.keys(resolve(doc).instances[axe].capabilities), [equip]);
  doc = use(dagger, equip);
  assert.equal(
    resolve(doc).instances[dagger].capabilities["nimble.weapon.dagger.throw"].properties.distance.value,
    4,
  );
});

test("Source selectors and local enchantments compose without leaking between copies", () => {
  const doc = create("hero.dual");
  const root = doc.document.id;
  const d = doc.rules.definitions;
  d["nimble.type.hero"].mechanics = [
    {
      kind: "modify",
      protocolRef: "nimble.protocol.attack",
      sourceProtocolRef: "nimble.protocol.axe",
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
      links: { "nimble.equippedBy": root },
      typeRefs: ["demo.enchantment"],
    },
    "item.second": { definitionRef: "nimble.weapon.handaxe", links: { "nimble.equippedBy": root } },
  };
  assert(validateSchema(doc), JSON.stringify(validateSchema.errors?.slice(0, 2)));
  assert.deepEqual(semanticValidate(doc).errors, []);
  const result = resolve(doc);
  const damage = (actor, name) =>
    actor.capabilities["nimble.weapon." + name + ".attack"].properties.damage.value;
  const first = damage(result.instances["item.first"], "handaxe");
  assert.equal(first[0].modifier, result.values["nimble.stat.STR"] + 2);
  assert.deepEqual(first[1], fire);
  assert.deepEqual(damage(result.instances["item.second"], "handaxe"), first.slice(0, 1));
  doc.character.build.instances["item.second"].definitionRef = "nimble.weapon.dagger";
  assert.equal(
    damage(resolve(doc).instances["item.second"], "dagger")[0].modifier,
    result.values["nimble.stat.DEX"],
  );
  delete d["nimble.weapon.handaxe.attack"].propertyRefs.damage;
  assert(semanticValidate(doc).errors.some((e) => e.code === "protocol.property"));
});

test("Attack stat is selected per use from the active rules and drives damage", () => {
  const doc = create("hero.flexible");
  const axe = Object.keys(doc.character.build.instances).find(
    (k) => doc.character.build.instances[k].definitionRef === "nimble.weapon.battleaxe",
  );
  const item = doc.character.build.instances[axe];
  item.links = { "nimble.equippedBy": doc.document.id };
  doc.character.baseValues["nimble.stat.STR"] = 3;
  doc.character.baseValues["nimble.stat.DEX"] = -1;
  const attack = "nimble.weapon.battleaxe.attack";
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
        sourceProtocolRef: "nimble.protocol.axe",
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
  const key = "nimble.fury.current",
    attack = "nimble.weapon.battleaxe.attack";
  const axe = Object.keys(doc.character.build.instances).find(
    (k) => doc.character.build.instances[k].definitionRef === "nimble.weapon.battleaxe",
  );
  doc.character.build.instances[axe].links = { "nimble.equippedBy": doc.document.id };
  doc.rules.definitions["nimble.type.hero"].mechanics = [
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
  const rage = "nimble.action.rage",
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
  assert.throws(() => use("nimble.action.spendDie", () => ["roll.one"]), /Unknown die/);
  use("nimble.action.spendDie", () => ["roll.three"]);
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
    proposeUse(doc, before, "nimble.action.rage", () => [{ id: "die.first", result: 1 }]),
  );
  before = resolve(doc);
  doc = applyProposal(
    doc,
    before,
    proposeEvent(doc, before, "nimble.event.turn", () => [{ id: "die.second", result: 4 }]),
  );
  before = resolve(doc);
  assert.deepEqual(
    before.resources["nimble.fury.current"].dice.map((d) => d.result),
    [1, 4],
  );
  doc = applyProposal(doc, before, proposeChange(doc, before, { changes: { "nimble.hp.current": 0 } }));
  assert.deepEqual(resolve(doc).resources["nimble.fury.current"].dice, []);
});

test("Rushed attacks span methods and weapons. Reactions share actions but have separate limits", () => {
  let doc = create("hero.rushed");
  for (const name of ["dagger", "handaxe"])
    doc.character.build.instances["item." + name] = {
      definitionRef: "nimble.weapon." + name,
      links: { "nimble.equippedBy": doc.document.id },
    };
  const actions = "nimble.actions.current",
    count = "nimble.attacks.current";
  const state = () => resolve(doc);
  function use(mode, weapon) {
    const actor = weapon ? state().instances["item." + weapon] : state();
    const id = weapon ? "nimble.weapon." + weapon + "." + mode : "nimble.action." + mode;
    const p = proposeUse(doc, actor, id);
    doc = applyProposal(doc, actor, p);
  }
  const event = (key) => {
    const r = state();
    doc = applyProposal(doc, r, proposeEvent(doc, r, "nimble.event." + key));
  };
  const next = () =>
    state().instances["item.handaxe"].capabilities["nimble.weapon.handaxe.attack"].properties.netAdvantage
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
