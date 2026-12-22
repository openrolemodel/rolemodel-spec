import { readFileSync } from "node:fs";
import { rolemodel } from "../rolemodel.mjs";
import { defineHeroicActions } from "./heroic.mjs";
import { defineHealth } from "./health.mjs";
import { defineWeapons } from "./weapons.mjs";
import { ancestryTraits, backgroundTraits, classTraits, languages } from "./traits.mjs";
const { compileSource } = await rolemodel("src/authoring.mjs");
const ruleSource = (name) => readFileSync(new URL("../rules/" + name + ".yaml", import.meta.url), "utf8");
const spendFury = ruleSource("spend-fury-dice");

// Convert the source books into a standalone Rolemodel ruleset.
export const stats = { STR: "Strength", DEX: "Dexterity", INT: "Intelligence", WIL: "Will" };
export const arrays = { Standard: [2, 2, 0, -1], Balanced: [2, 1, 1, 0], "Min–max": [3, 1, -1, -1] };
export const skills = {
  Might: "STR",
  Finesse: "DEX",
  Stealth: "DEX",
  Arcana: "INT",
  Examination: "INT",
  Lore: "INT",
  Influence: "WIL",
  Insight: "WIL",
  Naturecraft: "WIL",
  Perception: "WIL",
};
export const hp = "nimble.hp.current",
  maxHp = "nimble.hp.maximum";
const rest = "nimble.event.safeRest";
const casting = {
  Mage: ["INT", 3],
  Oathsworn: ["WIL", 1],
  Shepherd: ["WIL", 3],
  Songweaver: ["INT", 3],
  Stormshifter: ["WIL", 3],
};
export const fury = "nimble.hero.berserker.furyDice.current",
  rage = "nimble.hero.berserker.rage",
  turn = "nimble.event.turn";
export const statId = (s) => "nimble.stat." + s;
export const skillId = (s) => "nimble.skill." + s;
const slug = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 80);
const ref = (valueRef) => ({ kind: "reference", valueRef });
const lit = (value) => ({ kind: "literal", value });
const op = (operator, ...args) => ({ kind: "operator", operator, args });
const derive = (valueRef, expression) => ({ kind: "derive", valueRef, expression });
const bonus = (targetValueRef, value) => ({
  kind: "modify",
  targetValueRef,
  value,
  phase: "add",
  operation: "add",
  priority: 10,
});
const packAttribution =
  "The Nimble rules pack is an independent product published under the Nimble 3rd Party Creator License. Nimble © Nimble Co.";
const source = (id, title) => ({
  id,
  title,
  version: "1.0",
  publisher: "Nimble Co.",
  url: "https://nimblerpg.com/",
  license: {
    id: "Nimble-3rd-Party-Creator-License-2.0",
    attribution: title + " • " + packAttribution,
  },
});

const artwork = {
  Berserker: { icon: "crossed-axes", accent: "#aa4931" },
  "The Cheat": { icon: "daggers", accent: "#725388" },
  Commander: { icon: "shield", accent: "#316488" },
  Hunter: { icon: "bow", accent: "#3c754e" },
  Mage: { icon: "spark", accent: "#555498" },
  Oathsworn: { icon: "sword", accent: "#a76e1d" },
  Shadowmancer: { icon: "moon", accent: "#54436c" },
  Shepherd: { icon: "sun", accent: "#b76e28" },
  Songweaver: { icon: "lyre", accent: "#a04466" },
  Stormshifter: { icon: "lightning", accent: "#2e7b80" },
  Zephyr: { icon: "wind", accent: "#417192" },
};

const taglines = {
  Berserker:
    "Turn the fury of a long fight into devastating blows. Build up Fury Dice and spend them to shrug off incoming damage.",
  "The Cheat":
    "Slip past danger and strike when your enemies least expect it. Turn a distraction into a decisive hit.",
  Commander: "Lead from the front. Coordinate your allies and turn tactical openings into victories.",
  Hunter:
    "Mark your quarry and choose your moment. Track enemies through the wild and strike from a distance.",
  Mage: "Shape the elements into powerful spells. Control the battlefield with careful use of magic.",
  Oathsworn: "Stand between your allies and harm. Channel the power of an oath into your weapons.",
  Shadowmancer: "Call creatures out of the dark. Command shadows and bargain for forbidden power.",
  Shepherd: "Protect your companions with divine magic. Mend wounds and guide allies through danger.",
  Songweaver: "Weave magic through performance. Inspire your companions and disarm opponents with wit.",
  Stormshifter:
    "Borrow the strength of beasts and the power of the storm. Change form to meet each challenge.",
  Zephyr: "Master speed and precise strikes. Move through the battlefield in a flurry of motion.",
};
export function levelOptions(books, hero, level) {
  const options = [];
  if (level === 3)
    options.push({
      key: "path",
      title: "Subclass",
      items: books.subclasses.filter((s) => s.className === hero.name).map((s) => s.name),
    });
  for (const ability of hero.levels[level - 1].abilities) {
    if (/^(Key|Secondary) Stat Increase$/.test(ability.name)) {
      const key = ability.name.startsWith("Key");
      options.push({
        key: "stat",
        title: ability.name,
        items: Object.keys(stats).filter((s) => hero.keyStats.includes(s) === key),
      });
    }
    const name = ability.name.replace(/ \(\d+\)$/, "");
    const poolName =
      {
        "Underhanded Ability": "Underhanded Abilities",
        "Sacred Decree": "Sacred Decrees",
        "Sacred Grace": "Sacred Graces",
        "Lesser Invocation": "Lesser Invocations",
        "THE PACT IS SEALED": "Lesser Invocations",
        "A Gift from the Master": "Greater Invocations",
        "Chimeric Boon": "Chimeric Boons",
        "Martial Master": "Martial Arts Abilities",
      }[name] ?? name;
    const pool = hero.abilityLists.find((p) => p.name === poolName);
    if (!pool || poolName === "Combat Tactics" || ability.name === "Weapon Mastery (3)") continue;
    const count = poolName === "Commander's Orders" ? 2 : 1;
    for (let i = 0; i < count; i++)
      options.push({
        key: "ability" + slug(pool.name) + i,
        title: pool.name + (count === 1 ? "" : " " + (i + 1)),
        items: pool.items.map((x) => x.name),
      });
  }
  if (level === 20)
    for (const key of ["stat", "stat2"])
      options.push({ key, title: "Stat increase", items: Object.keys(stats) });
  return options;
}

const activations = {
  action: "Actions",
  monster: "Monster actions",
  twoActions: "Two-action abilities",
  reaction: "Reactions",
  freeAction: "Free actions",
  freeReaction: "Free reactions",
  either: "Actions or reactions",
  triggered: "Triggered effects",
  limited: "Limited uses",
  spend: "Resource use",
};
const mechanicTypes = [
  ...Object.entries(activations).map(([id, name]) => ({
    id: "nimble.activation." + id,
    name,
    kind: "capability",
  })),
  { id: "nimble.condition", name: "Conditions", kind: "feature" },
  { id: "nimble.equipment", name: "Equipment", kind: "type" },
  { id: "nimble.language", name: "Languages", kind: "feature" },
  { id: "nimble.passive", name: "Passive features", kind: "feature" },
  { id: "nimble.pool", name: "Resources", kind: "resource" },
];
const timing = new Map([
  ["action", "action"],
  ["reaction", "reaction"],
  ["2 actions", "twoActions"],
  ["free action", "freeAction"],
  ["free reaction", "freeReaction"],
  ["action/reaction", "either"],
]);

// Only translate explicit book annotations. The original text remains the authority
// for choosing targets, checking triggers and resolving effects at the table.
function ability(text, mana) {
  const prefix = text.match(
    /^(?:\(([^)]+)\)\s*)?(?:(action\/reaction|free reaction|free action|2 actions|action|reaction)\s*(?:\(([^)]+)\))?[:,]\s*)?/i,
  );
  const [, annotation = "", mode, condition] = prefix;
  const effect = text.slice(prefix[0].length);
  const limit = ((mode && effect.match(/^\(([^)]+)\)/)?.[1]) || annotation).match(
    /^(\d+|(?:2×)?WIL times)\/(turn|round|encounter|safe rest|day)\b/i,
  );
  const cost =
    mana &&
    (annotation.match(/^(\d+) mana$/i) || (mode && effect.match(/^(?:when [^,]+,\s*)?spend (\d+) mana\b/i)));
  if (!mode && !limit && !cost) return;
  const trigger = condition || effect.match(/^((?:when(?:ever)?|after|if) [^,.]+),/i)?.[1];
  const kind = timing.get(mode?.toLowerCase()) ?? (cost ? "spend" : trigger ? "triggered" : "limited");
  const cap = { activation: "nimble.activation." + kind };
  if (trigger) cap.trigger = trigger;
  if (cost) cap.costs = { [mana]: lit(Number(cost[1])) };
  if (limit) {
    const [, count, frequency] = limit;
    const maximum = /WIL/i.test(count)
      ? op("max", lit(0), op("multiply", ref(statId("WIL")), lit(count.startsWith("2×") ? 2 : 1)))
      : lit(Number(count));
    return {
      cap,
      maximum,
      reset: frequency.toLowerCase() === "safe rest" ? rest : "nimble.event." + frequency.toLowerCase(),
    };
  }
  return { cap };
}

export function compileSystem(books) {
  const systemRef = "org.nimble.system.core.v1";
  const core = "nimble.book.core",
    heroes = "nimble.book.heroes";
  const definitions = {};
  const aliases = Object.fromEntries(Object.keys(stats).map((s) => [s, statId(s)]));
  function addModule(source) {
    const compiled = compileSource(source, { definitions, aliases });
    Object.assign(definitions, compiled.definitions);
    Object.assign(aliases, compiled.aliases);
  }
  function define(id, kind, name, body = {}, sourceRef = heroes) {
    const automation = body.rulesText ? { coverage: "partial" } : { coverage: "complete" };
    return (definitions[id] = { id, kind, name, sourceRef, automation, ...body });
  }
  const system = define(systemRef, "system", "Nimble", { mechanicTypes }, core);
  for (const name of ["equipment", "hero", "monster"]) addModule(ruleSource(name));
  const heroType = definitions["nimble.hero"];
  for (const [key, name, shortName] of [
    ["turn", "Start turn", "Turn"],
    ["turnEnd", "End turn", "End turn"],
    ["round", "Next round", "Round"],
    ["encounter", "Start encounter", "Encounter"],
    ["encounterEnd", "End encounter", "Encounter end"],
    ["initiative", "Roll initiative", "Initiative"],
    ["day", "New day", "Day"],
    ["safeRest", "Safe rest", "Safe rest"],
  ])
    define("nimble.event." + key, "event", name, { presentation: { shortName } }, core);
  define(
    "nimble.event.fullHP",
    "event",
    "Reached maximum HP",
    { watch: { resourceRef: "nimble.hp", change: "full" } },
    core,
  );
  define(
    "nimble.event.wound",
    "event",
    "Gained a Wound",
    { watch: { resourceRef: "nimble.wounds", change: "increase" } },
    core,
  );
  const combat = "nimble.effect.combat";
  define(combat, "effect", "In combat", {}, core);
  system.on = [
    { eventRef: "nimble.event.encounter", startRef: combat },
    { eventRef: "nimble.event.encounterEnd", endRef: combat },
  ];
  const pins = { [systemRef]: "1.0" };

  const statRefs = Object.keys(stats).map(statId);
  const skillRefs = Object.keys(skills).map(skillId);
  const trainingRefs = Object.keys(skills).map((s) => "nimble.training." + s);
  const value = (id, name, presentation = { hidden: true }, extra = {}) =>
    define(id, "value", name, { valueType: "integer", presentation, ...extra }, core);
  const grant = (definitionRef, condition) => ({
    kind: "grant",
    definitionRef,
    ...(condition ? { condition } : {}),
  });
  function pool(id, name, initial, events = [], display = "primary", sourceRef = core) {
    const resource = { currentValueRef: id + ".current", maximumValueRef: id + ".maximum", initial, display };
    const on = events.map((eventRef) => ({ eventRef, resourceRef: id }));
    return define(id, "resource", name, { resource, on, mechanicTypeRef: "nimble.pool" }, sourceRef);
  }
  function limitedUse(cap, maximum, events, suffix = "uses") {
    const id = cap.id + "." + suffix;
    if (definitions[id]) return;
    const charges = pool(id, cap.name + " uses", "maximum", events, "inline", cap.sourceRef);
    const { currentValueRef, maximumValueRef } = charges.resource;
    value(currentValueRef, charges.name);
    value(maximumValueRef, "Maximum " + charges.name);
    charges.mechanics = [derive(maximumValueRef, maximum)];
    charges.resource.capacityPolicy = "spent";
    (cap.mechanics ??= []).push(grant(id));
    (cap.capability.costs ??= {})[currentValueRef] = lit(1);
  }
  const endTurn = "nimble.event.turnEnd",
    encounter = "nimble.event.encounter";
  const resets = [endTurn, encounter, rest, "nimble.event.encounterEnd"];
  const off = "nimble.effect.offTurn";
  value("nimble.offTurn", "Off turn", { hidden: true }, { default: 0 });
  define(off, "effect", "Off turn", { mechanics: [bonus("nimble.offTurn", lit(1))] }, core);
  value("nimble.actions.current", "Actions");
  value("nimble.actions.maximum", "Maximum actions");
  value("nimble.actions.dying", "Actions while dying", { hidden: true }, { default: 1 });
  pool("nimble.actions", "Actions", "maximum", resets).presentation = { order: -2, shortName: "Action" };
  value("nimble.attacks.current", "Attacks this turn");
  const counter = pool("nimble.attacks", "Attacks this turn", "empty", [turn, ...resets], "hidden");
  delete counter.resource.maximumValueRef;
  heroType.mechanics.push(
    derive("nimble.actions.maximum", {
      kind: "conditional",
      condition: op("equal", ref(hp), lit(0)),
      whenTrue: ref("nimble.actions.dying"),
      whenFalse: lit(3),
    }),
  );
  const owner = "rolemodel.context.owner.nimble.";
  const active = op("equal", ref(owner + "offTurn"), lit(0));
  for (const [id, name, cost] of [
    ["action", "Action", lit(1)],
    ["twoActions", "Two actions", lit(2)],
    ["reaction", "Reaction", lit(1)],
    ["either", "Action or reaction", lit(1)],
    ["priced", "Variable action cost", ref("rolemodel.context.property.actionCost")],
  ])
    define(
      "nimble.protocol." + id,
      "protocol",
      name,
      {
        ...(["either", "priced"].includes(id) && { appliesTo: "capability" }),
        ...(id === "priced" && { properties: { actionCost: { type: "value", valueType: "integer" } } }),
        ...(id === "reaction"
          ? { conformsTo: ["nimble.protocol.offTurn"] }
          : ["action", "twoActions"].includes(id)
            ? { conformsTo: ["nimble.protocol.onTurn"] }
            : {}),
        onUse: { costs: { [owner + "actions.current"]: cost } },
      },
      core,
    );
  define(
    "nimble.protocol.onTurn",
    "protocol",
    "On turn",
    { appliesTo: "capability", onUse: { availability: active, reason: "Only on your turn" } },
    core,
  );
  define(
    "nimble.protocol.offTurn",
    "protocol",
    "Off turn",
    { appliesTo: "capability", onUse: { availability: op("not", active), reason: "Only outside your turn" } },
    core,
  );
  define(
    "nimble.protocol.turnAttack",
    "protocol",
    "On-turn attack",
    {
      conformsTo: ["nimble.protocol.onTurn"],
      onUse: { gains: { [owner + "attacks.current"]: lit(1) } },
    },
    core,
  );
  defineHeroicActions({
    define,
    core,
    value,
    pool,
    grant,
    limitedUse,
    skills,
    skillId,
    ref,
    lit,
    op,
    derive,
    turn,
    encounter,
    rest,
  });
  // Core Rules pp. 10–12. The reprint clarifies movement while holding a target.
  const grappleStats = ["STR", "DEX"];
  const grappleOutcomes = {
    "Same size": { condition: "Target is Grappled", movement: "Half speed" },
    Smaller: { condition: "Target is Grappled", movement: "Normal speed" },
    Larger: { condition: "You gain Riding", movement: "With the target" },
  };
  const grappleResult = (key) => ({
    kind: "lookup",
    input: ref("nimble.grapple.size"),
    cases: Object.fromEntries(
      Object.entries(grappleOutcomes).map(([size, effect]) => [size, lit(effect[key])]),
    ),
  });
  value("nimble.grapple.stats", "Allowed grapple stats", undefined, { valueType: "list" });
  value("nimble.grapple.stat", "Your grapple stat", undefined, {
    valueType: "enum",
    selectFromRef: "nimble.grapple.stats",
  });
  value("nimble.grapple.dc", "Save DC");
  value("nimble.grapple.save", "Target save advantage");
  value("nimble.grapple.sizes", "Relative sizes", undefined, { valueType: "list" });
  value("nimble.grapple.size", "Target size relative to you", undefined, {
    valueType: "enum",
    selectFromRef: "nimble.grapple.sizes",
  });
  value("nimble.grapple.failure", "On a failed save", undefined, { valueType: "enum" });
  value("nimble.grapple.movement", "Your movement while holding", undefined, { valueType: "enum" });
  define(
    "nimble.action.grapple",
    "capability",
    "Grapple",
    {
      capability: {
        activation: "nimble.activation.action",
        trigger: "Within reach, with a free arm or another way to grab. The target makes a STR or DEX save.",
      },
      conformsTo: ["nimble.protocol.turnAttack"],
      propertyRefs: {
        allowedStats: "nimble.grapple.stats",
        grappleStat: "nimble.grapple.stat",
        saveDC: "nimble.grapple.dc",
        saveAdvantage: "nimble.grapple.save",
        targetSizes: "nimble.grapple.sizes",
        targetSize: "nimble.grapple.size",
        failure: "nimble.grapple.failure",
        movement: "nimble.grapple.movement",
      },
      mechanics: [
        derive("nimble.grapple.stats", lit(grappleStats)),
        derive(
          "nimble.grapple.dc",
          op("add", lit(10), {
            kind: "lookup",
            input: ref("nimble.grapple.stat"),
            cases: Object.fromEntries(Object.keys(stats).map((s) => [s, ref(statId(s))])),
          }),
        ),
        derive("nimble.grapple.save", ref("nimble.attacks.current")),
        derive("nimble.grapple.sizes", lit(Object.keys(grappleOutcomes))),
        derive("nimble.grapple.failure", grappleResult("condition")),
        derive("nimble.grapple.movement", grappleResult("movement")),
      ],
      rulesText:
        "A **Grappled** creature cannot move. Attacks against it have advantage.\n\nWhile **Riding**, attacks that miss you hit the creature you ride.\n\nForced separation or incapacitation can break the hold. The target can also spend an action and succeed on a STR or DEX save to escape.",
    },
    core,
  );
  const opportunity = "nimble.opportunity";
  value(opportunity + ".current", "Opportunity Attack uses");
  value(opportunity + ".maximum", "Maximum Opportunity Attacks");
  pool(opportunity, "Opportunity Attack uses", "maximum", resets, "inline");
  const targets = {
    hp: maxHp,
    speed: "nimble.speed",
    armor: "nimble.armor.adjustment",
    initiative: "nimble.initiative",
    initiativeAdvantage: "nimble.initiative.advantages",
    hitDice: "nimble.hitDice.maximum",
    wounds: "nimble.wounds.maximum",
  };
  const vitals = { group: "Adventuring" };
  value(targets.speed, "Speed", vitals);
  value(targets.initiative, "Initiative", vitals);
  value(targets.armor, "Armor modifier", vitals);
  value("nimble.inventory.slots", "Inventory slots", vitals);
  value(targets.initiativeAdvantage, "Initiative advantages", { hidden: true }, { default: 0 });
  value("nimble.initiative.advantage", "Advantage on Initiative", vitals, { valueType: "boolean" });
  for (const [key, name, initial] of [
    ["hitDice", "Hit Dice", "maximum"],
    ["wounds", "Wounds", "empty"],
  ]) {
    const resourceRef = "nimble." + key;
    const currentValueRef = resourceRef + ".current";
    const maximumValueRef = targets[key];
    value(currentValueRef, name);
    value(maximumValueRef, "Maximum " + name);
    const resource = pool(resourceRef, name, initial, [rest]);
    if (key === "wounds") resource.on[0].amount = lit(-1);
  }

  const languageId = (name) => "nimble.language." + slug(name);
  const intAtLeast = (n) => op("greaterThanOrEqual", ref(statId("INT")), lit(n));
  const languageCategory = "nimble.language.elective";
  for (const name of languages) {
    const id = languageId(name);
    define(
      id,
      "feature",
      name,
      { mechanicTypeRef: "nimble.language", presentation: { summary: "You speak " + name + "." } },
      core,
    );
    if (name === "Common") continue;
    // Keep independent grants distinct from player choices to avoid circular eligibility.
    value(id + ".grants", name + " grants", { hidden: true }, { default: 0 });
    define(
      id + ".learn",
      "option",
      name,
      {
        category: languageCategory,
        presentation: { hidden: true },
        requirements: op("equal", ref(id + ".grants"), lit(0)),
        mechanics: [grant(id)],
      },
      core,
    );
  }
  for (let i = 1; i < languages.length; i++) {
    const choiceRef = languageCategory + "." + i;
    define(
      choiceRef,
      "choice",
      "Additional language " + i,
      {
        requirements: intAtLeast(i),
        choice: {
          minimum: 0,
          maximum: 1,
          optionFilter: { kind: "option", category: languageCategory },
          distinctGroup: languageCategory,
        },
      },
      core,
    );
    heroType.mechanics.push(grant(choiceRef));
  }
  function applyTrait(feature, trait, ancestry = false) {
    const { language, use, save, takeWound, ...adjustments } = trait;
    const mechanics = (feature.mechanics ??= []);
    if (feature.kind === "feature") feature.mechanicTypeRef = "nimble.passive";
    for (const [key, amount] of Object.entries(adjustments)) {
      if (["wounds", "hitDice", "hp"].includes(key)) {
        mechanics.push({
          kind: "modify",
          definitionRef: "nimble." + key,
          property: "maximum",
          phase: "add",
          operation: "add",
          value: lit(amount),
          priority: 10,
        });
      } else mechanics.push(bonus(targets[key] ?? skillId(key), lit(amount)));
    }
    if (language) {
      const id = languageId(language);
      const condition = ancestry ? intAtLeast(0) : undefined;
      mechanics.push(grant(id, condition), {
        ...bonus(id + ".grants", lit(1)),
        ...(condition ? { condition } : {}),
      });
    }
    function activate(key, name, trigger, extra) {
      const cap = define(
        feature.id + "." + key,
        "capability",
        name,
        {
          capability: { activation: "nimble.activation.triggered", trigger, ...extra },
          automation: feature.automation,
        },
        feature.sourceRef,
      );
      mechanics.push(grant(cap.id));
      return cap;
    }
    for (const [key, limit] of [
      ["use", use],
      ["save", save],
    ]) {
      if (!limit) continue;
      const [trigger, reset] = limit;
      const cap = activate(key, save ? trigger : feature.name, trigger, {});
      limitedUse(
        cap,
        lit(1),
        [reset].flat().map((key) => "nimble.event." + key),
      );
    }
    if (takeWound)
      activate("use", feature.name, takeWound, {
        availability: op("lessThan", ref("nimble.wounds.current"), ref(targets.wounds)),
        gains: { "nimble.wounds.current": lit(1) },
      });
  }

  const origins = [];
  for (const [slot, label, entries] of [
    ["ancestry", "Ancestry", books.ancestries],
    ["background", "Background", books.backgrounds],
  ]) {
    const refs = entries.map((origin, i) => {
      const id = "nimble." + slot + "." + (slug(origin.name) || "entry" + i);
      const rulesText = [
        origin.description,
        ...(origin.abilities ?? []).map((x) => x.name + ". " + x.description),
      ]
        .filter(Boolean)
        .join("\n");
      const grants = [];
      const ancestry = slot === "ancestry";
      const trait = (ancestry ? ancestryTraits : backgroundTraits)[origin.name];
      const automation =
        ancestry && ["Dwarf", "Elf", "Human", "Turtlefolk"].includes(origin.name)
          ? { coverage: "complete" }
          : { coverage: "partial" };
      if (trait) {
        const ability = ancestry ? origin.abilities[0] : null;
        const feature = define(
          id + ".trait",
          "feature",
          ability?.name ?? origin.name,
          { rulesText: ability?.description ?? rulesText, automation },
          core,
        );
        applyTrait(feature, trait, ancestry);
        if (ancestry && origin.name === "Human")
          for (const skill of skillRefs) feature.mechanics.push(bonus(skill, lit(1)));
        grants.push(grant(feature.id));
      }
      return define(id, "type", origin.name, { rulesText, mechanics: grants, automation }, core).id;
    });
    origins.push({ kind: "origin", slot: "nimble." + slot, label, refs });
  }
  system.creation = {
    typeRefs: ["nimble.hero"],
    attribution: packAttribution,
    progressionHelp:
      "Check with your GM before combining classes. Use notes for choices that require manual rulings.",
    steps: [
      {
        title: "Class",
        heading: "Choose your class",
        help:
          "Your class determines your key stats, starting gear and abilities." +
          (books.sample ? " Sample library includes the Berserker." : ""),
        fields: [{ kind: "progression", label: "Class" }],
      },
      {
        title: "Origins",
        heading: "Choose your origins",
        help: "Explore your ancestry and the life you led before adventuring.",
        fields: origins,
      },
      {
        title: "Stats & skills",
        heading: "Assign stats & skills",
        help: "Choose an array and spend four additional skill points.",
        fields: [
          {
            kind: "array",
            label: "Starting array",
            refs: statRefs,
            arrays,
            help: "Swap scores by choosing a new value.",
          },
          { kind: "allocation", label: "Skill points", refs: trainingRefs, points: 4 },
        ],
      },
      {
        title: "Details",
        heading: "Name your hero",
        help: "Review your gear and add any personal details.",
        fields: [{ kind: "identity" }, { kind: "instances", label: "Equipment" }],
      },
    ],
  };
  for (const [i, s] of Object.keys(stats).entries())
    value(statId(s), stats[s], { prominent: true, shortName: s, order: i });
  for (const [i, [skill, stat]] of Object.entries(skills).entries()) {
    value(trainingRefs[i], skill, { hidden: true, summary: stat });
    value(skillId(skill), skill, { group: "Skills", order: i }, { constraints: { maximum: 12 } });
    heroType.mechanics.push(derive(skillId(skill), op("add", ref(statId(stat)), ref(trainingRefs[i]))));
  }
  value(hp, "Hit points");
  value(maxHp, "Maximum HP");
  pool("nimble.hp", "Hit points", "maximum", [rest]).presentation = { shortName: "HP", order: -1 };
  defineHealth({ define, definitions, core, value, pool, grant, ref, lit, op, rest, derive });
  const weapons = defineWeapons({
    define,
    core,
    heroType,
    stats,
    statId,
    slug,
    ref,
    lit,
    op,
    derive,
    grant,
    pool,
    value,
  });
  for (const hero of books.classes) {
    const id = "nimble.hero." + slug(hero.name);
    pins[id] = "1.0";
    const equipment = hero.startingGear.flatMap((name, i) => {
      if (name === "2 Daggers") return [weapons.get("Dagger"), weapons.get("Dagger")];
      return (
        weapons.get(name) ??
        define(id + ".item" + i, "type", name, {
          mechanicTypeRef: "nimble.equipment",
          conformsTo: ["nimble.protocol.portable"],
        }).id
      );
    });
    const progression = define(id, "progression", hero.name, {
      conformsTo: [aliases.Class],
      version: "1.0",
      milestones: [],
      presentation: {
        ...artwork[hero.name],
        summary: taglines[hero.name],
        facts: {
          "Key stats": hero.keyStats.join(" & "),
          "Starting HP": String(hero.startingHp),
          "Hit die": hero.hitDie,
        },
      },
      track: {
        preferred: hero.keyStats.map(statId),
        startingValues: {
          [maxHp]: hero.startingHp,
          "nimble.hitDie.faces": Number(hero.hitDie.slice(1)),
          "nimble.strSave": hero.saves?.STR ?? (hero.name === "Berserker" ? 1 : 0),
        },
        instances: equipment,
        inputs: [
          {
            id: "nimble.hp",
            label: "HP gained",
            help: "Roll " + hero.hitDie + " twice and record the higher result.",
            minimum: 1,
            maximum: Number(hero.hitDie.slice(1)),
            targetRef: maxHp,
          },
          { id: "nimble.skill", label: "Skill increase", targets: skillRefs },
        ],
      },
    });
    let rageMechanics;
    if (hero.name === "Berserker") {
      value(fury, "Held Fury Dice", { hidden: true }, { valueType: "list" });
      const faces = "nimble.hero.berserker.furyDice.faces",
        minimum = "nimble.hero.berserker.furyDice.minimum";
      value(faces, "Fury die size");
      value(minimum, "Minimum Fury result");
      const startRage = "nimble.event.rage",
        endRage = "nimble.event.endRage",
        raging = "nimble.effect.raging";
      const zero = "nimble.event.zeroHP";
      const rank = ref("rolemodel.context.progressionLevel." + id);
      define(startRage, "event", "Start Rage", { presentation: { hidden: true } });
      define(endRage, "event", "End Rage");

      define(raging, "effect", "Raging", {
        on: [
          {
            eventRef: turn,
            resourceRef: "nimble.hero.berserker.furyDice",
            amount: lit(1),
            condition: op("greaterThanOrEqual", rank, lit(2)),
          },
          { eventRef: endRage, endRef: raging },
          { eventRef: endRage, resourceRef: "nimble.hero.berserker.furyDice" },
          { eventRef: "nimble.event.encounterEnd", emitRef: endRage },
          { eventRef: rest, emitRef: endRage },
          { eventRef: zero, condition: op("lessThan", rank, lit(18)), emitRef: endRage },
        ],
      });
      value("nimble.hero.berserker.furyDice.maximum", "Maximum Fury Dice");
      value("nimble.hero.berserker.furyDice.gain", "Rage gain");

      pool("nimble.hero.berserker.furyDice", "Fury Dice", "empty", [], "primary", heroes).resource.dice = {
        facesRef: faces,
        minimumRef: minimum,
      };
      define(rage, "capability", "Rage", {
        capability: {
          activation: "nimble.activation.action",
          gains: { [fury]: ref("nimble.hero.berserker.furyDice.gain") },
          emits: [startRage],
        },
      });
      limitedUse(definitions[rage], lit(1), [turn]);
      rageMechanics = [
        { ...bonus("nimble.dying.ignoreSave", lit(1)), condition: op("greaterThanOrEqual", rank, lit(4)) },
        { ...bonus("nimble.actions.dying", lit(1)), condition: op("greaterThanOrEqual", rank, lit(4)) },
        derive(
          "nimble.hero.berserker.furyDice.maximum",
          op("max", lit(0), ...hero.keyStats.map((s) => ref(statId(s)))),
        ),
        derive("nimble.hero.berserker.furyDice.gain", lit(1)),
        derive(faces, lit(4)),
        derive(minimum, lit(1)),
        ...[true, false].map((attached) => ({
          kind: "modify",
          attached,
          protocolRef: "nimble.protocol.attack",
          property: "damage",
          whenProperty: { key: "attackStat", equals: "STR" },
          phase: "collection",
          operation: "appendAll",
          priority: 1,
          value: ref(fury),
        })),
        grant(rage),
        grant("nimble.hero.berserker.furyDice"),
      ];
      const spend = compileSource(spendFury, { definitions, aliases });
      Object.assign(definitions, spend.definitions);
      const { Reduction, incomingDamage, TakeDamage } = spend.aliases;
      aliases.TakeDamage = TakeDamage;
      progression.aliases = { Reduction, incomingDamage };
    }
    function annotate(feature) {
      if (feature.name === "Stormborn")
        feature.contributions = [
          {
            id: "lightningResistance",
            actionRef: "nimble.action.damage",
            name: "Stormborn",
            stage: "resistance",
            participation: "automatic",
            when: op("equal", ref("rolemodel.context.item.type"), lit("Lightning")),
            value: op("floor", op("divide", ref("rolemodel.context.operation.value"), lit(2))),
          },
        ];
      if (feature.name === "Unstoppable Force") {
        value("nimble.raging", "Raging", { hidden: true }, { default: 0 });
        definitions["nimble.effect.raging"].mechanics = [bonus("nimble.raging", lit(1))];
        (feature.mechanics ??= []).push(bonus("nimble.dying.reduction", ref("nimble.raging")));
      }
      const trait = classTraits[feature.name];
      if (trait) applyTrait(feature, trait);
      if (
        feature.kind === "feature" &&
        ["Forager", "Iron Defense", "Swift Fists", "Rage (2)"].includes(feature.name)
      ) {
        feature.mechanicTypeRef = "nimble.passive";
        return;
      }
      if (feature.kind === "feature" && feature.name === "Coordinated Strike!") {
        const order = hero.abilityLists
          .flatMap((list) => list.items)
          .find((item) => item.name === feature.name);
        if (order) feature.rulesText = order.description;
      }
      if (feature.name === "Radiant Judgment") {
        const use = define(feature.id + ".use", "capability", feature.name, {
          capability: {
            activation: "nimble.activation.triggered",
            trigger: "When attacked with no Judgment Dice",
          },
          automation: feature.automation,
        });
        feature.mechanics = [grant(use.id)];
        return;
      }
      if (rageMechanics && feature.name === "Rage") {
        feature.mechanics = rageMechanics;
        feature.on = [{ eventRef: "nimble.event.rage", startRef: "nimble.effect.raging" }];
        return;
      }
      if (rageMechanics && feature.name === "That all you got?!") {
        feature.mechanics = [grant("nimble.hero.berserker.spendFuryDice")];
        return;
      }
      if (feature.name === "Survey the Battlefield")
        feature.on = [
          { eventRef: "nimble.event.initiative", resourceRef: id + ".order.strike.reserve", amount: lit(1) },
        ];
      if (feature.name === "Hunter's Mark") {
        const common = {
          protocolRef: "nimble.protocol.attack",
          stage: "beforeRoll",
          participation: "optional",
          group: "nimble.huntersMark",
          description: "Only against your marked quarry.",
        };
        feature.contributions = [
          { ...common, id: "advantage", name: "Hunter’s Mark · Advantage", adjustment: lit(1) },
          {
            ...common,
            id: "damage",
            name: "Hunter’s Mark · Damage",
            bonus: ref("rolemodel.context.characterLevel"),
          },
        ];
      }
      if (feature.name === "Vicious Opportunist" || feature.name === "Sneak Attack") {
        const sneak = feature.name === "Sneak Attack";
        const poolId = feature.id + ".uses";
        value(poolId + ".current", feature.name + " uses");
        value(poolId + ".maximum", "Maximum " + feature.name + " uses");
        pool(poolId, feature.name + " uses", "maximum", [turn, encounter, rest], "inline", heroes);
        (feature.mechanics ??= []).push(grant(poolId), derive(poolId + ".maximum", lit(1)));
        const current = "rolemodel.context.owner." + poolId + ".current";
        const cost = { [current]: lit(1) };
        feature.contributions = [
          sneak
            ? {
                id: "sneak",
                name: feature.name,
                participation: "automatic",
                stage: "afterOutcome",
                protocolRef: "nimble.protocol.attack",
                costs: cost,
                condition: op(
                  "and",
                  op("equal", ref("rolemodel.context.roll.outcome"), lit("critical")),
                  op("greaterThan", ref(current), lit(0)),
                ),
                extraDice: lit({ kind: "dice", count: 1, faces: 6, label: feature.name }),
              }
            : {
                id: "opportunist",
                name: feature.name,
                description: "Only on a hit against a Distracted target. Choose the new primary die result.",
                participation: "optional",
                stage: "afterRoll",
                protocolRef: "nimble.protocol.meleeAttack",
                costs: cost,
                condition: op("greaterThan", ref("rolemodel.context.roll.primary.result"), lit(1)),
                dieOperations: [{ operation: "set", target: "primary", input: true, clamp: true }],
              },
        ];
        return;
      }
      const parsed = ability(feature.rulesText ?? "", casting[hero.name] && progression.id + ".mana.current");
      if (!parsed) return;
      const { cap: capability, maximum, reset } = parsed;
      const useId = feature.name === "Coordinated Strike!" ? id + ".order.strike" : feature.id + ".use";
      const use =
        definitions[useId] ??
        define(useId, "capability", feature.name, { capability, automation: feature.automation });
      if (maximum) limitedUse(use, maximum, [reset]);
      if (feature.name === "Coordinated Strike!")
        limitedUse(use, op("max", lit(0), ref(statId("INT"))), [rest], "reserve");
      (feature.mechanics ??= []).push(grant(use.id));
    }
    function features(prefix, abilities) {
      return abilities
        .filter((f) => f.name !== "Subclass")
        .map((f, i) => {
          const feature = define(prefix + ".feature" + i, "feature", f.name, {
            rulesText: f.description ?? "",
          });
          annotate(feature);
          return feature.id;
        });
    }
    for (const { level, abilities } of hero.levels) {
      const prefix = id + ".level" + level;
      const row = { level, grantRefs: features(prefix, abilities), choiceRefs: [], mechanics: [] };
      if (level === 2 && casting[hero.name]) {
        const [stat, factor] = casting[hero.name];

        const mana = progression.id + ".mana";
        const current = mana + ".current";
        const maximum = mana + ".maximum";
        const spend = progression.id + ".spendMana";

        value(current, "Current mana");
        value(maximum, "Maximum mana");

        pool(mana, "Mana", "maximum", [rest], "primary", heroes).presentation = { group: hero.name };
        define(spend, "capability", "Spend 1 mana", {
          presentation: { group: hero.name },
          capability: { activation: "nimble.activation.spend", costs: { [current]: lit(1) } },
        });
        const capacity = op(
          "add",
          op("multiply", ref(statId(stat)), lit(factor)),
          ref("rolemodel.context.characterLevel"),
        );
        const owner = row.grantRefs.map((k) => definitions[k]).find((f) => f.name.startsWith("Mana"));
        (owner.mechanics ??= []).push(
          derive(maximum, op("max", lit(0), capacity)),
          grant(spend),
          grant(mana),
        );
      }
      if (hero.name === "Berserker") {
        if ([6, 9, 13, 17].includes(level))
          row.mechanics.push(bonus("nimble.hero.berserker.furyDice.faces", lit(2)));
        if (level === 20) row.mechanics.push(bonus("nimble.hero.berserker.furyDice.minimum", lit(5)));
      }
      if (level === 5 && hero.name === "Berserker") {
        const upgrade = row.grantRefs.map((k) => definitions[k]).find((f) => f.name === "Rage (2)");
        ((upgrade ?? row).mechanics ??= []).push(bonus("nimble.hero.berserker.furyDice.gain", lit(1)));
      }

      for (const { key, title, items } of levelOptions(books, hero, level)) {
        const choiceRef = prefix + "." + key + ".choose";
        const category = key.startsWith("ability")
          ? id + "." + key.slice(0, -1)
          : prefix + "." + key.replace("stat2", "stat");
        const choice = { minimum: 1, maximum: 1, optionFilter: { kind: "option", category } };
        if (key === "path")
          choice.optionFilter = {
            conformsTo: aliases.Subclass,
            where: { subclassOf: id },
          };
        if (key.startsWith("ability") || level === 20) choice.distinctGroup = category;
        define(choiceRef, "choice", title, { choice });
        row.choiceRefs.push(choiceRef);
        items.forEach((name, i) => {
          const optionId = key === "path" ? id + "." + slug(name) : category + ".option" + i;
          if (definitions[optionId]) return;
          const detail = hero.abilityLists.flatMap((x) => x.items).find((x) => x.name === name);
          const option = define(optionId, key === "path" ? "progression" : "option", name, {
            ...(key === "path" ? {} : { category }),
            mechanics: key.startsWith("stat") ? [bonus(statId(name), lit(1))] : [],
            ...(detail ? { rulesText: detail.description } : {}),
          });
          if (detail) annotate(option);
          if (key === "path") {
            const path = books.subclasses.find((s) => s.name === name && s.className === hero.name);
            option.conformsTo = [aliases.Subclass];
            option.propertyRefs = { subclassOf: id };
            option.milestones = path.levels.map((r) => ({
              level: r.level,
              grantRefs: features(optionId + ".level" + r.level, r.abilities),
            }));
          }
        });
      }
      for (const k of ["choiceRefs", "mechanics"]) if (!row[k].length) delete row[k];
      progression.milestones.push(row);
    }
  }
  for (const d of Object.values(definitions)) {
    if (!d.capability || d.capability.relationshipChange || d.conformsTo?.includes("nimble.protocol.priced"))
      continue;
    const mode = d.capability.activation.split(".").at(-1);
    if (["action", "twoActions", "reaction", "either"].includes(mode))
      (d.conformsTo ??= []).push("nimble.protocol." + mode);
    if (mode === "freeAction") (d.conformsTo ??= []).push("nimble.protocol.onTurn");
    if (mode === "freeReaction") (d.conformsTo ??= []).push("nimble.protocol.offTurn");
    if (["reaction", "freeReaction", "either"].includes(mode)) {
      limitedUse(d, lit(1), resets, "reaction");
      if (mode === "either") d.capability.costs[d.id + ".reaction.current"] = ref("nimble.offTurn");
    }
  }
  // Build against the flat index, then store each definition under its closest
  // declared ancestor. Containment does not grant or activate anything.
  const root = {};
  for (const [id, def] of Object.entries(definitions)) {
    let parent;
    if (id.startsWith("nimble.hero.") || id.startsWith("nimble.monster.")) {
      let prefix = id;
      while (prefix.includes(".")) {
        prefix = prefix.slice(0, prefix.lastIndexOf("."));
        if (definitions[prefix]) {
          parent = definitions[prefix];
          break;
        }
      }
    }
    if (parent) (parent.definitions ??= {})[id] = def;
    else root[id] = def;
  }
  return JSON.parse(
    JSON.stringify({
      $schema: "urn:rolemodel:schema:character:0.2.0",
      rolemodelVersion: "0.2.0",
      aliases,
      document: { id: "nimble.library.v1", kind: "ruleset", systemRef },
      rules: {
        sources: {
          [core]: source(core, "Nimble Core Rules"),
          [heroes]: source(heroes, "Nimble Heroes Book"),
          "nimble.book.gmg": source("nimble.book.gmg", "Nimble Game Master’s Guide"),
        },
        definitions: root,
        pins,
      },
    }),
  );
}
