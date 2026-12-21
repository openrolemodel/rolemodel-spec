// Core Rules, weapon tables. Thrown weapons offer both delivery modes.
const weapons = [
  // name, die, stat, damage type, hands, range, thrown, traits
  ["Battleaxe", 10, "STR", "Slashing", 2, 0, 0, ["Axe"]],
  ["Rapier", 4, "DEX", "Piercing", 1, 0, 0, [], 2],
  ["Dagger", 4, "DEX", "Piercing", 1, 0, 4, ["Light"]],
  ["Hand Axe", 6, "STR", "Slashing", 1, 0, 4, ["Axe"]],
  ["Mace", 6, "STR", "Bludgeoning", 1],
  ["Staff", 8, "STR", "Bludgeoning", 2],
  ["Sickle", 4, "DEX", "Slashing", 1, 0, 0, ["Vicious"]],
  ["Sling", 4, "DEX", "Bludgeoning", 2, 12, 0, ["Vicious"]],
  ["Javelins", 6, "STR", "Piercing", 1, 8],
  ["Shortbow", 6, "DEX", "Piercing", 2, 12],
];

export function defineWeapons({
  define,
  core,
  system,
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
}) {
  const protocol = (name) => "nimble.protocol." + name[0].toLowerCase() + name.slice(1);
  const rules = (id, kind, name, body) => define(id, kind, name, body, core);
  rules("nimble.hands", "value", "Hands", { valueType: "integer", presentation: { hidden: true } });
  system.mechanics.push(derive("nimble.hands", lit(2)));
  const equippedBy = "nimble.equippedBy",
    units = "nimble.handsRequired";
  rules(units, "value", "Hands required", { valueType: "integer", presentation: { hidden: true } });
  rules(equippedBy, "relationship", "Equipped by", {
    relationship: {
      attachment: true,
      targetProtocolRef: "nimble.protocol.inventory",
      capacityRef: "nimble.hands",
      unitsRef: units,
    },
  });
  const equipped = ref("rolemodel.context.linked." + equippedBy);
  const controls = [
    ["Equip", "link", op("not", equipped)],
    ["Unequip", "unlink", equipped],
  ].map(([name, operation, condition]) => {
    const id = "nimble.action." + slug(name);
    rules(id, "capability", name, {
      presentation: { placement: "source" },
      capability: {
        activation: "nimble.activation.action",
        relationshipChange: { operation, relationshipRef: equippedBy },
      },
    });
    return grant(id, condition);
  });
  for (const [name, body] of Object.entries({
    Equippable: { mechanics: [derive(units, lit(1)), ...controls] },
    Weapon: {},
    MeleeWeapon: { conformsTo: [protocol("Weapon")] },
    RangedWeapon: { conformsTo: [protocol("Weapon")] },
    TwoHanded: {
      mechanics: [
        {
          kind: "modify",
          targetValueRef: units,
          phase: "replace",
          operation: "set",
          priority: 1,
          value: lit(2),
        },
      ],
    },
    Axe: {},
    Light: {},
    Vicious: {},
    Thrown: {},
    MeleeAttack: {},
    Attack: { requiredProperties: ["actionCost", "distance"] },
    DealsDamage: { requiredProperties: ["damage"] },
  }))
    rules(protocol(name), "protocol", name, body);
  const adjustment = ref("rolemodel.context.roll.adjustment");
  const more = op("max", lit(0), adjustment),
    less = op("max", lit(0), op("subtract", lit(0), adjustment));
  rules("nimble.plan.advantage", "rollPlan", "Advantage and disadvantage", {
    steps: [
      { operation: "addDice", group: "base", count: op("add", more, less) },
      { operation: "drop", group: "base", orderBy: "result", count: more },
      { operation: "drop", group: "base", orderBy: "result", descending: true, count: less },
    ],
  });
  rules("nimble.selection.primary", "selection", "Primary", {
    selection: { where: { group: "base", kept: true }, orderBy: "position", count: 1 },
  });
  const primary = ref("rolemodel.context.roll.primary.result");
  const hit = "nimble.event.hit",
    miss = "nimble.event.miss",
    critical = "nimble.event.critical";
  for (const [id, name] of [
    [hit, "Hit"],
    [miss, "Miss"],
    [critical, "Critical hit"],
  ])
    rules(id, "event", name, { presentation: { hidden: true } });
  const attackRoll = rules("nimble.roll.attack", "rollRule", "Attack result", {
    planRef: "nimble.plan.advantage",
    groups: ["base"],
    adjustmentInput: { negative: "Disadvantage", neutral: "Normal roll", positive: "Advantage" },
    bindings: [{ id: "primary", selectionRef: "nimble.selection.primary" }],
    outcomes: [
      { id: "miss", name: "Miss", when: op("equal", primary, lit(1)), zero: true, emits: [miss] },
      {
        id: "critical",
        name: "Critical hit",
        when: op("equal", primary, ref("rolemodel.context.roll.primary.faces")),
        draw: {
          target: "primary",
          repeatWhile: op(
            "equal",
            ref("rolemodel.context.roll.draw.result"),
            ref("rolemodel.context.roll.primary.faces"),
          ),
        },
        note: "Ignores monster armor.",
        emits: [hit, critical],
      },
      { id: "hit", name: "Hit", emits: [hit] },
    ],
  });
  system.contributions = ["Attack", "SkillCheck"].map((kind) => ({
    id: kind === "Attack" ? "help" : "helpCheck",
    name: "Help from an ally",
    description: "An ally used Help for this roll.",
    protocolRef: protocol(kind),
    timing: "beforeRoll",
    participation: "optional",
    adjustment: ref("rolemodel.context.owner.nimble.help.advantage"),
  }));
  // Core Rules v1.0 p. 35: the d4 tests for a hit. Only 1 + STR and bonuses deal damage.
  rules(protocol("Unarmed"), "protocol", "Unarmed strike", {
    contributions: [
      {
        id: "fixed",
        name: "Unarmed damage",
        protocolRef: protocol("Unarmed"),
        timing: "afterOutcome",
        participation: "automatic",
        condition: op("equal", ref("rolemodel.context.roll.outcome"), lit("hit")),
        bonus: op("subtract", ref("rolemodel.context.property.onHit"), primary),
      },
    ],
  });
  rules("nimble.roll.unarmed", "rollRule", "Unarmed strike", {
    planRef: attackRoll.planRef,
    groups: attackRoll.groups,
    adjustmentInput: attackRoll.adjustmentInput,
    bindings: attackRoll.bindings,
    outcomes: attackRoll.outcomes.filter((o) => o.id !== "critical"),
  });
  const unarmed = "nimble.unarmed";
  value(unarmed + ".stats", "Allowed attack stats", undefined, { valueType: "list", default: ["STR"] });
  value(unarmed + ".stat", "Attack stat", undefined, {
    valueType: "enum",
    selectFromRef: unarmed + ".stats",
  });
  value(unarmed + ".distance", "Reach", undefined, { default: 1 });
  value(unarmed + ".cost", "Action cost", undefined, { default: 1 });
  value(unarmed + ".damage", "Hit roll", undefined, { valueType: "list" });
  value(unarmed + ".onHit", "Base damage on hit");
  system.mechanics.push(
    derive(
      unarmed + ".onHit",
      op("add", lit(1), {
        kind: "lookup",
        input: ref(unarmed + ".stat"),
        cases: Object.fromEntries(Object.keys(stats).map((s) => [s, ref(statId(s))])),
      }),
    ),
    derive(unarmed + ".damage", lit([{ kind: "dice", count: 1, faces: 4 }])),
  );
  const opportunityTrigger = "An adjacent enemy willingly moves away.";
  for (const reaction of [false, true]) {
    const id = reaction ? "nimble.action.unarmedOpportunity" : "nimble.action.unarmed";
    const adjustment = id + ".adjustment";
    value(adjustment, reaction ? "Opportunity attack" : "Rushed attack");
    rules(id, "capability", reaction ? "Opportunity Attack · Unarmed" : "Unarmed Strike", {
      rulesText:
        "Strike with your hands or feet. A 1 misses. On a hit, deal 1 + your attack stat and any extra damage. The d4 only tests for a hit.",
      capability: {
        activation: "nimble.activation." + (reaction ? "reaction" : "action"),
        roll: {
          property: "damage",
          adjustmentProperty: "netAdvantage",
          label: "Strike",
          ruleRef: "nimble.roll.unarmed",
        },
        ...(reaction && { costs: { "nimble.opportunity.current": lit(1) }, trigger: opportunityTrigger }),
      },
      conformsTo: [
        "Attack",
        "Unarmed",
        "DealsDamage",
        "MeleeAttack",
        "Priced",
        reaction ? "OffTurn" : "TurnAttack",
      ].map(protocol),
      propertyRefs: {
        allowedAttackStats: unarmed + ".stats",
        attackStat: unarmed + ".stat",
        distance: unarmed + ".distance",
        actionCost: unarmed + ".cost",
        netAdvantage: adjustment,
        damage: unarmed + ".damage",
        onHit: unarmed + ".onHit",
      },
      mechanics: [
        derive(adjustment, reaction ? lit(-1) : op("subtract", lit(0), ref("nimble.attacks.current"))),
      ],
    });
    system.mechanics.push(grant(id));
  }
  // Starting supplies for loose ammunition are pack defaults, editable on the item.
  const supplies = new Map([
    ["Javelins", ["Javelins", 4]],
    ["Shortbow", ["Arrows", 20]],
    ["Sling", ["Sling stones", 20]],
  ]);
  function supply(item, name, maximum) {
    const id = item.id + ".supply";
    const resource = pool(id, name, "maximum");
    const { currentValueRef: current, maximumValueRef: max } = resource.resource;
    value(current, name);
    value(max, "Maximum " + name, { hidden: true }, { default: maximum });
    item.mechanics.push(grant(id));
    const recover = id + ".recover";
    rules(recover, "capability", maximum === 1 ? "Recover " + name : "Restock " + name.toLowerCase(), {
      capability: {
        activation: "nimble.activation.spend",
        availability: op("lessThan", ref(current), ref(max)),
        resourceAction: {
          resourceRef: id,
          inputs:
            maximum === 1
              ? []
              : [{ type: "integer", name: "Amount to add", id: "amount", minimum: 1, maximum }],
          changes: [
            {
              resourceRef: id,
              operation: "add",
              value: maximum === 1 ? lit(1) : ref("rolemodel.context.operation.amount"),
            },
          ],
        },
      },
    });
    resource.mechanics = [grant(recover)];
    return current;
  }
  const items = new Map();
  for (const [name, faces, stat, label, hands, range, thrown, traits = [], count = 1] of weapons) {
    const id = "nimble.weapon." + slug(name);
    const tags = ["Equippable", range ? "RangedWeapon" : "MeleeWeapon", ...traits];
    if (hands === 2) tags.push("TwoHanded");
    if (thrown) tags.push("Thrown");
    const summary = [hands === 2 ? "Two-handed" : "One-handed", ...traits, thrown && "Thrown " + thrown]
      .filter(Boolean)
      .join(" · ");
    const item = rules(id, "type", name, {
      mechanicTypeRef: "nimble.equipment",
      conformsTo: tags.map(protocol),
      propertyRefs: { handsRequired: units },
      presentation: { summary },
      mechanics: [],
      automation: {
        coverage: "partial",
        unsupported: ["Resolve weapon traits and armor at the table."],
      },
    });
    items.set(name === "Javelins" ? "Javelins (4)" : name, id);
    const stock = supplies.get(name) ?? (thrown ? [name, 1] : null);
    const current = stock && supply(item, ...stock);
    function attack(mode, distance, ranged, reaction = false) {
      const key = id + "." + slug(mode);
      const mechanics = [];
      function property(field, title, expr, valueType = "integer") {
        const valueRef = key + "." + field;
        rules(valueRef, "value", title, { valueType, presentation: { hidden: true } });
        mechanics.push(derive(valueRef, expr));
        return valueRef;
      }
      const allowedAttackStats = property("allowedAttackStats", "Allowed attack stats", lit([stat]), "list");
      const attackStat = key + ".attackStat";
      rules(attackStat, "value", "Attack stat", {
        valueType: "enum",
        selectFromRef: allowedAttackStats,
        presentation: { hidden: true },
      });
      const bonus = property("bonus", "Damage bonus", {
        kind: "lookup",
        input: ref(attackStat),
        cases: Object.fromEntries(
          Object.keys(stats).map((s) => [s, ref("rolemodel.context.owner." + statId(s))]),
        ),
      });
      const dice = lit({ kind: "dice", count, faces, label });
      const damage = property(
        "damage",
        "Damage",
        op("list", op("addDiceModifier", dice, ref(bonus))),
        "list",
      );
      const netAdvantage = property(
        "netAdvantage",
        reaction ? "Opportunity attack" : "Rushed attack",
        reaction ? lit(-1) : op("subtract", lit(0), ref("rolemodel.context.owner.nimble.attacks.current")),
      );
      rules(key, "capability", mode, {
        capability: {
          activation: "nimble.activation." + (reaction ? "reaction" : "action"),
          roll: {
            property: "damage",
            adjustmentProperty: "netAdvantage",
            label: mode,
            ruleRef: "nimble.roll.attack",
          },
          ...(current && ranged && { costs: { [current]: lit(1) } }),
          ...(current && !ranged && { availability: op("greaterThan", ref(current), lit(0)) }),
          ...(reaction && {
            costs: { "rolemodel.context.owner.nimble.opportunity.current": lit(1) },
            trigger: opportunityTrigger,
          }),
        },
        conformsTo: [
          protocol("Attack"),
          protocol("DealsDamage"),
          ...(!ranged ? [protocol("MeleeAttack")] : []),
          protocol("Priced"),
          protocol(reaction ? "OffTurn" : "TurnAttack"),
        ],
        propertyRefs: {
          netAdvantage,
          attackStat,
          allowedAttackStats,
          damage,
          bonus,
          distance: property("distance", ranged ? "Range" : "Reach", lit(distance)),
          actionCost: property("actionCost", "Action cost", lit(1)),
        },
        mechanics,
      });
      item.mechanics.push(grant(key, equipped));
    }
    attack("Attack", range || 1, !!range);
    if (!range) attack("Opportunity Attack", 1, false, true);
    if (thrown) attack("Throw", thrown, true);
  }
  return items;
}
