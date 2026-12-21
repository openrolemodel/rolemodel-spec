export function defineHealth({
  define,
  definitions,
  system,
  core,
  value,
  pool,
  grant,
  ref,
  lit,
  op,
  rest,
  derive,
}) {
  const hp = "nimble.hp",
    temp = "nimble.temporary",
    wounds = "nimble.wounds";
  const current = (id) => ref(id + ".current");
  const input = (name) => ref("rolemodel.context.operation." + name);
  const choose = (condition, whenTrue, whenFalse) => ({
    kind: "conditional",
    condition,
    whenTrue,
    whenFalse,
  });
  const integer = (name, minimum = 1) => ({ id: "amount", type: "integer", name, minimum });
  const change = (resourceRef, operation, value, condition) => ({ resourceRef, operation, value, condition });
  const action = (resourceRef, key, name, inputs, changes, extra = {}, availability) => {
    const id = "nimble.action." + key;
    define(
      id,
      "capability",
      name,
      {
        capability: {
          activation: "nimble.activation.spend",
          resourceAction: { resourceRef, inputs, changes, ...extra },
          availability,
        },
      },
      core,
    );
    (definitions[resourceRef].mechanics ??= []).push(grant(id));
    return definitions[id];
  };
  const positive = (expr) => op("greaterThan", expr, lit(0));
  const belowMax = (id) => op("lessThan", current(id), ref(id + ".maximum"));
  const dead = op("not", belowMax(wounds)),
    alive = belowMax(wounds);
  const dying = op("and", alive, op("equal", current(hp), lit(0)));
  for (const [id, name, condition, text] of [
    [
      "nimble.dying",
      "Dying",
      dying,
      "Regain HP to end Dying. Further damage causes Wounds. Check the STR save requirement when attacking or casting.",
    ],
    ["nimble.dead", "Dead", dead, "You have reached your Wound limit. Resolve revival at the table."],
  ]) {
    define(id, "feature", name, { mechanicTypeRef: "nimble.condition", rulesText: text }, core);
    system.mechanics.push(grant(id, condition));
  }
  value("nimble.hitDie.faces", "Hit die size");
  value("nimble.strSave", "STR save advantage");
  value("nimble.dying.ignoreSave", "Ignore Dying save", { hidden: true }, { default: 0 });
  const failed = "nimble.event.failedDyingSave";
  define(failed, "event", "Failed Dying save", { presentation: { hidden: true } }, core);
  system.on.push({ eventRef: failed, resourceRef: wounds, amount: lit(1) });
  definitions["nimble.dying"].contributions = [
    {
      id: "save",
      name: "Dying · STR save",
      description: "DC 10. Gain a Wound on failure.",
      protocolRef: "nimble.protocol.attack",
      timing: "beforeRoll",
      participation: "automatic",
      condition: op("equal", ref("rolemodel.context.owner.nimble.dying.ignoreSave"), lit(0)),
      check: {
        faces: 20,
        planRef: "nimble.plan.advantage",
        groups: ["base"],
        target: 10,
        naturalExtremes: true,
        modifier: ref("rolemodel.context.owner.nimble.stat.STR"),
        adjustment: ref("rolemodel.context.owner.nimble.strSave"),
        failureRef: failed,
      },
    },
  ];
  value(temp + ".current", "Temporary HP");
  const buffer = pool(temp, "Temporary HP", "empty", [rest]);
  delete buffer.resource.maximumValueRef;
  system.mechanics.push(grant(temp));
  action(
    temp,
    "temporary",
    "Set temporary HP",
    [integer("New temporary HP", 0)],
    [change(temp, "set", input("amount"))],
  );
  const total = input("total"),
    amount = input("amount");
  const through = op("max", lit(0), op("subtract", total, current(temp)));
  const woundCount = op(
    "max",
    lit(0),
    op("subtract", choose(input("critical"), lit(3), lit(2)), ref("nimble.dying.reduction")),
  );
  value("nimble.dying.reduction", "Wounds prevented while dying", { hidden: true }, { default: 0 });
  const damage = action(
    hp,
    "damage",
    "Take Damage",
    [
      {
        id: "components",
        name: "Damage",
        type: "components",
        options: [
          "Untyped",
          "Bludgeoning",
          "Piercing",
          "Slashing",
          "Acid",
          "Cold",
          "Fire",
          "Force",
          "Lightning",
          "Necrotic",
          "Poison",
          "Psychic",
          "Radiant",
          "Thunder",
          "Other",
        ],
      },
      { id: "critical", name: "Critical hit", type: "boolean" },
    ],
    [
      change(temp, "subtract", total),
      change(hp, "subtract", through),
      change(wounds, "add", woundCount, op("and", dying, positive(through))),
    ],
    {
      stages: [
        { id: "immunity", scope: "each" },
        { id: "resistance", scope: "each" },
        { id: "vulnerability", scope: "each" },
        { id: "reduction", scope: "total" },
      ],
      outputs: { absorbed: op("min", total, current(temp)), remaining: through },
    },
    alive,
  );
  const zero = "nimble.event.zeroHP";
  define(zero, "event", "Dropped to zero HP", { watch: { resourceRef: hp, change: "empty" } }, core);
  system.on.push({ eventRef: zero, resourceRef: wounds, amount: lit(1) });
  damage.adjustments = [
    {
      actionRef: damage.id,
      stage: "reduction",
      name: "Defend",
      description: "Enter your total Armor for this attack. This spends Defend and its action cost.",
      participation: "optional",
      useRef: "nimble.action.defend",
      input: { ...integer("Armor", 0), initial: ref("nimble.armor.total") },
      value: op("subtract", input("value"), input("selection")),
    },
  ];
  action(
    hp,
    "heal",
    "Heal",
    [integer("Healing")],
    [change(hp, "add", amount)],
    {},
    op("and", alive, belowMax(hp)),
  );
  action(hp, "restore", "Restore HP", [], [change(hp, "restore")], {}, op("and", alive, belowMax(hp)));
  action(wounds, "gainWound", "Gain Wound", [], [change(wounds, "add", lit(1))], {}, alive);
  action(
    wounds,
    "healWound",
    "Heal Wound",
    [],
    [change(wounds, "subtract", lit(1))],
    {},
    positive(current(wounds)),
  );
  const dice = "nimble.hitDice";
  const recovery = (roll) => op("max", lit(0), op("add", roll, ref("nimble.stat.STR")));
  const canSpend = op("and", alive, positive(current(dice)));
  action(
    dice,
    "spendHitDice",
    "Spend Hit Die",
    [{ ...integer("Hit die"), facesRef: "nimble.hitDie.faces" }],
    [change(dice, "subtract", lit(1)), change(hp, "add", recovery(amount))],
    {},
    canSpend,
  );
  action(
    dice,
    "camp",
    "Make Camp · Spend one",
    [],
    [change(dice, "subtract", lit(1)), change(hp, "add", recovery(ref("nimble.hitDie.faces")))],
    {},
    canSpend,
  );
  action(
    dice,
    "recover",
    "Recover Hit Dice",
    [integer("Hit Dice")],
    [change(dice, "add", amount)],
    {},
    belowMax(dice),
  );
}
