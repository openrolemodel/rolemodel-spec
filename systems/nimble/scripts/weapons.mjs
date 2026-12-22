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
  const units = "nimble.handsRequired";
  const equipped = op(
    "and",
    ref("rolemodel.context.linked.nimble.heldBy"),
    ref("rolemodel.context.owner.nimble.heroWeaponAttacks"),
  );
  const opportunityTrigger = "An adjacent enemy willingly moves away.";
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
    const tags = ["Portable", "Handheld", range ? "RangedWeapon" : "MeleeWeapon", ...traits];
    if (hands === 2) tags.push("TwoHanded");
    if (thrown) tags.push("Thrown");
    const summary = [hands === 2 ? "Two-handed" : "One-handed", ...traits, thrown && "Thrown " + thrown]
      .filter(Boolean)
      .join(" · ");
    const item = rules(id, "type", name, {
      mechanicTypeRef: "nimble.equipment",
      conformsTo: tags.map(protocol),
      propertyRefs: { handsRequired: units, slotsRequired: "nimble.inventory.slotsRequired" },
      presentation: { summary },
      mechanics: [derive("nimble.inventory.slotsRequired", lit(hands === 2 ? 2 : 1))],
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
          protocol(ranged ? "Attack" : "MeleeAttack"),
          protocol("DealsDamage"),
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
