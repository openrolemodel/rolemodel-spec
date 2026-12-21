// Core Rules, weapon tables. Thrown weapons offer both delivery modes.
const weapons = [
  // name, die, stat, damage type, hands, range, thrown, traits
  ["Battleaxe", 10, "STR", "Slashing", 2, 0, 0, ["Axe"]],
  ["Dagger", 4, "DEX", "Piercing", 1, 0, 4, ["Light"]],
  ["Hand Axe", 6, "STR", "Slashing", 1, 0, 4, ["Axe"]],
  ["Mace", 6, "STR", "Bludgeoning", 1],
  ["Staff", 8, "STR", "Bludgeoning", 2],
  ["Sickle", 4, "DEX", "Slashing", 1, 0, 0, ["Vicious"]],
  ["Sling", 4, "DEX", "Bludgeoning", 2, 12, 0, ["Vicious"]],
  ["Javelins (4)", 6, "STR", "Piercing", 1, 8],
  ["Shortbow", 6, "DEX", "Piercing", 2, 12],
];

export function defineWeapons({ define, core, system, stats, statId, slug, ref, lit, op, derive, grant }) {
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
    Attack: { requiredProperties: ["actionCost", "distance"] },
    DealsDamage: { requiredProperties: ["damage"] },
  }))
    rules(protocol(name), "protocol", name, body);
  const items = new Map();
  for (const [name, faces, stat, label, hands, range, thrown, traits = []] of weapons) {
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
        unsupported: ["Resolve hits, criticals, weapon traits and ammunition at the table."],
      },
    });
    items.set(name, id);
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
      const dice = lit({ kind: "dice", count: 1, faces, label });
      const damage = property(
        "damage",
        "Damage",
        op("list", op("addDiceModifier", dice, ref(bonus))),
        "list",
      );
      const advantage = property("advantage", "Advantage", lit(0));
      const disadvantage = property(
        "disadvantage",
        "Disadvantage",
        reaction ? lit(1) : ref("rolemodel.context.owner.nimble.attacks.current"),
      );
      const netAdvantage = property(
        "netAdvantage",
        "Net advantage",
        op("subtract", ref(advantage), ref(disadvantage)),
      );
      rules(key, "capability", mode, {
        capability: {
          activation: "nimble.activation." + (reaction ? "reaction" : "action"),
          roll: { property: "damage", adjustmentProperty: "netAdvantage", label: "Attack & Roll" },
          ...(reaction && {
            costs: { "rolemodel.context.owner.nimble.opportunity.current": lit(1) },
            trigger: "An adjacent enemy willingly moves away.",
          }),
        },
        conformsTo: [
          protocol("Attack"),
          protocol("DealsDamage"),
          protocol("Priced"),
          protocol(reaction ? "OffTurn" : "TurnAttack"),
        ],
        propertyRefs: {
          advantage,
          disadvantage,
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
